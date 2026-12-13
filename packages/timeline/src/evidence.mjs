import { SESSION_GAP_MS } from "@elixir-mcp/record/sessions";
import { MIN_MS, iso, CROSSINGS } from "./identity.mjs";
import { trophiesAreStanding } from "@elixir-mcp/record/battle-values";
import { modeGroupOf } from "@elixir-mcp/contracts";
import { deckIdentities, deckCardsWithCost } from "./deck-identity.mjs";
import { DECK, EVIDENCE, LEARNED_LATE } from "./story-format.mjs";
import { createHash } from "node:crypto";
import { chaosChoice } from "@elixir-mcp/record/badge-names";
import { playerEventProofSql } from "@elixir-mcp/record/event-origin";
import { battleLinks } from "@elixir-mcp/record/battle-links";

/**
 * A sitting's story (battle_session and session_standout are one story):
 * anchored at its first battle, found by walking back past the battles a
 * window holds while the gap stays under the session split, so the same
 * sitting read through two windows has one start (the player path builds
 * sessions from the battles a window learned). The walk and the count
 * read the player's own battles as the timeline counts them: every battle
 * at its played time however late Elixir learned it (2026-11-23), never a
 * boat defense (0171). Bounded at 200 steps.
 *
 * `battles` counts the sitting from that first battle through `upToMs`:
 * the revision, so a sitting told at 20 battles and read again at 40 is
 * the same story, grown. `learned_late` says every one of those battles
 * was a late capture (learned a day or more after it was played): the
 * sitting is told, never sent as news (learnedLate).
 */
export const SITTING_WALK_STEPS = 200;
/** The player's own battles as the timeline counts them: every battle
 *  but a boat defense (0171), however late the record learned it. */
export const OWN_BATTLE_SQL = `not (b.boat_battle_side is not null
                  and (b.boat_battle_side = 'defender') = (bp.side = 0))`;
export async function sittingAnchors(db, sittings) {
  if (sittings.length === 0) return [];
  const own = OWN_BATTLE_SQL;
  const { rows } = await db.query(
    `with recursive s as (
       select t.i, t.p, to_timestamp(t.st / 1000.0) as start, to_timestamp(t.up / 1000.0) as upto
         from unnest($1::int[], $2::text[], $3::float8[], $4::float8[]) as t(i, p, st, up)
     ), walk as (
       select s.i, s.p, s.start as cur, 0 as steps from s
       union all
       select w.i, w.p, prev.battle_time, w.steps + 1
         from walk w
         cross join lateral (
           select bp.battle_time
             from battle_participant bp join battle b on b.battle_id = bp.battle_id
            where bp.player_tag = w.p
              and bp.battle_time < w.cur
              and bp.battle_time > w.cur - interval '${SESSION_GAP_MS / MIN_MS} minutes'
              and ${own}
            order by bp.battle_time desc limit 1) prev
        where w.steps < ${SITTING_WALK_STEPS}
     ), anchor as (select i, min(cur) as anchor, max(steps) as steps from walk group by i)
     select s.i, a.anchor, a.steps, refs.battles, refs.fingerprint, refs.observed_at,
            refs.learned_late
       from s join anchor a on a.i = s.i
       cross join lateral (
         select count(*)::int as battles,
                md5(string_agg(r.battle_id, ',' order by r.battle_time, r.battle_id)) as fingerprint,
                max(r.created_at) as observed_at,
                coalesce(bool_and(r.battle_time < r.created_at - interval '1 day'), false) as learned_late
           from (select distinct b.battle_id, b.battle_time, b.created_at
                   from battle_participant bp join battle b on b.battle_id = bp.battle_id
                  where bp.player_tag = s.p and bp.battle_time >= a.anchor
                    and bp.battle_time <= s.upto and ${own}) r
       ) refs`,
    [
      sittings.map((_, i) => i),
      sittings.map((x) => x.player_tag),
      sittings.map((x) => x.startMs),
      sittings.map((x) => x.upToMs),
    ],
  );
  const out = new Array(sittings.length);
  for (const r of rows)
    out[r.i] = {
      anchor: iso(r.anchor),
      battles: r.battles,
      complete: r.steps < SITTING_WALK_STEPS,
      fingerprint: r.fingerprint,
      observed_at: iso(r.observed_at),
      learned_late: r.learned_late === true,
    };
  return out;
}
/**
 * How a standout sitting went (2026-10-11, "moments carry the story"):
 * `teammate`, the partner in most of the sitting's 2v2 battles, so two
 * clanmates' sittings of the same games say so and a narrator can tell
 * them as one (feedback #370: two identical 8W-1L lines); and
 * `best_win`, the win over the opponent who started it with the most
 * trophies, as a crossing battle is said. Each from the sitting's own
 * battles (never a boat defense); absent when the
 * record holds no partner, or no win over an opponent with recorded
 * trophies: absence over a guess.
 */
export async function sittingDetails(db, sittings) {
  const out = sittings.map(() => ({}));
  if (sittings.length === 0) return out;
  // The other participants of the sitting's wins (the opponents best_win
  // rates) and of its 2v2 games (the partner), without their names: a
  // month of a clan's standouts is thousands of games, and a name lookup
  // per participant cost 3.2 s live (acceptance, 2026-10-11). Names are
  // read after, for the few players the details name.
  const { rows } = await db.query(
    `select t.i, bp.battle_id, bp.battle_time, b.type, b.event_tag, b.game_mode_name, bp.side,
            bp.outcome, bp.crowns, bp.trophy_change, bp.starting_trophies,
            o.player_tag as other_tag, o.side as other_side,
            o.crowns as other_crowns, o.starting_trophies as other_trophies
       from unnest($1::int[], $2::text[], $3::float8[], $4::float8[]) as t(i, p, st, en)
       join battle_participant bp on bp.player_tag = t.p
        and bp.battle_time >= to_timestamp(t.st / 1000.0)
        and bp.battle_time <= to_timestamp(t.en / 1000.0)
       join battle b on b.battle_id = bp.battle_id
       join battle_participant o on o.battle_id = bp.battle_id and o.player_tag <> bp.player_tag
        and (o.side = bp.side or bp.outcome = 'win')
      where ${OWN_BATTLE_SQL}
      order by t.i, bp.battle_time, bp.battle_id, o.side, o.player_tag`,
    [
      sittings.map((_, i) => i),
      sittings.map((x) => x.player_tag),
      sittings.map((x) => x.startMs),
      sittings.map((x) => x.endMs),
    ],
  );
  const battles = sittings.map(() => new Map());
  for (const r of rows) {
    const byId = battles[r.i];
    if (!byId.has(r.battle_id)) byId.set(r.battle_id, { ...r, others: [] });
    byId.get(r.battle_id).others.push({
      player_tag: r.other_tag,
      side: r.other_side,
      crowns: r.other_crowns,
      starting_trophies: r.other_trophies ?? null,
    });
  }
  for (const [i, byId] of battles.entries()) {
    const partners = new Map();
    let best = null;
    let bestRating = null;
    for (const b of byId.values()) {
      for (const o of b.others.filter((x) => x.side === b.side)) {
        const had = partners.get(o.player_tag);
        partners.set(o.player_tag, {
          player_tag: o.player_tag,
          battles: (had?.battles ?? 0) + 1,
        });
      }
      // A challenge's win counter or a tournament's score rates nobody
      // (#384): only a win whose trophies are a standing is rated.
      if (
        b.outcome !== "win" ||
        !trophiesAreStanding(b.type, b.event_tag, b.game_mode_name)
      )
        continue;
      const opponents = b.others.filter((x) => x.side !== b.side);
      const ratings = opponents
        .map((o) => o.starting_trophies)
        .filter((v) => typeof v === "number");
      if (!opponents.length || !ratings.length) continue;
      const rating = Math.max(...ratings);
      // Highest-rated opponent first; then more crowns; then the earlier
      // win (the rows come in battle order, so a tie keeps the first).
      if (
        best === null ||
        rating > bestRating ||
        (rating === bestRating && (b.crowns ?? 0) > (best.crowns ?? 0))
      ) {
        best = { ...b, opponents };
        bestRating = rating;
      }
    }
    if (partners.size) {
      const [teammate] = [...partners.values()].sort(
        (a, z) =>
          z.battles - a.battles || a.player_tag.localeCompare(z.player_tag),
      );
      out[i].teammate = teammate;
    }
    if (best) {
      const one = best.opponents.length === 1 ? best.opponents[0] : null;
      out[i].best_win = {
        battle_id: best.battle_id,
        battle_time: iso(best.battle_time),
        type: best.type,
        mode: modeGroupOf(best.type, best.event_tag),
        ...(one
          ? {
              opponent: {
                player_tag: one.player_tag,
                starting_trophies: one.starting_trophies,
              },
            }
          : {
              opponents: best.opponents.map((o) => ({
                player_tag: o.player_tag,
                starting_trophies: o.starting_trophies,
              })),
            }),
        crowns: best.crowns,
        crowns_against: best.opponents[0]?.crowns ?? null,
        trophy_change: best.trophy_change,
        ...(typeof best.starting_trophies === "number" &&
        typeof best.trophy_change === "number"
          ? { trophies_after: best.starting_trophies + best.trophy_change }
          : {}),
      };
    }
  }
  const tags = new Set();
  for (const d of out) {
    if (d.teammate) tags.add(d.teammate.player_tag);
    const opponents = d.best_win
      ? (d.best_win.opponents ?? [d.best_win.opponent])
      : [];
    for (const o of opponents) tags.add(o.player_tag);
  }
  if (tags.size === 0) return out;
  const { rows: named } = await db.query(
    `select player_tag, name from player where player_tag = any($1::text[])`,
    [[...tags]],
  );
  const names = new Map(named.map((r) => [r.player_tag, r.name]));
  const name = (o) => ({
    player_tag: o.player_tag,
    name: names.get(o.player_tag) ?? null,
    ...(o.battles === undefined ? {} : { battles: o.battles }),
    ...(o.starting_trophies === undefined
      ? {}
      : { starting_trophies: o.starting_trophies }),
  });
  for (const d of out) {
    if (d.teammate) d.teammate = name(d.teammate);
    if (d.best_win?.opponent) d.best_win.opponent = name(d.best_win.opponent);
    if (d.best_win?.opponents)
      d.best_win.opponents = d.best_win.opponents.map(name);
  }
  return out;
}
/** The story of one sitting: its id from the anchor, its revision. */
export const sittingStory = (playerTag, anchored, fallbackStart) => ({
  key: ["sitting", playerTag, anchored?.anchor ?? fallbackStart],
  revision: Math.max(1, anchored?.battles ?? 1),
});
/** A sitting's score facts from its battles in order (sessionSpark), or
 *  null when the record kept no crowns. Read by Home's feed, the session
 *  page and the digest (2026-11-16). The widest win (ties: the earlier) and the wins
 *  that took three crowns. Facts only: no judgement of the sitting. */
export function scoresOf(spark) {
  if (!Array.isArray(spark)) return null;
  const scored = spark.filter(
    (b) =>
      b.outcome === "win" &&
      typeof b.crowns === "number" &&
      typeof b.against === "number",
  );
  if (scored.length === 0) return null;
  let best = scored[0];
  for (const b of scored)
    if (b.crowns - b.against > best.crowns - best.against) best = b;
  // A battle read since 2026-11-17 says how it was won (winOf); an older
  // stored spark falls back to its crowns.
  const flagged = spark.some((b) => "three" in b || "overtime" in b);
  const overtime = spark.filter((b) => b.overtime).length;
  return {
    best_win: `${best.crowns}-${best.against}`,
    three_crowns: flagged
      ? spark.filter((b) => b.three).length
      : scored.filter((b) => b.crowns >= 3).length,
    ...(overtime > 0 ? { overtime_wins: overtime } : {}),
  };
}

/** A highlight's two decks for the website (design canvas, 2026-11-13):
 *  `{mine, theirs}`, each `{label, cards}`, theirs null unless one
 *  opponent. Web-only; MCP's battle_highlight facts are unchanged. */
export const VERSUS = Symbol("highlight decks");
export const highlightVersus = (item) => item?.[VERSUS] ?? null;
/** A deck switch shows its deck as a sitting does (0289): the label and
 *  eight cards under the deck symbol, for the website's deck row; MCP's
 *  facts keep the label. Returns the spread for a ledger row, `{}` for
 *  any other kind or a deck the record kept no cards for. */
export async function switchDecks(db, rows) {
  const hashes = rows
    .filter((r) => r.event_type === "deck_switched" && r.deck_hash)
    .map((r) => r.deck_hash);
  const ids = hashes.length ? await deckIdentities(db, hashes) : new Map();
  return (r) => {
    if (r.event_type !== "deck_switched") return {};
    const identity = ids.get(r.deck_hash);
    const cards = identity ? deckCardsWithCost(identity) : null;
    return cards?.length
      ? { [DECK]: { label: r.payload?.deck ?? null, cards } }
      : {};
  };
}
/** The deck symbol on an item, when the sitting has one. */
export const deckOf = (s) => (s.deckRow ? { [DECK]: s.deckRow } : {});
const evidenceVersion = (...parts) =>
  `ev_${createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 24)}`;
export function crossingEvidence(row, origin) {
  if (!CROSSINGS.has(row.event_type)) return {};
  const ref = row.payload?.promoted_by ?? row.payload?.crossed_by;
  const observedAt = iso(row.evidence_observed_at ?? row.window_end);
  const evidence = {
    kind: "crossing",
    attachment_revision: row.evidence_version ?? 1,
    status: ref?.battle_id ? "proved" : "unknown",
    version: evidenceVersion(
      origin ?? row.origin_event_id ?? row.event_id,
      row.evidence_version ?? 1,
      ref?.battle_id ?? null,
    ),
    observed_at: observedAt,
    observed_at_basis:
      row.observed_at_basis ??
      (row.evidence_observed_at ? "recorded_observation" : "legacy_window"),
    observation_window: {
      from: iso(row.origin_window_start ?? row.window_start),
      to: iso(row.origin_window_end ?? row.window_end),
    },
    count: ref?.battle_id ? 1 : 0,
    completeness: ref?.battle_id ? "proved_crossing" : "unknown",
  };
  return {
    evidence,
    [EVIDENCE]: {
      kind: "crossing",
      battleId: ref?.battle_id ?? null,
      playerTag: row.player_tag,
      origin: origin ?? row.origin_event_id ?? row.event_id,
    },
  };
}
/** A sitting's evidence, and whether the record learned the whole sitting
 *  late (learnedLate). */
export function sessionEvidence(playerTag, anchored, through, open) {
  const evidence = {
    kind: "session",
    status: "recorded_only",
    version: evidenceVersion(
      playerTag,
      anchored?.anchor,
      through,
      anchored?.fingerprint,
    ),
    observed_at: anchored?.observed_at ?? through,
    observed_at_basis: "recorded_capture",
    count: anchored?.battles ?? 0,
    completeness: anchored?.complete ? "recorded_sitting" : "anchor_bound",
    capture_completeness: "unknown",
    open: Boolean(open),
    from: anchored?.anchor ?? through,
    through,
  };
  return {
    evidence,
    [EVIDENCE]: {
      kind: "session",
      playerTag,
      from: evidence.from,
      through,
    },
    ...(anchored?.learned_late ? { [LEARNED_LATE]: true } : {}),
  };
}

/** Who was on the other side of a page of games: the record's public facts,
 *  by in-game name (a nickname is its account's own and is never here). A
 *  name the record has not read is null, and the tag still says who. */
async function evidenceOpponents(db, records) {
  const played = records.filter((r) => r.side !== null && r.side !== undefined);
  const out = new Map();
  if (played.length === 0) return out;
  const { rows } = await db.query(
    `select o.battle_id, o.player_tag, p.name, o.crowns, o.clan_tag,
            cl.name as clan_name
       from unnest($1::text[], $2::int[]) me(battle_id, side)
       join battle_participant o on o.battle_id = me.battle_id and o.side <> me.side
       left join player p on p.player_tag = o.player_tag
       left join clan cl on cl.clan_tag = o.clan_tag
      order by o.battle_id, o.player_tag`,
    [played.map((r) => r.battle_id), played.map((r) => r.side)],
  );
  for (const r of rows) {
    if (!out.has(r.battle_id)) out.set(r.battle_id, []);
    out.get(r.battle_id).push({
      player_tag: r.player_tag,
      name: r.name ?? null,
      crowns: r.crowns,
      clan_tag: r.clan_tag ?? null,
      clan_name: r.clan_name ?? null,
    });
  }
  return out;
}

/** A page of a sitting's games as the website draws them (Home's opened
 *  session, 2026-11-13): the deck each was played with, a 2v2's teammate
 *  and a duel's games. One statement for the page, scoped by its battle ids
 *  and the one player, then the page's decks named in one more read. What
 *  the record lacks is left out: no deck when no deck row was kept, no
 *  game's result when its crowns were level (the tiebreak is the tower
 *  hitpoints, which the battle page reads). Game names only, never a
 *  nickname. `decks` is the page's distinct decks, the player's first; a
 *  battle names its own by index (`deck`), and its one opponent's
 *  (`opponent_deck`, 2026-11-16: the session page draws both). */
async function sessionGameDetail(db, playerTag, records, deckCounts = {}) {
  const byBattle = new Map();
  const decks = [];
  if (records.length === 0) return { byBattle, decks };
  const { rows } = await db.query(
    `select bp.battle_id, bp.deck_hash, bp.chaos_modifiers,
            least(nullif(bp.king_tower_hp,0), nullif(bp.princess_tower_hp_1,0),
                  nullif(bp.princess_tower_hp_2,0)) as surviving_hp,
            (select coalesce(jsonb_agg(jsonb_build_object(
                      'player_tag', t.player_tag, 'name', tp.name)
                      order by t.player_tag), '[]'::jsonb)
               from battle_participant t
               left join player tp on tp.player_tag = t.player_tag
              where t.battle_id = bp.battle_id and t.side = bp.side
                and t.player_tag <> bp.player_tag) as teammates,
            -- The other side's deck, when one player was on it (a 2v2's
            -- two decks are not one opponent's).
            (select case when count(*) = 1 then min(o.deck_hash) end
               from battle_participant o
              where o.battle_id = bp.battle_id and o.side <> bp.side)
              as opponent_deck_hash,
            (select coalesce(jsonb_agg(jsonb_build_object(
                      'round', r.round, 'crowns', r.crowns, 'against', o.crowns)
                      order by r.round), '[]'::jsonb)
               from battle_participant_round r
               left join lateral (
                 select ro.crowns
                   from battle_participant op
                   join battle_participant_round ro
                     on ro.battle_id = op.battle_id
                    and ro.player_tag = op.player_tag and ro.round = r.round
                  where op.battle_id = bp.battle_id and op.side <> bp.side
                  order by op.player_tag limit 1) o on true
              where r.battle_id = bp.battle_id
                and r.player_tag = bp.player_tag) as rounds
       from battle_participant bp
      where bp.battle_id = any($1::text[]) and bp.player_tag = $2`,
    [records.map((r) => r.battle_id), playerTag],
  );
  const ids = await deckIdentities(db, [
    ...rows.map((r) => r.deck_hash),
    ...rows.map((r) => r.opponent_deck_hash).filter(Boolean),
  ]);
  const deckIndex = new Map();
  // A deck's index in the page's `decks`, added on first sight; null when
  // the record kept no cards for it.
  const indexOf = (hash) => {
    const identity = hash ? ids.get(hash) : null;
    const cards = identity ? deckCardsWithCost(identity) : null;
    if (!cards?.length) return null;
    if (!deckIndex.has(hash)) {
      const a = identity.archetype;
      deckIndex.set(hash, decks.length);
      decks.push({
        // A deck with no attested shape keeps its cards and no label.
        label: a?.label && a.family !== "unclassified" ? a.label : null,
        cards,
      });
    }
    return deckIndex.get(hash);
  };
  // The player's own decks first, so a page's first decks are theirs.
  // Each says how many of the whole sitting's battles it played
  // (`battles`, 2026-11-17), so a sitting longer than one page counts
  // exactly rather than from the page in hand.
  for (const r of rows) {
    const i = indexOf(r.deck_hash);
    if (i !== null && decks[i].battles === undefined)
      decks[i].battles = deckCounts[r.deck_hash] ?? null;
  }
  for (const r of rows) {
    const out = {};
    const own = indexOf(r.deck_hash);
    if (own !== null) out.deck = own;
    const theirs = indexOf(r.opponent_deck_hash);
    if (theirs !== null) out.opponent_deck = theirs;
    if (r.teammates.length) out.teammates = r.teammates;
    if (r.surviving_hp > 0 && r.surviving_hp <= 100)
      out.surviving_tower_hp = r.surviving_hp;
    if (r.chaos_modifiers?.length)
      out.modifiers = r.chaos_modifiers.map(chaosChoice);
    if (r.rounds.length)
      out.games = r.rounds.map((g) => ({
        round: g.round,
        crowns: g.crowns ?? null,
        against: g.against ?? null,
        outcome:
          typeof g.crowns === "number" &&
          typeof g.against === "number" &&
          g.crowns !== g.against
            ? g.crowns > g.against
              ? "win"
              : "loss"
            : null,
      }));
    byBattle.set(r.battle_id, out);
  }
  return { byBattle, decks };
}

/** Exact ordered constituent game references, in bounded pages. This reads
 * canonical rows, never a payload copy, and never a notification pointer. */
export async function readTimelineEvidence(
  db,
  item,
  { offset = 0, limit = 25, expectedVersion, detail = false } = {},
) {
  if (
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset > 10000 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 25
  )
    return { error: "invalid_page" };
  if (offset > 0 && !expectedVersion) return { error: "version_required" };
  const source = item?.[EVIDENCE];
  if (!source || !item.evidence) return { error: "evidence_unavailable" };
  if (expectedVersion && expectedVersion !== item.evidence.version)
    return { error: "evidence_changed" };
  let records;
  let deckCounts = {};
  // The website reads a sitting newest first, as every feed is; an agent's
  // read keeps the order it was given (played order).
  const dir = detail ? "desc" : "asc";
  if (source.kind === "session") {
    // Fingerprint and page share one statement snapshot. A capture admitted
    // after the item was built must cause a refresh, never shift offsets
    // under the old evidence version.
    const {
      rows: [current],
    } = await db.query(
      `with records as materialized (
         select distinct b.battle_id, b.battle_time, b.type, b.event_tag, bp.side, bp.outcome, bp.crowns, bp.trophy_change, bp.deck_hash
           from battle_participant bp join battle b on b.battle_id = bp.battle_id
          where bp.player_tag = $1 and bp.battle_time >= $2::timestamptz
            and bp.battle_time <= $3::timestamptz and ${OWN_BATTLE_SQL}
       )
       select md5(string_agg(battle_id, ',' order by battle_time, battle_id)) as fingerprint,
              count(*)::int as count,
              -- The whole sitting's battles per deck, for the website's
              -- deck counts past one page (2026-11-17). Same snapshot.
              (select coalesce(jsonb_object_agg(d.deck_hash, d.n), '{}'::jsonb)
                 from (select deck_hash, count(*)::int as n from records
                        where deck_hash is not null group by deck_hash) d)
                as deck_counts,
              (select coalesce(jsonb_agg(p order by p.battle_time ${dir}, p.battle_id ${dir}), '[]'::jsonb)
                 from (select * from records
                       order by battle_time ${dir}, battle_id ${dir} limit $4 offset $5) p) as page
         from records`,
      [source.playerTag, source.from, source.through, limit, offset],
    );
    if (
      evidenceVersion(
        source.playerTag,
        source.from,
        source.through,
        current.fingerprint,
      ) !== item.evidence.version ||
      current.count !== item.evidence.count
    )
      return { error: "evidence_changed" };
    records = current.page;
    deckCounts = current.deck_counts ?? {};
  } else {
    const { rows } = await db.query(
      `with origin as (select $1::bigint as id),
            proof as (select p.* from origin o left join lateral (${playerEventProofSql("o.id")}) p on true)
       select p.evidence_version, p.battle_id as proof_battle_id,
              b.battle_id, b.battle_time, b.type, b.event_tag, bp.side, bp.outcome, bp.crowns, bp.trophy_change
         from proof p left join battle b on b.battle_id = p.battle_id
         left join battle_participant bp on bp.battle_id = b.battle_id and bp.player_tag = $2`,
      [source.origin, source.playerTag],
    );
    const current = rows[0];
    if (
      evidenceVersion(
        source.origin,
        current?.evidence_version ?? 1,
        current?.proof_battle_id ?? null,
      ) !== item.evidence.version
    )
      return { error: "evidence_changed" };
    records = offset === 0 && current?.battle_id ? rows : [];
  }
  const links = await battleLinks(
    db,
    records.map((r) => r.battle_id),
  );
  const opposing = await evidenceOpponents(db, records);
  const more =
    detail && source.kind === "session"
      ? await sessionGameDetail(db, source.playerTag, records, deckCounts)
      : null;
  const battles = records.map((r) => ({
    battle_id: r.battle_id,
    at: iso(r.battle_time),
    type: r.type,
    mode_group: modeGroupOf(r.type, r.event_tag),
    outcome: r.outcome,
    crowns: r.crowns,
    trophy_change: r.trophy_change,
    opponents: opposing.get(r.battle_id) ?? [],
    ...links.get(r.battle_id),
    relation: source.kind === "session" ? "constituent" : "proved_crossing",
    ...(more?.byBattle.get(r.battle_id) ?? {}),
  }));
  return {
    item_id: item.id,
    ...item.evidence,
    ...(more ? { order: "newest_first", decks: more.decks } : {}),
    ...(source.kind === "crossing" &&
    source.battleId &&
    offset === 0 &&
    !battles.length
      ? { status: "unavailable", completeness: "unknown" }
      : {}),
    offset,
    limit,
    battles,
    next_offset:
      offset + battles.length < item.evidence.count && battles.length > 0
        ? offset + battles.length
        : null,
  };
}
