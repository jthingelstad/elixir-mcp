import { normalizeTag } from "@elixir-mcp/contracts";
import { battleLinks, resolveBattleRef } from "@elixir-mcp/record/battle-links";
import { notBoatDefense } from "@elixir-mcp/record/boat-defense-sql";
import { formatLocal } from "../../time.mjs";
import {
  ARCHETYPE_NOTE,
  MODE_SCHEMA,
  SEASON_ARG_SCHEMA,
  TAG_SCHEMA,
  ToolFailure,
  VERBOSITY,
  WINDOW_ARGS,
  appliedBlock,
  buildMeta,
  livePendingNote,
  liveRead,
  liveStatus,
  notes,
  renderDecks,
  holdsCardsSql,
  requireEnum,
  resolveSeasonWindow,
  subject,
} from "../shared.mjs";
import { modeGroupOf } from "../../controls.mjs";
import {
  BATTLE_DOCS,
  durationOf,
  elixirOf,
  isDuel,
  modeClause,
  roundResultsOf,
  roundsPlayed,
  towerHpOf,
  versusOf,
} from "./common.mjs";

/** This row's player's part in a boat battle. The log that recorded it
 *  says boatBattleSide for its owner, who is side 0, so side 1 holds the
 *  other part: the same rule notBoatDefense() applies in SQL. */
const boatRole = (r) =>
  r.boat_battle_side == null
    ? null
    : (r.boat_battle_side === "defender") === (r.side === 0)
      ? "defender"
      : "attacker";

export const battles_query = {
  description:
    "The workhorse: recorded battles with filters and cursor pagination, both perspectives of every battle. Two addressing modes: player_tag (the usual sweep, defaults to the caller; deck_hash narrows it to one deck); battle_id alone (ONE battle, both sides). live: true asks for a battle-log poll no older than a minute (the 'what did they just play' path): served if in hand, otherwise queued while the record answers with live_status pending. Each battle's url is its member page (sign-in required).",
  inputSchema: {
    type: "object",
    properties: {
      player_tag: TAG_SCHEMA,
      ...WINDOW_ARGS,
      season: SEASON_ARG_SCHEMA,
      mode: MODE_SCHEMA,
      game_mode_id: {
        type: "integer",
        description: "Exact game mode id from the API.",
      },
      opponent_tag: {
        type: "string",
        description: "Only battles against this tag.",
      },
      outcome: { type: "string", enum: ["win", "loss", "draw"] },
      with_card: {
        type: "integer",
        description:
          "Card id present in YOUR deck (a duel: in any of its rounds' decks).",
      },
      with_cards: {
        type: "array",
        items: { type: "integer" },
        minItems: 1,
        maxItems: 8,
        description:
          "Card ids ALL present in YOUR deck (any form). Combine with with_card freely; a deck is matched by its played cards, tower troop excluded, and a duel when one of its rounds' decks holds them all.",
      },
      against_card: {
        type: "integer",
        description: "Card id present in an OPPONENT deck.",
      },
      deck_hash: {
        type: "string",
        description:
          "Only the player's battles on this exact deck (see battles_decks).",
      },
      battle_id: {
        type: "string",
        description:
          "Fetch exactly this battle (both perspectives): its battle_id, the short id at the end of its url, or the url itself.",
      },
      game_mode: {
        type: "string",
        description:
          "Case-insensitive substring of the game's mode name ('chaos', 'crazy'); discover names with battles_performance group_by: 'game_mode'.",
      },
      live: {
        type: "boolean",
        description:
          "Ask for a battle-log poll no older than a minute: served from the record if in hand, otherwise queued while the record answers now with live_status pending and retry_after_s.",
      },
      cursor: {
        type: "string",
        description: "Opaque token from a previous response's next_cursor.",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 50,
        default: 25,
        description:
          "Battles per page; above 25 needs verbosity: 'compact'. A FULL page is large - both sides' decks, tower hitpoints, elixir, the comparison block and a duel's rounds - and around ten battles can reach the 48,000-character result cap on a rich page. The refusal when it does names a limit that fits; compact keeps deck_hash, crowns and the outcome.",
      },
      include_total: {
        type: "boolean",
        description:
          "Also return total_count across ALL pages (one cheap count query).",
      },
      verbosity: VERBOSITY(
        "drops per-card decks, support cards and tower_hp (deck_hash stays); use it for wide sweeps.",
      ),
    },
    additionalProperties: false,
  },
  async handler(ctx, args) {
    // Addressing modes (design handoff 2026-09-05): battle_id needs no
    // subject tag, a recorded battle being a universal read. deck_hash is
    // a filter on the subject's battles (its corpus-wide mode, every
    // recorded player's battles on one deck, retired in 13.0.0).
    const byBattle = args.battle_id !== undefined;
    let tag = null;
    if (!byBattle) {
      const s = await subject(ctx.db, ctx.account, args.player_tag, "battles");
      tag = s.tag;
    }
    let live = null;
    if (args.live === true) {
      if (!tag)
        throw new ToolFailure(
          "bad_request",
          "live: true needs a player (player_tag or the default subject), not battle_id.",
        );
      // 1.7.0: asynchronous - a fresh poll is already in the record,
      // otherwise one is queued and the record answers now.
      live = await liveRead(ctx, {
        endpoint: "player_battlelog",
        entityKey: tag,
      });
    }
    const win = await resolveSeasonWindow(ctx, args, {
      seasonDefault: false,
    });
    const tz = win.timezone;
    const limit = Math.min(Math.max(Number(args.limit ?? 25), 1), 50);
    const compact = args.verbosity === "compact";
    // Full battles carry BOTH sides' decks and tower_hp; above the
    // default page size that reliably overruns the result cap. Refuse
    // loudly instead.
    if (!compact && Number(args.limit ?? 25) > 25) {
      throw new ToolFailure(
        "bad_request",
        "limit above 25 requires verbosity: 'compact' (full battles carry both sides' decks).",
        "Use compact for wide sweeps; deck_hash survives compaction.",
      );
    }
    const where = [];
    const params = [];
    // A battle by its id, its short id or its link (9.18.0's url): a
    // short id two battles share answers both.
    const battleIds = byBattle
      ? await resolveBattleRef(ctx.db, args.battle_id)
      : null;
    if (byBattle) {
      params.push(battleIds.length > 0 ? battleIds : [String(args.battle_id)]);
      where.push(`bp.battle_id = any($1)`, `bp.side = 0`);
    } else {
      params.push(tag);
      where.push("bp.player_tag = $1");
    }
    const add = (clause, value) => {
      if (!clause.includes("?")) return where.push(clause);
      params.push(value);
      where.push(clause.replace("?", `$${params.length}`));
    };
    const { from, to } = win;
    if (from) add("bp.battle_time >= ?", from);
    requireEnum(args.outcome, ["win", "loss", "draw"], "outcome");
    if (args.with_card !== undefined) {
      const cardId = Number(args.with_card);
      if (
        !Number.isInteger(cardId) ||
        cardId < 26000000 ||
        cardId >= 29000000
      ) {
        throw new ToolFailure(
          "bad_request",
          `with_card ${args.with_card} is not a Clash Royale card id.`,
          "Card ids are 8-digit values like 26000000; resolve names to ids with cards_catalog.",
        );
      }
    }
    if (to) add("bp.battle_time < ?", to);
    modeClause(args, add);
    if (args.game_mode_id !== undefined)
      add("b.game_mode_id = ?", args.game_mode_id);
    if (args.game_mode)
      add("b.game_mode_name ilike ?", `%${String(args.game_mode)}%`);
    if (args.outcome) add("bp.outcome = ?", args.outcome);
    if (args.deck_hash) add("bp.deck_hash = ?", args.deck_hash);
    // Card filters read the card arrays on the rows that own them
    // (0255): deck cards only (the tower troop has its own column), in
    // any round: round 0 is a 1v1 deck, 1-3 a duel's round decks
    // (feedback #363: a duel never matched, so a war deck played only in
    // duels was invisible to with_card). with_cards wants all of them in
    // ONE deck, so a duel matches on a round.
    if (args.with_card !== undefined) {
      add(holdsCardsSql("bp", "array[?::int]"), Number(args.with_card));
    }
    if (Array.isArray(args.with_cards) && args.with_cards.length > 0) {
      const ids = [...new Set(args.with_cards.map(Number))];
      add(holdsCardsSql("bp", "?::int[]"), ids);
    }
    let opponent = null;
    if (args.opponent_tag) {
      try {
        opponent = normalizeTag(String(args.opponent_tag));
      } catch {
        throw new ToolFailure(
          "invalid_tag",
          `Invalid opponent_tag: ${args.opponent_tag}`,
        );
      }
      add(
        `exists (select 1 from battle_participant o
                   where o.battle_id = bp.battle_id and o.side <> bp.side and o.player_tag = ?)`,
        opponent,
      );
    }
    if (args.against_card !== undefined) {
      add(
        `exists (select 1 from battle_participant o
                   where o.battle_id = bp.battle_id and o.side <> bp.side
                     and ${holdsCardsSql("o", "array[?::int]")})`,
        Number(args.against_card),
      );
    }
    if (args.cursor !== undefined) {
      // Keyset on (battle_time, battle_id): battles are ordered by when
      // they were PLAYED, never by insert order — the archive backfill
      // made those permanently different.
      const m = /^(.+)\|([0-9a-f]{64})$/.exec(String(args.cursor));
      if (!m || Number.isNaN(Date.parse(m[1]))) {
        throw new ToolFailure(
          "bad_request",
          "Invalid cursor.",
          "Cursors are opaque tokens; restart from the first page.",
        );
      }
      // Integrity: the id half must be a real battle. A forged or
      // corrupted-but-parseable cursor otherwise returns an empty page
      // indistinguishable from end-of-data (round-3 finding). Battles
      // are never deleted, so a genuine cursor always passes.
      const { rows: cursorRow } = await ctx.db.query(
        `select 1 from battle where battle_id = $1`,
        [m[2]],
      );
      if (!cursorRow[0]) {
        throw new ToolFailure(
          "bad_request",
          "Invalid cursor (not issued by this server, or corrupted).",
          "Cursors are opaque tokens; restart from the first page.",
        );
      }
      params.push(m[1], m[2]);
      where.push(
        `(bp.battle_time, bp.battle_id) < ($${params.length - 1}, $${params.length})`,
      );
    }

    // Ordered on the PARTICIPANT's copy of battle_time (review 3.3 moved
    // the window there; the order stayed on the battle table until
    // 2026-09-21, when the acceptance suite found limit: 1 for the most-
    // recorded player timing out at 24 s: the planner walked the battle
    // table's time index backwards probing each row for the player).
    // The (player_tag, battle_time) covering index now serves the
    // ordered scan directly; the two columns are equal by construction.
    // One row past the page says whether another page exists: a page that
    // is exactly full can be the last one, and a cursor there opened an
    // empty page (Codex on #464).
    const { rows: fetched } = await ctx.db.query(
      `select b.cursor, b.battle_id, b.battle_time, b.type, b.type_class, b.game_mode_id, b.game_mode_name,
                b.arena, b.arena_id, b.league_number,
                b.event_tag, b.tournament_tag, b.deck_selection, b.is_ladder_tournament,
                b.is_hosted_match, b.boat_battle_side, b.new_towers_destroyed,
                b.prev_towers_destroyed, b.remaining_towers,
                bp.player_tag, bp.side, bp.crowns, bp.trophy_change, bp.starting_trophies, bp.deck_hash,
                bp.elixir_leaked, bp.king_tower_hp, bp.princess_tower_hp_1,
                bp.princess_tower_hp_2, bp.global_rank, bp.deck_avg_level,
                bp.outcome, bp.clan_tag, p.name as player_name, cl.name as clan_name
         from battle_participant bp
         join battle b on b.battle_id = bp.battle_id
         left join player p on p.player_tag = bp.player_tag
         left join clan cl on cl.clan_tag = bp.clan_tag
         where ${where.join(" and ")}
         order by bp.battle_time desc, bp.battle_id desc
         limit ${limit + 1}`,
      params,
    );
    const more = fetched.length > limit;
    const rows = more ? fetched.slice(0, limit) : fetched;

    let others = new Map();
    if (rows.length > 0) {
      const ids = rows.map((r) => r.battle_id);
      const sides = rows.map((r) => r.side);
      const { rows: rest } = await ctx.db.query(
        tag
          ? `select o.battle_id, o.player_tag, o.side, o.crowns, o.deck_hash, o.clan_tag,
                  o.king_tower_hp, o.princess_tower_hp_1, o.princess_tower_hp_2,
                  o.elixir_leaked, o.global_rank, o.deck_avg_level,
                  o.starting_trophies, o.trophy_change, o.outcome, p.name,
                  cl.name as clan_name
           from battle_participant o join player p on p.player_tag = o.player_tag
           left join clan cl on cl.clan_tag = o.clan_tag
           where o.battle_id = any($1) and o.player_tag <> $2`
          : `select o.battle_id, o.player_tag, o.side, o.crowns, o.deck_hash, o.clan_tag,
                  o.king_tower_hp, o.princess_tower_hp_1, o.princess_tower_hp_2,
                  o.elixir_leaked, o.global_rank, o.deck_avg_level,
                  o.starting_trophies, o.trophy_change, o.outcome, p.name,
                  cl.name as clan_name
           from battle_participant o join player p on p.player_tag = o.player_tag
           left join clan cl on cl.clan_tag = o.clan_tag
           join unnest($1::text[], $2::int[]) me(battle_id, side)
             on me.battle_id = o.battle_id
           where o.side <> me.side`,
        tag ? [ids, tag] : [ids, sides],
      );
      others = rest.reduce((map, r) => {
        if (!map.has(r.battle_id)) map.set(r.battle_id, []);
        map.get(r.battle_id).push(r);
        return map;
      }, new Map());
    }

    // Each battle's public page (9.18.0): the link a person is handed.
    const links = await battleLinks(
      ctx.db,
      rows.map((r) => r.battle_id),
    );
    // Decks render from the card rows (0091) for the page's battles;
    // compact needs only rounds_played, which the same rows carry.
    const decks = await renderDecks(
      ctx.db,
      rows.map((r) => r.battle_id),
    );
    const deckOf = (o) => decks.get(`${o.battle_id}|${o.player_tag}`) ?? null;
    // The tower troop's level (slot 0, rendered as supportCards): towers
    // one level apart start 1,564 HP apart (Gym #97).
    const towerLevel = (o) => deckOf(o)?.supportCards?.[0]?.level ?? null;
    // A duel is a battle played as games, each on its own deck: a river
    // race duel, and any other battle the API sends rounds[] for (the
    // 1v1 Duel friendly, an event's multi-deck mode). The record says
    // which by the rows it holds, so a duel is known by its round decks
    // as well as by its type: a type list alone left an event duel with
    // no games on its page.
    const duelRow = (r) => isDuel(r.type, Array.isArray(deckOf(r)?.rounds));
    // A duel's round results (0151). Only a duel has them, and only
    // full verbosity carries them, so the read is skipped entirely on
    // a page without one.
    const roundRows = new Map();
    if (!compact && rows.some(duelRow)) {
      const { rows: rr } = await ctx.db.query(
        `select battle_id, player_tag, round, crowns, king_tower_hp,
                  princess_tower_hp_1, princess_tower_hp_2, elixir_leaked
             from battle_participant_round
            where battle_id = any($1)
            order by player_tag, round`,
        [rows.filter(duelRow).map((r) => r.battle_id)],
      );
      for (const x of rr) {
        const k = `${x.battle_id}|${x.player_tag}`;
        if (!roundRows.has(k)) roundRows.set(k, []);
        roundRows.get(k).push(x);
      }
    }
    const roundsFor = (o) => roundRows.get(`${o.battle_id}|${o.player_tag}`);
    const leaked = (v) => (v === null || v === undefined ? null : Number(v));
    // A duel's leaked elixir is the SUM of its games, as the note, the
    // outputSchema and the docs say (Gym #96): the API's top-level
    // counter is the final game's. The per-game rows carry each; a duel
    // recorded before them keeps the counter it has.
    const leakOf = (o) => {
      const rounds = roundsFor(o); // loaded for duel battles only
      const games = (rounds ?? [])
        .map((g) => leaked(g.elixir_leaked))
        .filter((v) => v !== null);
      return games.length
        ? Number(games.reduce((a, v) => a + v, 0).toFixed(2))
        : leaked(o.elixir_leaked);
    };
    let leakRows = 0;
    let towerGapRows = 0;
    let towerUnknownRows = 0;
    let warVsRows = 0;
    let floorLosses = 0;
    let duelRows = 0;
    const battles = rows.map((r) => {
      if (duelRow(r)) duelRows++;
      const rest = others.get(r.battle_id) ?? [];
      // The other side's leak (feedback #58): the log row carries both
      // sides' counters and the record kept both; a caller was paying
      // one battles_query per opponent to reconstruct the pair.
      const shape = (o) => ({
        player_tag: o.player_tag,
        name: o.name,
        // Explicit, so "never captured" is distinguishable from "field not
        // populated on this path" (feedback #14).
        name_known: o.name !== null,
        crowns: o.crowns,
        // Their own trophy change and count going in (9.18.0): the
        // record always held them; a battle page shows both sides'.
        trophy_change: o.trophy_change ?? null,
        starting_trophies: o.starting_trophies ?? null,
        deck_hash: o.deck_hash,
        clan_tag: o.clan_tag,
        clan_name: o.clan_name ?? null,
        // Their global leaderboard position at battle time, null
        // unless they were ranked then (0151).
        global_rank: o.global_rank ?? null,
        ...roundsPlayed(deckOf(o)),
        ...(compact
          ? {}
          : {
              deck: deckOf(o),
              elixir: elixirOf(leakOf(o), null, r.type, deckOf(o)),
              tower_hp: towerHpOf(o),
              ...(roundsFor(o)
                ? { rounds: roundResultsOf(roundsFor(o), undefined) }
                : {}),
            }),
      });
      const opponents = rest.filter((o) => o.side !== r.side);
      const myLeak = leakOf(r);
      const oppLeak = opponents.length === 1 ? leakOf(opponents[0]) : null;
      if (!compact && myLeak !== null) leakRows++;
      if (!compact && opponents.length === 1 && !duelRow(r)) {
        const a = towerLevel(r);
        const b = towerLevel(opponents[0]);
        if (a !== null && b !== null && a !== b) towerGapRows++;
        // River race rows record no support cards on either side (#150),
        // so the level is unknown there - which is not "equal".
        if (a === null || b === null) towerUnknownRows++;
        if (/^riverRace/.test(String(r.type)) && r.starting_trophies !== null)
          warVsRows++;
      }
      if (r.type === "PvP" && r.outcome === "loss" && r.trophy_change === null)
        floorLosses++;
      return {
        battle_id: r.battle_id,
        url: links.get(r.battle_id)?.url ?? null,
        battle_time: r.battle_time.toISOString(),
        ...(tz ? { battle_time_local: formatLocal(r.battle_time, tz) } : {}),
        type: r.type,
        game_mode: { id: r.game_mode_id, name: r.game_mode_name },
        // One shape with trophy_floor.arena and modal_arena (4.0.0):
        // the name has been on every row since 0001, the id since the
        // 0131 backfill (null on a row it never reached).
        arena: { id: r.arena_id, name: r.arena },
        league_number: r.league_number,
        // The contract's fold of type (modes.ts), so no consumer keeps
        // its own copy of the table (3.15.0).
        mode_group: modeGroupOf(r.type, r.event_tag),
        // The battle's own facts (0131): which event or tournament, and
        // whether the deck was drafted or the player's own. Compact
        // keeps deck_selection alone, the one that changes what a deck
        // row means.
        ...(compact
          ? { deck_selection: r.deck_selection }
          : {
              context: {
                event_tag: r.event_tag,
                tournament_tag: r.tournament_tag,
                ladder_tournament: r.is_ladder_tournament,
                hosted: r.is_hosted_match,
                deck_selection: r.deck_selection,
              },
            }),
        // A boat battle's own story: which side attacked and the towers
        // before, after and left standing.
        // Compact keeps the side (Gym #263: a sweep could not tell an
        // attack from a defense, which is not the member's battle).
        // `side` is the API's boatBattleSide, said by the log that
        // recorded the battle, whose owner is side 0; `role` is this
        // row's player's, flipped for side 1 as notBoatDefense() does.
        ...(r.type_class === "boat"
          ? compact
            ? { boat: { side: r.boat_battle_side, role: boatRole(r) } }
            : {
                boat: {
                  side: r.boat_battle_side,
                  role: boatRole(r),
                  towers_before: r.prev_towers_destroyed,
                  towers_after: r.new_towers_destroyed,
                  remaining: r.remaining_towers,
                },
              }
          : {}),
        // What the signature proves about the battle itself. The log
        // carries no duration; the crown pair bounds it.
        ...(compact
          ? {}
          : {
              inferred: {
                duration:
                  opponents.length === 1
                    ? durationOf(r, opponents[0], r.type)
                    : null,
              },
            }),
        me: {
          // Who this row is, when the call did not name one subject
          // (a battle by id).
          ...(tag ? {} : { player_tag: r.player_tag, name: r.player_name }),
          outcome: r.outcome,
          crowns: r.crowns,
          trophy_change: r.trophy_change,
          starting_trophies: r.starting_trophies,
          clan_tag: r.clan_tag ?? null,
          clan_name: r.clan_name ?? null,
          global_rank: r.global_rank ?? null,
          deck_hash: r.deck_hash,
          ...roundsPlayed(deckOf(r)),
          ...(compact
            ? {}
            : {
                deck: deckOf(r),
                elixir: elixirOf(myLeak, oppLeak, r.type, deckOf(r)),
                tower_hp: towerHpOf(r),
                ...(roundsFor(r)
                  ? {
                      rounds: roundResultsOf(
                        roundsFor(r),
                        opponents.length === 1
                          ? roundsFor(opponents[0])
                          : undefined,
                      ),
                    }
                  : {}),
                // The differences the row always held both halves of.
                vs:
                  opponents.length === 1 && !duelRow(r)
                    ? versusOf(
                        { ...r, tower_level: towerLevel(r) },
                        {
                          ...opponents[0],
                          tower_level: towerLevel(opponents[0]),
                        },
                        r.type,
                        Array.isArray(deckOf(r)?.rounds),
                      )
                    : null,
              }),
        },
        teammates: rest.filter((o) => o.side === r.side).map(shape),
        opponents: opponents.map(shape),
      };
    });

    // The whole match set: the page's filters minus the cursor (the
    // cursor positions a page; the total describes every page). Parameters up to the highest one the clauses name.
    const setWhere = where.filter(
      (w) => !w.includes("(bp.battle_time, bp.battle_id) <"),
    );
    const setParams = params.slice(
      0,
      Math.max(
        0,
        ...[...setWhere.join(" ").matchAll(/\$(\d+)/g)].map((m) =>
          Number(m[1]),
        ),
      ),
    );

    let totalCount;
    // The total counts every row this tool returns, a boat defense
    // included; the statistics tools leave those out. Said with the
    // number, or 44 here against 42 there reads as a fault (2026-12-24).
    let defensesInTotal = 0;
    if (args.include_total === true) {
      const { rows: cnt } = await ctx.db.query(
        `select count(*)::int as n,
                count(*) filter (where not (${notBoatDefense("bp", { lookupByKey: true })}))::int as defenses
           from battle_participant bp join battle b on b.battle_id = bp.battle_id
           where ${setWhere.join(" and ")}`,
        setParams,
      );
      totalCount = cnt[0].n;
      if (tag) defensesInTotal = cnt[0].defenses;
    }

    // The subject's last-observed name beside its tag: the page's rows
    // carry it when there are any, and an empty page still names who.
    let subjectName = null;
    if (tag) {
      subjectName = rows[0]?.player_name ?? null;
      if (subjectName === null) {
        const { rows: named } = await ctx.db.query(
          `select name from player where player_tag = $1`,
          [tag],
        );
        subjectName = named[0]?.name ?? null;
      }
    }

    // Empty page + a window that ends before the first recorded battle
    // reads as "player was inactive" unless we say otherwise.
    const caveats = [];
    if (battles.length === 0 && to && tag) {
      const { rows: firstRec } = await ctx.db.query(
        `select min(battle_time) as first from battle_participant where player_tag = $1`,
        [tag],
      );
      const first = firstRec[0]?.first;
      if (first && to.getTime() < first.getTime()) {
        caveats.push(
          `window_precedes_recording: the window ends before this player's first recorded battle (${first.toISOString()}); emptiness means no COVERAGE, not inactivity.`,
        );
      }
    }

    return {
      ...(tag ? { player_tag: tag, name: subjectName } : {}),
      // The battle asked for: its full id once the reference named one.
      ...(byBattle
        ? {
            battle_id:
              battleIds.length === 1 ? battleIds[0] : String(args.battle_id),
          }
        : {}),
      applied: appliedBlock({
        window: win.echo,
        limit,
        verbosity: compact ? "compact" : "full",
        mode: args.mode,
        outcome: args.outcome,
        game_mode: args.game_mode,
        game_mode_id: args.game_mode_id,
        opponent_tag: opponent ?? undefined,
        deck_hash: args.deck_hash,
        with_card: args.with_card,
        against_card: args.against_card,
        live: args.live === true ? true : undefined,
      }),
      ...(live ? { live_status: liveStatus(live) } : {}),
      battles,
      ...(totalCount !== undefined ? { total_count: totalCount } : {}),
      // Explicit null = end of results (absent-vs-null was ambiguous).
      next_cursor: more
        ? `${rows[rows.length - 1].battle_time.toISOString()}|${rows[rows.length - 1].battle_id}`
        : null,
      notes: notes(
        livePendingNote(live),
        compact ? null : ARCHETYPE_NOTE,
        win.seasonNotes,
        caveats,
        defensesInTotal > 0
          ? `total_count includes ${defensesInTotal} boat ${defensesInTotal === 1 ? "defense" : "defenses"} (boat.role defender: a rival attacked the boat and the defense deck answered). They are not the player's own battles, so battles_performance counts that many fewer, and battles_decks and battles_cards leave them out too.`
          : null,
        "me.vs is every comparison the row already held both halves of, as me MINUS the one opponent: crowns, deck_level (the level edge in THIS battle, from the cards as played), starting_trophies (on ladder, what matchmaking paired), tower_hp (hitpoints REMAINING on both sides) and tower_level (the tower troop's level). tower_hp is a margin of victory only when tower_level is 0. Null on 2v2, duels and boat battles (a defense against an attack), and a field is null where the record lacks a side's value. Read these before the absolute numbers - a leak, a level or a tower total means little except against the other side's.",
        towerGapRows > 0
          ? `${towerGapRows} ${towerGapRows === 1 ? "row's towers" : "rows' towers"} started unequal (tower levels differ; vs.tower_level is not 0): a tower one level higher starts with more hitpoints (1,564 more across the three towers at 16 against 15), so vs.tower_hp there carries the starting gap as well as the damage - it is not a margin of victory.`
          : null,
        towerUnknownRows > 0
          ? `${towerUnknownRows} ${towerUnknownRows === 1 ? "row carries" : "rows carry"} no tower level on one side or both (vs.tower_level null: river race rows record no support cards), so those towers may have started unequal and vs.tower_hp there is not a margin of victory.`
          : null,
        warVsRows > 0
          ? `On river race rows, starting_trophies is each side's Trophy Road count, and war matchmaking draws opponents from the racing clans without pairing on it, so vs.starting_trophies there is not what matchmaking paired (on ladder it is).`
          : null,
        "inferred.duration is what the battle's signature PROVES about its length, never a measurement: the log carries no duration. A King Tower is the only way to end before regulation, so a three-crown finish is at_most_s 300 with no floor; any other finish ran at least 180 s; and level crowns means overtime expired and the tiebreaker resolved it, which is exactly 300 s. Head-to-head 1v1 only - a duel sums crowns over up to three games and a boat battle has no overtime - basis is which rule fired: king_tower_fell (a King Tower ended it, so nothing bounds it below), regulation_ran (no King Tower, so it reached at least 3:00; whether it ended there or in overtime is not recorded) or overtime_expired.",
        "global_rank is the player's global leaderboard position as the API reported it ON that battle - null unless they were ranked at the time, and not a rank in this record: it says you met a ranked opponent, never how they rank now.",
        // Only when the page holds a duel (11.12.1): the note names
        // rounds_played and rounds[], which only a duel row carries.
        duelRows === 0
          ? null
          : "Duel rows (riverRaceDuel*, and any battle whose decks sit under deck.rounds[], such as an event's multi-deck mode) collapse up to three games: crowns sum across rounds, elixir.leaked sums across rounds for both sides (elixir.rounds says how many and elixir.differential is null), tower_hp describes the final round only, deck_hash is null, decks sit under deck.rounds[] and rounds_played says how many. rounds[] carries each GAME's own result - crowns, tower_hp and elixir with its own differential - on the same round numbers deck.rounds[] uses, so read it rather than the summed values when the question is about one game (6.16.0; empty on a duel recorded before the round results were kept).",
        compact
          ? null
          : "Deck card levels are the in-game 1-16 scale; form is the FORM played (base, evolution or hero), never a level; tower_hp is hitpoints REMAINING at the end (null = not reported by the game).",
        leakRows > 0
          ? "elixir is each side's own leaked-elixir counter with its caveat on the object: read elixir.differential (me minus the one opponent, null on duels - a duel's per-round differentials ride rounds[]) before elixir.leaked, and neither as a skill measure."
          : null,
        floorLosses > 0
          ? `${floorLosses} ladder ${floorLosses === 1 ? "loss carries" : "losses carry"} trophy_change null: a loss standing ON the arena's trophy floor costs nothing and the game omits the field, and a loss just above the floor is clamped to it, so trophy sums understate losses for a floored player (battles_performance.trophy_floor names the floor).`
          : null,
      ),
      docs: BATTLE_DOCS,
      meta: await buildMeta(
        ctx.db,
        ctx.account,
        tag ?? rows[0]?.player_tag ?? "#",
        ["player_battlelog"],
        { timezone: tz, windowTo: win.to },
      ),
    };
  },
};
