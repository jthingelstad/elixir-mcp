import { eventContentSql, modeGroupSql } from "@elixir-mcp/contracts";
import { resolveInstant } from "../../time.mjs";
import {
  MODE_SCHEMA,
  SEASON_ARG_SCHEMA,
  TAG_SCHEMA,
  ToolFailure,
  WINDOW_ARGS,
  WINDOW_FROM_DESC,
  WINDOW_TO_DESC,
  appliedBlock,
  buildMeta,
  duelSql,
  notes,
  requireOrderedWindow,
  resolveSeasonWindow,
  subject,
} from "../shared.mjs";
import {
  TROPHY_MODE_TYPES,
  markPartialWeeks,
  partialWeeksNote,
  trophyBattlesNote,
  trophyFloor,
  trophyFloorNote,
  trophyStandingSql,
  unratedRankedNote,
  unratedRankedSql,
} from "../../controls.mjs";
import { DENOMINATOR_DOCS, modeClause, ownBattlesClause } from "./common.mjs";
import {
  decidedLossesSql,
  decidedWinsSql,
  winRate,
} from "@elixir-mcp/record/win-rate-sql";

export const battles_performance = {
  description:
    'Computed record over a window: W/L/D, win rate, crowns for/against, net trophies, three-crown rate, streaks, and trophy_floor when the player stood on an arena floor (losses there cost nothing, so net_trophies is asymmetric). compare_from/compare_to or before_after runs a second window server-side for "since X vs before" questions (before_after wins over compare_*); group_by week is the trend view (buckets the window clips are marked partial), group_by game_mode the "what have I been playing" view.',
  inputSchema: {
    type: "object",
    properties: {
      player_tag: TAG_SCHEMA,
      ...WINDOW_ARGS,
      season: SEASON_ARG_SCHEMA,
      last_n_battles: {
        type: "integer",
        minimum: 1,
        maximum: 500,
        description: "Sample the most recent N battles instead of a window.",
      },
      mode: MODE_SCHEMA,
      deck_hash: {
        type: "string",
        description: "Only battles on this exact deck (see battles_decks).",
      },
      compare_from: { type: "string", description: WINDOW_FROM_DESC },
      compare_to: { type: "string", description: WINDOW_TO_DESC },
      group_by: {
        type: "string",
        enum: ["week", "game_mode"],
        description:
          "week: weekly series (ISO weeks). game_mode: per named game mode (the row's game_mode, not the mode group), one row per event within it (event_tag, event_title). Overrides before_after and compare_*.",
      },
      before_after: {
        type: "string",
        description:
          "Date splitting two windows: [from..date) vs [date..to], e.g. before vs after a deck change.",
      },
    },
    additionalProperties: false,
  },
  async handler(ctx, args) {
    const tag = (await subject(ctx.db, ctx.account, args.player_tag, "summary"))
      .tag;
    const win = await resolveSeasonWindow(ctx, args, {
      seasonDefault: false,
    });
    const tz = win.timezone;

    const windowRecord = async ({ from, to, lastN }) => {
      const where = ["bp.player_tag = $1", `bp.outcome is not null`];
      const params = [tag];
      const add = (clause, value) => {
        if (!clause.includes("?")) return where.push(clause);
        params.push(value);
        where.push(clause.replace("?", `$${params.length}`));
      };
      if (from) add("bp.battle_time >= ?", from);
      if (to) add("bp.battle_time < ?", to);
      ownBattlesClause(add);
      modeClause(args, add);
      if (args.deck_hash) add("bp.deck_hash = ?", args.deck_hash);
      requireOrderedWindow(from, to);
      const {
        rows: [row],
      } = await ctx.db.query(
        `with sample as materialized (
             select bp.outcome, bp.crowns, bp.trophy_change, bp.battle_time, bp.battle_id,
                    b.type_class, b.type, b.event_tag, b.league_number, b.game_mode_name,
                    -- A duel by type or by its round rows (13.1.0): an
                    -- event's multi-deck duel sums its crowns too.
                    ${duelSql("b.type", "bp.battle_id")} as duel,
                    (select max(o.crowns) from battle_participant o
                     where o.battle_id = bp.battle_id and o.side <> bp.side) as opp_crowns
             from battle_participant bp
             -- Each row's battle by key: a plain join let the planner
             -- hash every battle in the record for a long window (Stats'
             -- season list reads from the first recorded battle).
             cross join lateral (
               select b.type_class, b.type, b.event_tag, b.league_number, b.game_mode_name from battle b
                where b.battle_id = bp.battle_id limit 1) b
             where ${where.join(" and ")}
             order by bp.battle_time desc, bp.battle_id desc
             ${lastN ? `limit ${lastN}` : ""}
           ), decided as (
             select outcome, row_number() over w as rn, first_value(outcome) over w as latest
             from sample where outcome in ('win','loss')
             window w as (order by battle_time desc, battle_id desc)
           ), streak as (
             select coalesce(min(rn) filter (where outcome <> latest) - 1, count(*))
                    * case when min(latest) = 'loss' then -1 else 1 end as n
             from decided
           ), runs as (
             -- Gaps and islands over the decided battles: a run of wins
             -- shares rn minus its rank among the wins (15.2.0).
             select count(*) as n
               from (select rn - row_number() over (order by rn) as island
                       from decided where outcome = 'win') w
              group by island
           )
           select count(*)::int as battles,
                  count(*) filter (where outcome = 'win')::int as wins,
                  count(*) filter (where outcome = 'loss')::int as losses,
                  count(*) filter (where outcome = 'draw')::int as draws,
                  count(*) filter (where type_class = 'boat')::int as boat_battles,
                  ${decidedWinsSql()}::int as decided_wins,
                  ${decidedLossesSql()}::int as decided_losses,
                  count(*) filter (where duel)::int as duel_battles,
                  coalesce(sum(crowns),0)::int as crowns_for,
                  coalesce(sum(opp_crowns),0)::int as crowns_against,
                  -- Only a change to a real standing is a net (#1242):
                  -- Trophy Road, the seasonal Trophy Road past 14,000
                  -- and Ultimate Champion's rating, as a sitting counts.
                  coalesce(sum(trophy_change) filter (where ${trophyStandingSql("type", "event_tag", "game_mode_name", "league_number")}),0)::int
                    as net_trophies,
                  -- Left out of it (feedback #391): Ranked's +30 a win
                  -- below Ultimate Champion, told here instead.
                  coalesce(sum(trophy_change) filter (where ${unratedRankedSql("type", "event_tag", "league_number")}),0)::int
                    as unrated_ranked_trophies,
                  count(*) filter (where outcome in ('win','loss') and type_class = 'pvp'
                                   and not duel)::int as head_to_head,
                  count(*) filter (where crowns = 3 and type_class = 'pvp'
                                   and not duel)::int as three_crowns,
                  -- Close games (15.2.0): a single-game head-to-head win or
                  -- loss by one crown. Duels sum crowns across rounds.
                  count(*) filter (where outcome = 'win' and type_class = 'pvp'
                                   and not duel and crowns - opp_crowns = 1)::int as close_wins,
                  count(*) filter (where outcome = 'loss' and type_class = 'pvp'
                                   and not duel and opp_crowns - crowns = 1)::int as close_losses,
                  count(*) filter (where opp_crowns = 3 and type_class = 'pvp'
                                   and not duel)::int as three_crowned_against,
                  coalesce((select max(n) from runs), 0)::int as longest_win_streak,
                  -- The battles both streaks read (15.4.0): every won and
                  -- lost battle, boat battles included.
                  (select count(*) from decided)::int as streak_battles,
                  (select n::int from streak) as current_streak,
                  -- The control beside a pooled rate (DECISIONS: mode
                  -- discipline): the same sample split by mode group.
                  (select json_object_agg(g, json_build_object(
                            'battles', n, 'wins', w, 'losses', l))
                     from (select ${modeGroupSql("type", "event_tag")} as g,
                                  count(*)::int as n,
                                  count(*) filter (where outcome = 'win')::int as w,
                                  count(*) filter (where outcome = 'loss')::int as l
                             from sample group by 1) m) as modes
           from sample`,
        params,
      );
      const {
        three_crowns,
        three_crowned_against,
        head_to_head,
        decided_wins,
        decided_losses,
        modes,
        ...counts
      } = row;
      // Decided = head-to-head wins + losses. Boat attacks (a static
      // defense, no live opponent) and draws stay in `battles` and in
      // W/L/D but never in the win_rate denominator (feedback #23).
      const decided = decided_wins + decided_losses;
      return {
        ...counts,
        decided_battles: decided,
        decided_wins,
        decided_losses,
        win_rate: winRate(decided_wins, decided),
        head_to_head_battles: head_to_head,
        // Three crowns means the king tower fell, which only reads as a
        // sweep on a single game; duel rows sum crowns across rounds
        // and boat attacks have no king tower (playtest 2026-09-09).
        three_crown_rate:
          head_to_head > 0
            ? Number((three_crowns / head_to_head).toFixed(3))
            : null,
        // The same sweep the other way: the reader's king tower fell.
        three_crowned_against_rate:
          head_to_head > 0
            ? Number((three_crowned_against / head_to_head).toFixed(3))
            : null,
        // With no mode the rate pools modes; the split rides beside it.
        ...(args.mode ? {} : { modes: modes ?? {} }),
      };
    };

    if (
      args.last_n_battles !== undefined &&
      (!Number.isInteger(args.last_n_battles) ||
        args.last_n_battles < 1 ||
        args.last_n_battles > 500)
    ) {
      throw new ToolFailure(
        "bad_request",
        `last_n_battles must be an integer from 1 to 500 (got ${args.last_n_battles}).`,
      );
    }
    const { from, to } = win;
    let result;
    const caveats = [];
    if (args.group_by === "game_mode") {
      const where = ["bp.player_tag = $1", "bp.outcome is not null"];
      const params = [tag];
      const add = (clause, value) => {
        if (!clause.includes("?")) return where.push(clause);
        params.push(value);
        where.push(clause.replace("?", `$${params.length}`));
      };
      if (from) add("bp.battle_time >= ?", from);
      if (to) add("bp.battle_time < ?", to);
      ownBattlesClause(add);
      modeClause(args, add);
      if (args.deck_hash) add("bp.deck_hash = ?", args.deck_hash);
      // One row per (game_mode, type, event_tag) (#109): Supercell reuses
      // a (game_mode, type) slot across events (trail + TeamVsTeam has
      // carried ten tags), and a row keyed on the slot alone pooled them,
      // which DECISIONS forbids ("never pool across" events). A clanmate
      // battle is casual even when tagged, so its tag does not split it:
      // only event content keys on the tag. The title is the /events
      // read's, null when that read never sighted the event.
      const eventKey = `case when ${eventContentSql("b.type", "b.event_tag")} then b.event_tag end`;
      const { rows } = await ctx.db.query(
        `select m.*, e.title as event_title
           from (select b.game_mode_name as game_mode, b.type,
                        ${eventKey} as event_tag,
                        count(*)::int as battles,
                        count(*) filter (where bp.outcome = 'win')::int as wins,
                        count(*) filter (where bp.outcome = 'loss')::int as losses,
                        count(*) filter (where bp.outcome = 'draw')::int as draws,
                        ${decidedWinsSql("bp.outcome", "bp.type_class")}::int as decided_wins,
                        ${decidedLossesSql("bp.outcome", "bp.type_class")}::int as decided_losses,
                        max(b.battle_time) as last_played
                   from battle_participant bp join battle b on b.battle_id = bp.battle_id
                  where ${where.join(" and ")}
                  group by b.game_mode_name, b.type, ${eventKey}) m
           left join game_event e on e.event_tag = m.event_tag
          order by m.battles desc, m.last_played desc`,
        params,
      );
      result = {
        by_mode: rows.map((r) => ({
          game_mode: r.game_mode,
          type: r.type,
          event_tag: r.event_tag,
          event_title: r.event_title,
          battles: r.battles,
          wins: r.wins,
          losses: r.losses,
          draws: r.draws,
          decided_battles: r.decided_wins + r.decided_losses,
          win_rate: winRate(r.decided_wins, r.decided_wins + r.decided_losses),
          last_played: r.last_played?.toISOString() ?? null,
        })),
      };
      caveats.push(
        "Rows are keyed by (game_mode, type, event_tag): the same mode name recurs under different API types, and Supercell reuses one (game_mode, type) slot for several events, so each event is its own row, named by event_tag and event_title (null when the events read never sighted it). event_tag is null on a row that is not event content, clanmate battles included (casual even when the game tagged them). 'unknown' is the API's own type for some friendly and event battles.",
        "Per-row win_rate is the row's decided wins over its decided_battles, as the window's is: a boat battle has no live opponent and a draw no winner, so neither is decided, and a boat battle row carries its wins and losses with win_rate null. Filter battles_query by game_mode to drill in.",
      );
      if (args.before_after || args.compare_from || args.compare_to)
        caveats.push(
          "group_by takes precedence; before_after and compare_* were ignored.",
        );
    } else if (args.group_by === "week") {
      const where = ["bp.player_tag = $1", "bp.outcome is not null"];
      const params = [tag];
      const add = (clause, value) => {
        if (!clause.includes("?")) return where.push(clause);
        params.push(value);
        where.push(clause.replace("?", `$${params.length}`));
      };
      if (from) add("bp.battle_time >= ?", from);
      if (to) add("bp.battle_time < ?", to);
      ownBattlesClause(add);
      modeClause(args, add);
      if (args.deck_hash) add("bp.deck_hash = ?", args.deck_hash);
      // trophy_battles counts the rows that REPORTED a delta and a loss
      // on an arena floor reports none (feedback #61), so the trophy-mode
      // count rides beside it as the denominator for "games played". It
      // also counts any battle that reported one: past 14,000 the
      // seasonal Trophy Road is event content (trail, game mode Ladder)
      // and moves trophies, which broke the subset (Gym #199).
      params.push(TROPHY_MODE_TYPES);
      const trophyModes = `$${params.length}`;
      const { rows } = await ctx.db.query(
        `select to_char(date_trunc('week', bp.battle_time), 'IYYY-"W"IW') as iso_week,
                  date_trunc('week', bp.battle_time)::date::text as week_of,
                  count(*)::int as battles,
                  count(*) filter (where bp.outcome = 'win')::int as wins,
                  count(*) filter (where bp.outcome = 'loss')::int as losses,
                  count(*) filter (where bp.outcome = 'draw')::int as draws,
                  ${decidedWinsSql("bp.outcome", "bp.type_class")}::int as decided_wins,
                  ${decidedLossesSql("bp.outcome", "bp.type_class")}::int as decided_losses,
                  count(*) filter (where b.type = any(${trophyModes}) or bp.trophy_change is not null)::int as trophy_mode_battles,
                  count(*) filter (where bp.trophy_change is not null)::int as trophy_battles,
                  coalesce(sum(bp.trophy_change) filter (where ${trophyStandingSql("b.type", "b.event_tag", "b.game_mode_name", "b.league_number")}), 0)::int
                    as net_trophies,
                  coalesce(sum(bp.trophy_change) filter (where ${unratedRankedSql("b.type", "b.event_tag", "b.league_number")}), 0)::int
                    as unrated_ranked_trophies
           from battle_participant bp join battle b on b.battle_id = bp.battle_id
           where ${where.join(" and ")}
           group by date_trunc('week', bp.battle_time)
           order by date_trunc('week', bp.battle_time)`,
        params,
      );
      // A bucket the window clips is marked (feedback #60): the first
      // row of a days:30 series is usually two thirds of a week shaped
      // exactly like the whole ones, and it anchors the trend.
      const weekly = markPartialWeeks(
        rows.map((r) => ({
          iso_week: r.iso_week,
          week_of: r.week_of,
          battles: r.battles,
          wins: r.wins,
          losses: r.losses,
          draws: r.draws,
          decided_battles: r.decided_wins + r.decided_losses,
          trophy_mode_battles: r.trophy_mode_battles,
          trophy_battles: r.trophy_battles,
          net_trophies: r.net_trophies,
          unrated_ranked_trophies: r.unrated_ranked_trophies,
          win_rate: winRate(r.decided_wins, r.decided_wins + r.decided_losses),
        })),
        { from, to },
      );
      result = { weekly: weekly.rows };
      caveats.push(
        partialWeeksNote(weekly.partial),
        trophyBattlesNote(weekly.rows),
        "week_of is the ISO week's Monday (UTC); win_rate is the week's decided wins over its decided_battles, as the window's is: boat battles and draws are in battles, wins and losses and never in the rate.",
        "net_trophies sums the trophy_battles that moved a real standing: Trophy Road, the seasonal Trophy Road past 14,000 (which the API files as event content, type trail, game mode Ladder) and Ultimate Champion's rating in Ranked. A Ranked win below Ultimate Champion reports +30 and is in trophy_battles and unrated_ranked_trophies, never in net_trophies. War battles carry no change, so a rising win_rate with flat trophies usually means war-heavy weeks; trophy_mode_battles counts the trophy-mode battles played, trophy_battles those that reported a delta.",
      );
      if (args.before_after || args.compare_from || args.compare_to)
        caveats.push(
          "group_by takes precedence; before_after and compare_* were ignored.",
        );
    } else if (args.before_after) {
      const split = resolveInstant(tz, args.before_after);
      if (!split)
        throw new ToolFailure(
          "bad_request",
          `Unparseable before_after: ${args.before_after}`,
        );
      result = {
        before: await windowRecord({ from, to: split }),
        after: await windowRecord({ from: split, to }),
        split_at: split.toISOString(),
      };
      if (args.compare_from || args.compare_to)
        caveats.push(
          "before_after takes precedence; compare_from/compare_to were ignored.",
        );
    } else if (args.compare_from || args.compare_to) {
      const cf = resolveInstant(tz, args.compare_from);
      const ct = resolveInstant(tz, args.compare_to, { endOfDay: true });
      result = {
        window: await windowRecord({ from, to, lastN: args.last_n_battles }),
        compare_window: await windowRecord({ from: cf, to: ct }),
      };
    } else {
      result = {
        window: await windowRecord({ from, to, lastN: args.last_n_battles }),
      };
    }
    const grouped = Boolean(args.group_by);
    const pooled = grouped
      ? []
      : [result.window, result.compare_window, result.before, result.after]
          .filter(Boolean)
          .filter((w) => Object.keys(w.modes ?? {}).length > 1);
    // The floor under net_trophies (feedback #59): a player standing on
    // an arena's trophy floor loses nothing on a loss, so the sum counts
    // wins in full and losses at zero. Read once over the window (a
    // last_n_battles sample and the compare windows share the state).
    const floor =
      args.mode && args.mode !== "ladder"
        ? null
        : await trophyFloor(ctx.db, tag, { from, to });
    return {
      player_tag: tag,
      applied: appliedBlock({
        window: win.echo,
        mode: args.mode,
        deck_hash: args.deck_hash,
        last_n_battles:
          args.last_n_battles && !args.before_after && !grouped
            ? args.last_n_battles
            : undefined,
        group_by: args.group_by,
        before_after: !grouped ? args.before_after : undefined,
        compare_window:
          !grouped &&
          !args.before_after &&
          (args.compare_from || args.compare_to)
            ? {
                from:
                  resolveInstant(tz, args.compare_from)?.toISOString() ?? null,
                to:
                  resolveInstant(tz, args.compare_to, {
                    endOfDay: true,
                  })?.toISOString() ?? null,
              }
            : undefined,
      }),
      ...result,
      ...(floor ? { trophy_floor: floor } : {}),
      notes: notes(
        trophyFloorNote(floor),
        unratedRankedNote([
          result.window,
          result.compare_window,
          result.before,
          result.after,
          ...(result.weekly ?? []),
        ]),
        pooled.length > 0
          ? `win_rate pools ${[...new Set(pooled.flatMap((w) => Object.keys(w.modes)))].join(", ")}: game modes are different games with different matchmaking, so modes carries each one's record; pass mode to read one.`
          : null,
        win.seasonNotes,
        caveats,
        grouped
          ? null
          : [
              "win_rate = decided_wins / decided_battles, where decided_battles = decided_wins + decided_losses: boat battles and draws are outside both sides, while wins/losses still count boat wins.",
              "duel_battles collapse up to three games and count crowns once per round, so crowns_for/against mix units when duels are present.",
              "three_crown_rate = three-crown wins / head_to_head_battles, duels and boat battles excluded from both sides.",
            ],
      ),
      docs: DENOMINATOR_DOCS,
      meta: await buildMeta(ctx.db, ctx.account, tag, ["player_battlelog"], {
        timezone: tz,
        windowTo: win.to,
      }),
    };
  },
};
