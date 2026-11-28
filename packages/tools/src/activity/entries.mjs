/**
 * The timeline and its entries — synthesized at read time.
 *
 * Two layers (review 2026-09-13, Parts II–IV, ratified by Jamie):
 *
 *   - THE TIMELINE is the stream of things that happened, in order, each
 *     with an instant and a subject: the per-subject ledger (player_event,
 *     clan_event, account_event) plus a few items derived here that have a
 *     moment but no observer (a battle session, a quiet rung crossed, a
 *     return after silence).
 *   - THE ENTRIES are the summary of the unread span, one per subject: a
 *     sentence a person can read, always-present sections, named notables.
 *
 * Built from the record and the ledger when asked, per reader, so nothing
 * is fanned out, folded or pruned. The four tests every field passes: not
 * computable by the reader; assumes nothing about the reader's purpose;
 * synthesis over ticks; named. No field is an instruction, and none says
 * what time it is.
 *
 * Window semantics (§13.2): the window is what the record LEARNED between
 * `from` and `to`, keyed on commit time (`battle.created_at`) or the
 * ledger's `window_end` (basis observed), or what happened in it (basis
 * occurred). Every battle is told at its played time however late the
 * record learned it (Jamie, 2026-11-23); a late capture (learned a day or
 * more after play) is counted in late_captures, never judged a return
 * from, and a sitting of nothing else is never sent as news
 * (learnedLate). State facts are a diff of the latest snapshot at each
 * end.
 */

import {
  playerEventOriginSql,
  playerEventProofSql,
} from "@elixir-mcp/record/event-origin";
import { battleLinks } from "@elixir-mcp/record/battle-links";
import { postReaderAllowsSql } from "@elixir-mcp/posts";
import { battlePostRows, battleOfRow } from "@elixir-mcp/posts/battle";
import { daysSincePollSql } from "@elixir-mcp/record/read-facts";
import { weekFormFacts } from "@elixir-mcp/record/week-form-store";
import { createHash } from "node:crypto";
import { stampById } from "@elixir-mcp/stamps/catalog";
import {
  badgeLabel,
  chaosChoice,
  isMasteryBadge,
  TWELVE_WIN_BADGES,
  UNTOLD_BADGES,
} from "@elixir-mcp/record/badge-names";
import {
  rankedLeagueName,
  ULTIMATE_CHAMPION,
} from "@elixir-mcp/record/ranked-leagues";
import {
  ATTESTED_FACT_KINDS,
  ATTESTED_FACT_TYPES,
  ATTESTED_SOURCE_NAMES,
  modeGroupOf,
  postUrl,
} from "@elixir-mcp/contracts";
import { periodAt } from "../war-period.mjs";
import { finishInstant } from "../time.mjs";
import {
  hydratePlayerEvents,
  hydrateClanEvents,
  PLAYER_EVENT_COLUMNS,
  CLAN_EVENT_COLUMNS,
} from "../event-payloads.mjs";
import { collectionLevelStep } from "@elixir-mcp/ingest/snapshots";
import { deckCardsWithCost, deckIdentities } from "../tools/shared.mjs";
import { itemSchema } from "./schemas.mjs";
import { trophiesAreStanding } from "../controls.mjs";
import { durationOf } from "../tools/battles/common.mjs";
import {
  summarizePlayer,
  summarizeClan,
  itemText,
  formLabel,
} from "./summary.mjs";

const DAY_MS = 86_400_000;
const MIN_MS = 60_000;
/** Disclosed rungs and rules (§13.8): data, not code. */
const QUIET_RUNGS_DAYS = [5, 10, 20];
const BEST_TROPHIES_BAND = 500;
const CAREER_WINS_STEP = 1000;
const RETURN_AFTER_DAYS = 7;
/** A session breaks on a gap of thirty minutes or more (Jamie, 2026-09-13). */
export const SESSION_GAP_MS = 30 * MIN_MS;
/**
 * A session is a STANDOUT when it crosses a disclosed rung — wins in a
 * row, ladder trophies net, battles in one sitting — and the crossing
 * battle was learned in this window, so a member's session is surfaced
 * on a clan's timeline once per rung and never re-reported (consumer
 * request: a bot
 * spent ten calls a day rebuilding these three numbers from
 * battles_performance). Absolute trophy bands on purpose: a win is worth
 * about the same at every ladder floor, so the rungs are arena-invariant.
 */
const SESSION_RUNGS = {
  won_in_a_row: [5, 10, 20],
  trophy_net: [150, 300, 500],
  battles: [20, 40],
};
const LIST_CAP = 20;
const STANDOUT_CAP = 5;
// Items per response, sized to the 48,000-character result cap: 200
// compact items ran 54,766 once every session_standout became an item
// (6.34.0); the rest page through next_cursor.
const TIMELINE_CAP = 150;
const MEMBER_MOMENTS_CAP = 100;

/** A league by its name in the game (`@elixir-mcp/record/ranked-leagues`). */
const leagueName = (n) =>
  n === null || n === undefined ? null : (rankedLeagueName(n) ?? `League ${n}`);

/** Player-ledger kinds that are timeline items; the rest are counted. */
const PLAYER_MOMENT_KINDS = [
  "badge_earned",
  "legendary_badge_earned",
  "arena_changed",
  "ranked_promotion",
  // A Ranked season's final league, at the season's end (0289).
  "ranked_season_finished",
  "best_trophies_band",
  "collection_level_step",
  "career_wins_step",
  "card_unlocked",
  // An Evolution or Hero form newly unlocked (#110, 0192).
  "card_form_unlocked",
  // Profile moments (0286, the owner 2026-11-17): a card at its top
  // level, the King Tower's level, the best challenge run, a 12-win run.
  "card_maxed",
  "king_tower_leveled",
  "challenge_best_run",
  "twelve_win_run",
  // The battle moments (0289, the owner 2026-11-17): a deck taken up in
  // one mode (ingest/deck-switch.mjs).
  "deck_switched",
  // The first win with a new card, form or tower troop (0289).
  "card_first_win",
];
const CLAN_LEDGER_KINDS = [
  "member_joined",
  "member_left",
  "role_changed",
  "bracket_observed",
  "race_finished",
  "week_resolved",
];

/** A member's moments on a clan's timeline: all but the season finish,
 *  which every member who played says within hours of one another on
 *  the season's roll, one instant for the whole clan. It is a moment for
 *  the player's own followers, never a clan's feed (0289). */
const CLAN_MEMBER_MOMENT_KINDS = PLAYER_MOMENT_KINDS.filter(
  (k) => k !== "ranked_season_finished",
);

/** Every item kind the timeline can carry, for the tool's `kinds` filter. */
export const ITEM_KINDS = [
  "battle_session",
  "session_standout",
  // A battle its player highlighted with their words (#762).
  "battle_highlight",
  ...PLAYER_MOMENT_KINDS,
  "clan_joined",
  "clan_left",
  "member_joined",
  "member_left",
  "member_role_changed",
  "bracket_observed",
  "race_finished",
  "week_resolved",
  // A player's own war week, at its close (13.10.0).
  "war_week_played",
  // A closed game week's win rate well above the four before it, in one
  // mode (15.3.0): the player's own timeline only.
  "week_form",
  "quiet_crossed",
  "returned",
  // What a person did in a clan, or a family app's game produced for a
  // player, said by the app (attested facts, 9.2.0): section `attested`.
  ...ATTESTED_FACT_KINDS,
];

/**
 * badge_earned rows are lossless in the ledger (every level-up); the
 * timeline tells one as an ITEM only at a rung, and the entry counts the
 * rest. Since 0286 the record writes the rung a level-up crossed in
 * `step` (badgeRung, @elixir-mcp/record/badge-names: a Mastery badge's
 * multiple of five or top level, crossed rather than landed on; any other
 * tiered badge's every level, its first included), and a row with a step
 * is told (the owner, 2026-11-17). A row with none keeps the rule it was
 * written under, the final level or a multiple of five, so a deploy
 * surfaces no row the old rule hid (rows before 3.9.0 carry no
 * max_level; for them only the multiple of five applies). A badge the
 * timeline never tells (UNTOLD_BADGES: one repeating another moment, or
 * a ranking) and the 12-win badges (twelve_win_run tells their runs) are
 * never items.
 */
function badgeItemWorthy(row) {
  const payload = row?.payload;
  const name = payload?.name;
  if (UNTOLD_BADGES.has(name) || name in TWELVE_WIN_BADGES) return false;
  if (typeof row?.step === "number") return true;
  const level = payload?.level;
  if (typeof level !== "number") return true; // a one-off badge is always a moment
  if (typeof payload.max_level === "number" && level >= payload.max_level)
    return true;
  return level % 5 === 0;
}

const iso = (v) => (v ? new Date(v).toISOString() : null);

/* ------------------------------------------------------------------ */
/* Stories: an item's id and revision (#111)                           */
/* ------------------------------------------------------------------ */

/**
 * Every item carries `id`, the story it tells, and `revision`, how far
 * that story has grown, so an agent tells a story once, recognises it in
 * the next read and says "and now..." when it grows (Jamie, 2026-09-28:
 * "how you tell stories as an agent using the MCP is weak now").
 *
 * The id is opaque: a hash of a namespace and the parts that name the
 * happening, never a raw ledger sequence number (it would leak volume and
 * ordering, and the ledgers' sequences collide). It names the HAPPENING,
 * not the reader, so a member's moment on a clan's timeline and on the
 * player's own carries one id. The builders attach the parts under this
 * symbol, which JSON never serializes; buildTimeline turns them into the
 * two fields after its dedupe.
 */
const STORY = Symbol("story");
/** "tl_" and 20 hex characters: 80 bits, about 25 characters on the wire. */
export function storyId(namespace, ...parts) {
  return `tl_${createHash("sha256")
    .update([namespace, ...parts].map(String).join("|"))
    .digest("hex")
    .slice(0, 20)}`;
}
/** The namespaces whose part is a ledger row's id. */
const LIFECYCLE_RECEIPT = Symbol("lifecycle delivery receipt");
const LEDGERS = new Set([
  "player_event",
  "clan_event",
  "account_event",
  "attested_fact",
]);
/** A moment that never grows: one story, revision 1. */
const moment = (namespace, ...parts) => ({ key: [namespace, ...parts] });

/**
 * The ledger row a moment's id comes from: the lowest event_id of the
 * rows that say the same thing, so the read-time dedupe's collapsed
 * duplicate (feedback #48, Gym #121: a moment re-emitted by a later poll
 * the same day) keeps one id whichever of its rows a window holds.
 * "The same thing" is every typed column the moment is rendered from
 * (event-payloads.mjs), within the day before the row; a roster move
 * also at the same instant, as the dedupe keys it.
 */
const SAME_CLAN_EVENT = [
  "player_tag",
  "role_before",
  "role_after",
  "joined_observed_at",
  "roster_size_before",
  "roster_size_after",
  "war_season_id",
  "section_index",
  "fame",
  "rank",
  "trophy_change",
  "finish_time",
];
const sameRow = (cols) =>
  `(${cols.map((c) => `e.${c}`).join(", ")}) is not distinct from (${cols.map((c) => `w.${c}`).join(", ")})`;
async function firstEventIds(db, ledger, rows) {
  if (rows.length === 0) return new Map();
  const text =
    ledger === "player_event"
      ? `select w.event_id::text as event_id,
                (${playerEventOriginSql("w")})::text as first_id
           from player_event w where w.event_id = any($1::bigint[])`
      : `select w.event_id::text as event_id,
                coalesce((select 'lifecycle:' || l.occasion_id from clan_lifecycle l where l.event_id=w.event_id), (select min(e.event_id) from clan_event e
                  where e.clan_tag = w.clan_tag and e.event_type = w.event_type
                    and e.window_end between w.window_end - interval '1 day' and w.window_end
                    and e.event_id <= w.event_id
                    and ${sameRow(SAME_CLAN_EVENT)}
                    and (w.event_type not in ('member_joined', 'member_left', 'role_changed')
                         or coalesce(e.occurred_at, e.window_end) = coalesce(w.occurred_at, w.window_end)))::text) as first_id
           from clan_event w where w.event_id = any($1::bigint[])`;
  const { rows: found } = await db.query(text, [
    rows.map((r) => String(r.event_id)),
  ]);
  return new Map(found.map((r) => [r.event_id, r.first_id ?? r.event_id]));
}
/**
 * A crossing moment grows once: when its proof arrives late (the battle
 * log catching up with a roster-written move, pinArenaMoment), the record
 * learns it again and a poller is served it again, with the battle. Its
 * revision is the proof's attachment revision, so the second serving is
 * the same story grown and never a second story told (2026-10-09: one
 * arena move served twice at revision 1 was posted twice).
 */
const ledgerStory = (ledger, firstIds, row) => ({
  ...moment(ledger, firstIds.get(String(row.event_id)) ?? String(row.event_id)),
  ...(ledger === "player_event" && CROSSINGS.has(row.event_type)
    ? { revision: Math.max(1, Number(row.evidence_version) || 1) }
    : {}),
});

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
const SITTING_WALK_STEPS = 200;
/** The player's own battles as the timeline counts them: every battle
 *  but a boat defense (0171), however late the record learned it. */
const OWN_BATTLE_SQL = `not (b.boat_battle_side is not null
                  and (b.boat_battle_side = 'defender') = (bp.side = 0))`;
async function sittingAnchors(db, sittings) {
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
async function sittingDetails(db, sittings) {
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
const sittingStory = (playerTag, anchored, fallbackStart) => ({
  key: ["sitting", playerTag, anchored?.anchor ?? fallbackStart],
  revision: Math.max(1, anchored?.battles ?? 1),
});
/** Server-only provenance. Evidence requests resolve an authorized item first;
 * a caller cannot supply a player, bounds or a battle as authority. */
const EVIDENCE = Symbol("evidence source");
/** A sitting every battle of which was a late capture (learned a day or
 *  more after it was played; sittingAnchors' `learned_late`). Told at its
 *  played time like any sitting (2026-11-23); never sent as news: the
 *  digest, the Discord cross-post and the clan's Discord leave it out
 *  (learnedLate). Server-only, so MCP's shape does not change. */
const LEARNED_LATE = Symbol("learned late");
/** Whether an item is a sitting Elixir learned only late: true for a
 *  battle_session or session_standout whose every battle was a late
 *  capture, false for anything else. A send path (mail, push, Discord)
 *  never announces one as if it had just been played. */
export const learnedLate = (item) => item?.[LEARNED_LATE] === true;
/** A sitting's battles in order, for Home's sparkline (slice 7, #765): each
 *  battle's outcome and its crown margin (crowns minus the other side's;
 *  null when the record lacks either). Web-only and never on the wire: JSON
 *  drops a symbol, so MCP's battle_session shape does not change. */
const SPARK = Symbol("session spark");
/** The battles of a battle_session or session_standout item, in order, or
 *  null for any other item. */
export const sessionSpark = (item) => item?.[SPARK] ?? null;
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

/** A sitting's deck for the website's deck row (design canvas,
 *  2026-11-13): the most played deck of its most played archetype, as
 *  `{label, cards: [{id, name, form, elixir_cost}]}`. Web-only, like the
 *  spark: MCP's facts keep the labels alone. */
const DECK = Symbol("session deck");
/** A battle_session or session_standout item's deck, or null. */
export const sessionDeck = (item) => item?.[DECK] ?? null;
/** A highlight's two decks for the website (design canvas, 2026-11-13):
 *  `{mine, theirs}`, each `{label, cards}`, theirs null unless one
 *  opponent. Web-only; MCP's battle_highlight facts are unchanged. */
const VERSUS = Symbol("highlight decks");
export const highlightVersus = (item) => item?.[VERSUS] ?? null;
/** A deck switch shows its deck as a sitting does (0289): the label and
 *  eight cards under the deck symbol, for the website's deck row; MCP's
 *  facts keep the label. Returns the spread for a ledger row, `{}` for
 *  any other kind or a deck the record kept no cards for. */
async function switchDecks(db, rows) {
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
const deckOf = (s) => (s.deckRow ? { [DECK]: s.deckRow } : {});
/** What a clan's stored story keeps beyond what its build serves
 *  (2026-11-26, stage 5 of the stored Timeline): the instants a window's
 *  build selects it by, so a window can be cut from the 8-day rows
 *  (clanWindowItems). A ledger row's `window_end`; a standout's every
 *  crossing with when it was played and learned; a return's learned
 *  instant. Server-only, never served: clanWindowItems strips it. */
const SUPERSET = Symbol("clan story superset");
/** A finished item as Home's stored week keeps it (home_feed, 0245): its
 *  server-only fields as plain keys, so they survive JSON. Never served:
 *  `restoredItem` puts them back under their symbols. A week stored
 *  before a field existed simply lacks it. */
export function storedItem(it) {
  const out = { ...it };
  if (it[SPARK] !== undefined) out._spark = it[SPARK];
  if (it[DECK] !== undefined) out._deck = it[DECK];
  if (it[EVIDENCE] !== undefined) out._evidence_source = it[EVIDENCE];
  if (it[LEARNED_LATE] === true) out._learned_late = true;
  if (it[SUPERSET] !== undefined) out._superset = it[SUPERSET];
  return out;
}
/** A stored item as the builder finished it: its server-only fields back
 *  under their symbols, and nothing else changed. */
export function restoredItem(stored) {
  const { _spark, _deck, _evidence_source, _learned_late, _superset, ...it } =
    stored;
  if (_spark !== undefined) it[SPARK] = _spark;
  if (_deck !== undefined) it[DECK] = _deck;
  // A source the page's read stored on 2026-11-23 also says
  // `late_battles`, which no read asks any more: every read counts them.
  if (_evidence_source !== undefined) it[EVIDENCE] = _evidence_source;
  if (_learned_late === true) it[LEARNED_LATE] = true;
  if (_superset !== undefined) it[SUPERSET] = _superset;
  return it;
}
const evidenceVersion = (...parts) =>
  `ev_${createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 24)}`;
const CROSSINGS = new Set([
  "arena_changed",
  "ranked_promotion",
  "best_trophies_band",
  "career_wins_step",
]);
function crossingEvidence(row, origin) {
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
function sessionEvidence(playerTag, anchored, through, open) {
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

/** Optional per-query timings for the ops preview (perf is a plain object). */
async function timed(perf, name, fn) {
  if (!perf) return fn();
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    perf[name] = (perf[name] ?? 0) + Math.round(performance.now() - t0);
  }
}
const crossed = (before, after, step) =>
  typeof before === "number" &&
  typeof after === "number" &&
  Math.floor(after / step) > Math.floor(before / step);
const capList = (rows, cap = LIST_CAP) =>
  rows.length > cap
    ? { items: rows.slice(0, cap), more: rows.length - cap }
    : { items: rows, more: 0 };
const ts = (ms) => `to_timestamp(${Math.floor(ms)} / 1000.0)`;
// Window bounds compare at the millisecond precision the tool serves
// (Gym #245): created_at keeps microseconds, so an item echoed at
// 17:06:27.573 sat past a window ending at .573. (from, to] is written
// ">= from + 1 ms" and "< to + 1 ms", which is the same for a column
// stored in milliseconds and index-friendly for one in microseconds.

/* ------------------------------------------------------------------ */
/* Subjects                                                            */
/* ------------------------------------------------------------------ */

/**
 * The subjects an account hears about (§13.5): every claim with notify on
 * as a player entry, every added clan with notify on as a clan entry.
 * Members of a followed clan are NOT subjects; they live inside the clan
 * entry and on the clan's timeline.
 */
export async function subjectsFor(db, accountId) {
  const { rows: players } = await db.query(
    `select c.player_tag, c.relationship, nn.nickname
       from claim c
       left join player_nickname nn
         on nn.account_id = c.account_id and nn.player_tag = c.player_tag
      where c.account_id = $1 and c.notify
      order by c.is_primary desc, c.relationship, c.player_tag`,
    [accountId],
  );
  const { rows: clans } = await db.query(
    `select clan_tag, scope from account_clan
      where account_id = $1 and notify order by clan_tag`,
    [accountId],
  );
  return [
    ...players.map((r) => ({
      kind: "player",
      tag: r.player_tag,
      relationship: r.relationship,
      nickname: r.nickname ?? null,
    })),
    ...clans.map((r) => ({ kind: "clan", tag: r.clan_tag, scope: r.scope })),
  ];
}

/** The person accounts `accountId` follows (0277), for Home's people
 *  items and the subjects key: a follow or an unfollow rebuilds the week. */
export async function followedAccountIds(db, accountId) {
  const { rows } = await db.query(
    `select f.followed_account_id as id
       from account_follow f
       join account a on a.account_id = f.followed_account_id
                     and a.kind = 'person' and a.status = 'approved'
      where f.account_id = $1
      order by f.followed_account_id`,
    [accountId],
  );
  return rows.map((r) => r.id);
}

/* ------------------------------------------------------------------ */
/* Sessions                                                            */
/* ------------------------------------------------------------------ */

/** Deck selections where the player did not bring their own deck (a
 *  draft, a pick, a preset or an undisclosed deck): an archetype label
 *  would name a deck nobody chose (cr-agent-api-docs players.md, "Deck
 *  selection values"; 2026-11-16). */
const DRAWN_DECKS = new Set([
  "draft",
  "draftCompetitive",
  "pick",
  "predefined",
  "unknown",
]);

/** An event title as one line: titles come from /events as the game
 *  wrote them, and one carried a newline ("King of Cards\nQuick Wit
 *  Challenge", 2026-11). */
export const cleanEventName = (t) =>
  typeof t === "string" ? t.replace(/\s+/g, " ").trim() || null : null;

/** A Ranked battle's rating, when it has one: only Ultimate Champion is
 *  rated, and only its battles carry startingTrophies; below it a win's
 *  +30 moves no standing (cr-agent-api-docs game-modes.md). */
const rankedRating = (b) =>
  typeof b.starting_trophies === "number" &&
  (b.league_number === null ||
    b.league_number === undefined ||
    b.league_number === ULTIMATE_CHAMPION)
    ? b.starting_trophies
    : null;

/**
 * Battle sessions: a run of one player's battles where no two consecutive
 * battles are SESSION_GAP_MS or more apart. Individual battles are never
 * items; a session is the unit a player would speak of.
 */
function sessionsOf(battles, toMs, { learned = () => true } = {}) {
  const sorted = [...battles].sort(
    (a, b) => a.battle_time.getTime() - b.battle_time.getTime(),
  );
  const sessions = [];
  let cur = null;
  for (const b of sorted) {
    const t = b.battle_time.getTime();
    if (!cur || t - cur.endMs >= SESSION_GAP_MS) {
      cur = {
        startMs: t,
        endMs: t,
        battles: 0,
        won: 0,
        lost: 0,
        drawn: 0,
        by_mode: {},
        trophy_net: 0,
        // The running ladder net furthest from zero, signed: a rung on
        // the net is crossed by how far it moved, which the final net
        // need not show (#373: crossed 150, ended at +117).
        trophy_net_peak: 0,
        // Every trophy-bearing mode's own net (feedback #381, #382):
        // trophy_net is Trophy Road's alone, while Path of Legends and the
        // seasonal Trophy Road (event content) report a trophy_change too,
        // which battles_performance's net_trophies sums. Keyed by mode
        // group, only for modes whose battles reported a delta. A
        // challenge's +1 a win moves its win counter, not a standing, and
        // is left out (#384).
        trophy_net_by_mode: {},
        run: 0,
        won_in_a_row: 0,
        // Rungs crossed so far, and which of those crossings this window
        // learned (the battle that crossed it, for the item's instant).
        crossed: [],
        crossings: [],
        newly: [],
        // Every crossing with when it was played and learned, whatever
        // the window: what a clan's stored standout keeps (SUPERSET).
        every: [],
        decks: new Map(),
        events: new Map(),
        // Ranked as the game tells it (2026-11-16): the league each
        // battle started in, the climbs the sitting's own battles show,
        // and Ultimate Champion's rating.
        ranked: null,
        // The recorded players met in the sitting: 2v2 partners, and
        // opponents in friendly and clanmate battles. Named after, by
        // nameSessions, only when the record follows them.
        partners: new Map(),
        // Wins that took the King Tower, and wins the tiebreaker decided
        // at 5:00 (2026-11-17): winsOf says which.
        three_crown_wins: 0,
        overtime_wins: 0,
        spark: [],
        // When the record LEARNED this session (Gym #162): the latest
        // commit of a battle this window learned, the instant that
        // selects the session into a window.
        learnedMs: null,
      };
      sessions.push(cur);
    }
    cur.endMs = t;
    if (b.created_at && learned(b)) {
      const c = b.created_at.getTime();
      if (cur.learnedMs === null || c > cur.learnedMs) cur.learnedMs = c;
    }
    cur.battles += 1;
    // Server-only (SPARK): the website's sparkline and Home's sitting
    // line ("best win 3-0", "two 3-crown wins"), never MCP's facts.
    const scored =
      typeof b.crowns === "number" && typeof b.crowns_against === "number";
    const how = winOf(b);
    if (how.three) cur.three_crown_wins += 1;
    if (how.overtime) cur.overtime_wins += 1;
    cur.spark.push({
      outcome: b.outcome ?? null,
      margin: scored ? b.crowns - b.crowns_against : null,
      ...(scored ? { crowns: b.crowns, against: b.crowns_against } : {}),
      three: how.three === true,
      overtime: how.overtime === true,
    });
    if (b.outcome === "win") {
      cur.won += 1;
      cur.run += 1;
      if (cur.run > cur.won_in_a_row) cur.won_in_a_row = cur.run;
    } else {
      if (b.outcome === "loss") cur.lost += 1;
      else cur.drawn += 1;
      cur.run = 0;
    }
    const g = modeGroupOf(b.type, b.event_tag);
    cur.by_mode[g] = (cur.by_mode[g] ?? 0) + 1;
    // Ranked's +30 a win below Ultimate Champion moves no standing
    // (2026-11-16): only a rated battle's change is a net.
    if (
      typeof b.trophy_change === "number" &&
      trophiesAreStanding(b.type, b.event_tag, b.game_mode_name) &&
      (g !== "ranked" || rankedRating(b) !== null)
    )
      cur.trophy_net_by_mode[g] =
        (cur.trophy_net_by_mode[g] ?? 0) + b.trophy_change;
    if (g === "ranked") rankedStep(cur, b, t);
    for (const p of b.mates ?? []) partnerStep(cur, p, "with");
    if (g === "casual")
      for (const p of b.foes ?? []) partnerStep(cur, p, "against");
    if (g === "ladder") {
      cur.trophy_net += b.trophy_change ?? 0;
      if (Math.abs(cur.trophy_net) > Math.abs(cur.trophy_net_peak))
        cur.trophy_net_peak = cur.trophy_net;
    }
    if (b.deck_hash && !DRAWN_DECKS.has(b.deck_selection))
      cur.decks.set(b.deck_hash, (cur.decks.get(b.deck_hash) ?? 0) + 1);
    if (b.event_tag && g === "event") eventStep(cur, b);
    for (const [key, rungs] of Object.entries(SESSION_RUNGS)) {
      // The value the rung is judged on, signed: a trophy rung is crossed
      // by the net's distance from zero, up or down.
      const value = cur[key];
      for (const rung of rungs) {
        const label = `${key}>=${rung}`;
        const reached =
          key === "trophy_net" ? Math.abs(value) >= rung : value >= rung;
        if (reached && !cur.crossed.includes(label)) {
          cur.crossed.push(label);
          const crossing = {
            rung: label,
            key,
            threshold: rung,
            value,
            at: iso(t),
            // The battle that crossed it (2026-10-11): the how, by id.
            battle_id: b.battle_id ?? null,
          };
          cur.crossings.push(crossing);
          cur.every.push({
            label,
            at: iso(t),
            learned_at: b.created_at ? iso(b.created_at.getTime()) : null,
          });
          if (learned(b))
            cur.newly.push({
              label,
              at: t,
              learnedAt: b.created_at ? b.created_at.getTime() : t,
            });
        }
      }
    }
  }
  return sessions.map((s) => ({
    started_at: iso(s.startMs),
    ended_at: iso(s.endMs),
    duration_s: Math.round((s.endMs - s.startMs) / 1000),
    battles: s.battles,
    won: s.won,
    lost: s.lost,
    drawn: s.drawn,
    by_mode: s.by_mode,
    trophy_net: s.trophy_net,
    trophy_net_peak: s.trophy_net_peak,
    trophy_net_by_mode: s.trophy_net_by_mode,
    won_in_a_row: s.won_in_a_row,
    ...(s.three_crown_wins > 0 ? { three_crown_wins: s.three_crown_wins } : {}),
    ...(s.overtime_wins > 0 ? { overtime_wins: s.overtime_wins } : {}),
    open: toMs - s.endMs < SESSION_GAP_MS,
    crossed: s.crossed,
    crossings: s.crossings,
    newly: s.newly,
    every: s.every,
    ...(s.ranked ? { ranked: rankedFacts(s.ranked) } : {}),
    deckCounts: s.decks,
    eventCounts: s.events,
    partnerCounts: s.partners,
    spark: s.spark,
    learned_at: s.learnedMs === null ? null : iso(s.learnedMs),
  }));
}

/** One Ranked battle into its sitting's ranked facts. */
function rankedStep(cur, b, t) {
  const r = (cur.ranked ??= {
    battles: 0,
    won: 0,
    lost: 0,
    leagues: [],
    promotions: [],
    last: null,
    rating: null,
  });
  r.battles += 1;
  if (b.outcome === "win") r.won += 1;
  else if (b.outcome === "loss") r.lost += 1;
  const league = Number.isInteger(b.league_number) ? b.league_number : null;
  if (league !== null) {
    // A climb inside the sitting: the league rose between two stamped
    // battles and the last battle at the lower league was a win, the
    // promoting battle (a battle's league is the one it started in).
    // A rise after a loss is not told: the record missed a battle.
    const prev = r.last;
    if (prev && league > prev.league && prev.outcome === "win")
      r.promotions.push({
        from: prev.league,
        to: league,
        from_name: rankedLeagueName(prev.league),
        to_name: rankedLeagueName(league),
        battle_id: prev.battle_id ?? null,
        at: iso(prev.t),
      });
    if (!r.leagues.includes(league)) r.leagues.push(league);
    r.last = { league, outcome: b.outcome, battle_id: b.battle_id, t };
  }
  const rating = rankedRating(b);
  if (rating !== null) {
    r.rating ??= { from: rating, to: null };
    r.rating.to =
      typeof b.trophy_change === "number" ? rating + b.trophy_change : rating;
  }
}

/** A sitting's ranked facts on the wire. */
function rankedFacts(r) {
  const first = r.leagues[0] ?? null;
  const last = r.last?.league ?? null;
  return {
    battles: r.battles,
    won: r.won,
    lost: r.lost,
    league_from: first,
    league_from_name: rankedLeagueName(first),
    league_to: last,
    league_to_name: rankedLeagueName(last),
    promotions: r.promotions,
    ...(r.rating ? { rating: r.rating } : {}),
  };
}

/** One recorded meeting with another player. */
function partnerStep(cur, tag, how) {
  if (!tag) return;
  const p = cur.partners.get(tag) ?? { with: 0, against: 0 };
  p[how] += 1;
  cur.partners.set(tag, p);
}

/** One event battle into its event's run. A challenge's counter is its
 *  wins so far (startingTrophies, absent at 0) and +1 a win, nothing on
 *  a loss (cr-agent-api-docs challenges.md); an event whose battles move
 *  anything else keeps its own standing and has no run counter. */
function eventStep(cur, b) {
  const e = cur.events.get(b.event_tag) ?? {
    battles: 0,
    won: 0,
    lost: 0,
    game_mode: null,
    drawn_decks: false,
    counter: true,
    run_wins: null,
  };
  e.battles += 1;
  if (b.outcome === "win") e.won += 1;
  else if (b.outcome === "loss") e.lost += 1;
  e.game_mode ??= b.game_mode_name ?? null;
  if (DRAWN_DECKS.has(b.deck_selection)) e.drawn_decks = true;
  const change = b.trophy_change ?? null;
  const counts =
    (b.outcome === "win" && (change === 1 || change === null)) ||
    (b.outcome !== "win" && change === null);
  if (!counts || trophiesAreStanding(b.type, b.event_tag, b.game_mode_name))
    e.counter = false;
  else if (typeof b.starting_trophies === "number" || change === 1) {
    const reached = (b.starting_trophies ?? 0) + (change === 1 ? 1 : 0);
    if (e.run_wins === null || reached > e.run_wins) e.run_wins = reached;
  }
  cur.events.set(b.event_tag, e);
}

/** The decks and named events a sitting was played with (#375): each
 *  deck by its archetype label, most played first, and each in-game
 *  event by the title /events gave it. Labels come from the record
 *  (deckIdentities, game_event), never a hand list. */
const SESSION_DECKS_CAP = 3;
async function nameSessions(db, sessions, named = null) {
  const hashes = sessions.flatMap((s) => [...s.deckCounts.keys()]);
  const tags = [...new Set(sessions.flatMap((s) => [...s.eventCounts.keys()]))];
  const partnerTags = [
    ...new Set(sessions.flatMap((s) => [...(s.partnerCounts?.keys() ?? [])])),
  ];
  // A batch read (prefetchPlayers) named every deck and event its battles
  // carry, so a session drawn from them asks nothing more.
  const ids = named
    ? named.ids
    : hashes.length
      ? await deckIdentities(db, hashes)
      : new Map();
  const titles = named ? named.titles : await eventTitles(db, tags);
  const people = named?.partners ?? (await recordedPartners(db, partnerTags));
  for (const s of sessions) {
    // Deck labels merge: two forms of one archetype are one deck to say.
    const byLabel = new Map();
    for (const [hash, n] of s.deckCounts) {
      // A deck with no card costs recorded has no shape to name.
      const archetype = ids.get(hash)?.archetype;
      if (!archetype?.label || archetype.family === "unclassified") continue;
      byLabel.set(archetype.label, (byLabel.get(archetype.label) ?? 0) + n);
    }
    s.decks = [...byLabel.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, SESSION_DECKS_CAP)
      .map(([label, battles]) => ({ label, battles }));
    // The top label's most played deck, its eight cards with their costs,
    // for the website's deck row: from the same identities, no read.
    const top = s.decks[0]?.label ?? null;
    let topHash = null;
    for (const [hash, n] of s.deckCounts)
      if (
        ids.get(hash)?.archetype?.label === top &&
        (topHash === null || n > s.deckCounts.get(topHash))
      )
        topHash = hash;
    const cards = topHash ? deckCardsWithCost(ids.get(topHash)) : null;
    s.deckRow = cards?.length ? { label: top, cards } : null;
    s.events = [...s.eventCounts.entries()]
      .sort((a, b) => b[1].battles - a[1].battles)
      .map(([event_tag, e]) => ({
        event_tag,
        name: cleanEventName(titles.get(event_tag)),
        battles: e.battles,
        won: e.won,
        lost: e.lost,
        game_mode: e.game_mode,
        ...(e.drawn_decks ? { drawn_decks: true } : {}),
        ...(e.counter && e.run_wins !== null ? { run_wins: e.run_wins } : {}),
      }));
    // Who the sitting was played with or against, among the players the
    // record follows: a stranger met in a battle is never named here.
    const together = [...(s.partnerCounts ?? new Map()).entries()]
      .filter(([tag]) => people.has(tag))
      .map(([player_tag, p]) => ({
        player_tag,
        name: people.get(player_tag),
        with: p.with,
        against: p.against,
      }))
      .sort(
        (a, b) =>
          b.with + b.against - (a.with + a.against) ||
          a.player_tag.localeCompare(b.player_tag),
      )
      .slice(0, SESSION_PARTNERS_CAP);
    if (together.length) s.together = together;
  }
  return sessions;
}

const SESSION_PARTNERS_CAP = 3;
/** The partners the record follows, by in-game name (the public game
 *  name, never a nickname): a player with an active recording, or a
 *  current member of a clan with one. */
async function recordedPartners(db, tags) {
  if (tags.length === 0) return new Map();
  const { rows } = await db.query(
    `select p.player_tag, p.name
       from player p
      where p.player_tag = any($1::text[])
        and (exists (select 1 from recording r
                      where r.subject_type = 'player'
                        and r.subject_tag = p.player_tag
                        and r.status = 'active')
             or exists (select 1 from clan_membership cm
                          join recording r on r.subject_type = 'clan'
                           and r.subject_tag = cm.clan_tag
                           and r.status = 'active'
                         where cm.player_tag = p.player_tag
                           and cm.left_observed_at is null))`,
    [tags],
  );
  return new Map(rows.map((r) => [r.player_tag, r.name ?? null]));
}

async function eventTitles(db, tags) {
  if (tags.length === 0) return new Map();
  const { rows } = await db.query(
    `select event_tag, title from game_event where event_tag = any($1::text[])`,
    [tags],
  );
  return new Map(rows.map((r) => [r.event_tag, r.title]));
}

/**
 * Whether a clan entry's war line tallies decks: only the war day IN
 * PROGRESS of the week in progress (Jamie 2026-09-25: a closed day's
 * per-member decks would place the game's counter on a day the record
 * cannot place reliably), and only until the race finishes, since decks
 * count against four a war day up to the finish (DECISIONS; #376: a
 * 09:48 finish, then "war day 4: 49 untouched" read from the next day).
 */
export function warDeckTallyOpen({
  period,
  sameWeek,
  finishedAt,
  toMs,
  nowMs,
}) {
  if (!period || !sameWeek) return false;
  if (nowMs < period.startMs || nowMs >= period.endMs) return false;
  const finishedBy =
    finishedAt !== null &&
    finishedAt !== undefined &&
    Date.parse(finishedAt) <= Math.min(toMs, nowMs);
  return !finishedBy;
}

/**
 * How a win was won, as far as its crowns prove (2026-11-17, the owner's
 * "interesting and already collecting"): `three` when it took the King
 * Tower (three crowns in a battle that is one game, never a duel's summed
 * games or a boat battle), `overtime` when the crowns were level in a
 * head-to-head battle, so overtime ran out and the tiebreaker decided it
 * at exactly 5:00 (durationOf). A win in overtime by a tower is not
 * provable from the log and is never said.
 */
const SUMMED_OR_BOAT = /^(riverRaceDuel|boatBattle)/;
function winOf(b) {
  if (b.outcome !== "win" || typeof b.crowns !== "number") return {};
  return {
    three: b.crowns >= 3 && !SUMMED_OR_BOAT.test(String(b.type ?? "")),
    overtime:
      durationOf(
        { crowns: b.crowns },
        typeof b.crowns_against === "number"
          ? { crowns: b.crowns_against }
          : null,
        b.type,
      )?.basis === "overtime_expired",
  };
}

/** The wire shape of a session: the bookkeeping fields stay here. */
function sessionFacts({
  crossed: _c,
  crossings: _x,
  newly: _n,
  every: _v,
  learned_at: _l,
  deckCounts: _d,
  eventCounts: _e,
  partnerCounts: _p,
  spark: _s,
  deckRow: _r,
  ...rest
}) {
  return rest;
}

/* ------------------------------------------------------------------ */
/* Player entry                                                        */
/* ------------------------------------------------------------------ */

/** A player's last profile at or before an instant: `tagSql` names the
 *  player (`$1`, or a batch's lateral column). One probe of
 *  player_snapshot_daily_profile_time (0262); without it the read took
 *  every day row of the player from the heap and sorted them
 *  (cold-read-plan.test.mjs). */
const snapshotSql = (tagSql, atMs) =>
  `select profile_observed_at as observed_at, trophies, best_trophies, arena_id,
          collection_level, wins, battle_count,
          donations,
          pol_league as league, pol_trophies as rating, pol_rank as rank
     from player_snapshot_daily
    where player_tag = ${tagSql} and profile_observed_at is not null
      and profile_observed_at <= ${ts(atMs)}
    order by profile_observed_at desc limit 1`;

async function snapshotAt(db, tag, atMs) {
  const { rows } = await db.query(snapshotSql("$1", atMs), [tag]);
  return rows[0] ?? null;
}

/**
 * A window's basis (#373): `observed` selects what the record LEARNED in
 * (from, to], which is what a poller holding a pointer needs; `occurred`
 * selects what HAPPENED in it, as the record knows it now, which is what
 * "what happened on Saturday" means. A ledger row is observed at its
 * evidence or window end and happened at its occurred_at (or window end);
 * a row cannot be observed before it happened, so the observed column's
 * lower bound keeps an occurred read on its index.
 */
const OBSERVED_COL = (a) =>
  `coalesce(${a}evidence_observed_at, ${a}window_end)`;
const OCCURRED_COL = (a) => `coalesce(${a}occurred_at, ${a}window_end)`;
function ledgerWindowSql(
  alias,
  fromMs,
  toMs,
  basis,
  observedCol = OBSERVED_COL,
) {
  const a = alias ? `${alias}.` : "";
  const observed = observedCol(a);
  if (basis === "occurred")
    return `${observed} >= ${ts(fromMs + 1)} and ${OCCURRED_COL(a)} >= ${ts(fromMs + 1)} and ${OCCURRED_COL(a)} < ${ts(toMs + 1)}`;
  return `${observed} >= ${ts(fromMs + 1)} and ${observed} < ${ts(toMs + 1)}`;
}
const ledgerInWindow = (r, fromMs, toMs, basis) => {
  const t = new Date(
    basis === "occurred"
      ? (r.occurred_at ?? r.window_end)
      : (r.evidence_observed_at ?? r.window_end),
  ).getTime();
  return t > fromMs && t <= toMs;
};

/** The player's ledger rows a window selects (`tagSql` names the player). */
const playerLedgerSql = (tagSql, fromMs, toMs, basis) =>
  `select ${PLAYER_EVENT_COLUMNS}
     from player_event
    where player_tag = ${tagSql} and ${ledgerWindowSql("", fromMs, toMs, basis)}
    order by event_id`;

async function playerLedger(db, tag, fromMs, toMs, basis) {
  const { rows } = await db.query(playerLedgerSql("$1", fromMs, toMs, basis), [
    tag,
  ]);
  return (await hydratePlayerEvents(db, rows)).filter((r) =>
    ledgerInWindow(r, fromMs, toMs, basis),
  );
}

/**
 * A player's battles as a window selects them, each told at its played
 * time however late the record learned it (Jamie, 2026-11-23: "I don't
 * know that we should ever delete a battle just because it was late",
 * "as long as the timestamps are honored"). Played in the window
 * (occurred), off the player-time index; or learned in it (observed): the
 * ones played since a day before `from` off the same index, and the
 * earlier ones, which can only be late captures (learned a day or more
 * after play), off the created_at index (`earlier`). A window selects by
 * the battle's own times, never its distance from `from` (Gym #211: a
 * backfilled session was a standout in a wide window and absent in a
 * narrow one). A boat DEFENSE is not the member's battle (Jamie
 * 2026-09-24; 0171): an enemy attacked their boat and their defense deck
 * answered, so it never counts here.
 */
const PLAYER_BATTLE_COLUMNS = `b.battle_id, b.type, b.event_tag, b.game_mode_name, b.battle_time, b.created_at, bp.outcome, bp.crowns,
            o.crowns_against, o.mates, o.foes, b.league_number, b.deck_selection,
            bp.trophy_change, bp.starting_trophies, bp.clan_tag, bp.deck_hash`;
/** The other participants by key (2026-11-16): the opposing crowns, and
 *  who stood on each side, one probe a battle. */
const OTHERS_SQL = `cross join lateral (
         select max(o.crowns) filter (where o.side <> bp.side) as crowns_against,
                coalesce(array_agg(o.player_tag order by o.player_tag)
                  filter (where o.side = bp.side and o.player_tag <> bp.player_tag), '{}') as mates,
                coalesce(array_agg(o.player_tag order by o.player_tag)
                  filter (where o.side <> bp.side), '{}') as foes
           from battle_participant o where o.battle_id = bp.battle_id) o`;
/** The battles statements playerBattles reads, for one player: `tagSql`
 *  names it (`$1`, or a batch's lateral column, `t.tag`). `wide` is the
 *  player's battles since a day before `from`: on the observed basis every
 *  one the record knew by the window's end, learned in the window or not,
 *  so a sitting that window selects is told whole (Codex on #1223);
 *  learnedIn says which the window learned. `earlier` is null for an
 *  occurred window. */
function playerBattlesSql(tagSql, fromMs, toMs, basis) {
  const occurred = basis === "occurred";
  const learned = `b.created_at >= ${ts(fromMs + 1)} and b.created_at < ${ts(toMs + 1)}`;
  return {
    wide: `select ${PLAYER_BATTLE_COLUMNS}
       from battle_participant bp
       join battle b on b.battle_id = bp.battle_id
       ${OTHERS_SQL}
      where bp.player_tag = ${tagSql}
        and bp.battle_time >= ${ts(fromMs - DAY_MS)} and bp.battle_time < ${ts(toMs + 1)}${
          occurred
            ? ""
            : `
        and b.created_at < ${ts(toMs + 1)}`
        }
        and ${OWN_BATTLE_SQL}
      order by b.battle_time`,
    earlier: occurred
      ? null
      : `select ${PLAYER_BATTLE_COLUMNS}
       from battle b
       join battle_participant bp on bp.battle_id = b.battle_id and bp.player_tag = ${tagSql}
       ${OTHERS_SQL}
      where ${learned}
        and b.battle_time < ${ts(fromMs - DAY_MS)}
        and ${OWN_BATTLE_SQL}
      order by b.battle_time`,
  };
}

/** Whether a battle row was a late capture: learned a day or more after it
 *  was played (a log polled late, a history read). Told at its played
 *  time like any battle; it only decides what is sent as news
 *  (learnedLate), what a return is judged from (timelyOf), and the
 *  late_captures counts. */
const isLateRow = (b) =>
  b.battle_time.getTime() < b.created_at.getTime() - DAY_MS;

/** Whether an observed window [from, to] learned a battle row: what it
 *  selects and counts (the statements' `created_at >= from + 1ms and
 *  created_at < to + 1ms`). */
const learnedIn = (b, fromMs, toMs) =>
  b.created_at.getTime() > fromMs && b.created_at.getTime() <= toMs;

/**
 * The sittings of one player's fetched battles that an observed window
 * selected (they hold a battle it learned, `selected`) but that the fetch
 * may hold only part of: those begun within a session gap of the fetch's
 * lower edge, a day before `from`, which is every sitting of a late
 * capture played before it. A sitting begun later is whole in the fetch:
 * any battle within a gap of it is past the edge, and the fetch holds
 * every battle past the edge the record knew by the window's end. Each
 * as a {startMs, endMs} span.
 */
function edgeSittings(rows, selected, edgeMs) {
  const sorted = [...rows].sort(
    (a, b) => a.battle_time.getTime() - b.battle_time.getTime(),
  );
  const out = [];
  let cur = null;
  for (const b of sorted) {
    const t = b.battle_time.getTime();
    if (!cur || t - cur.endMs >= SESSION_GAP_MS) {
      cur = { startMs: t, endMs: t, selected: false };
      out.push(cur);
    }
    cur.endMs = t;
    if (selected(b)) cur.selected = true;
  }
  return out
    .filter((c) => c.selected && c.startMs < edgeMs + SESSION_GAP_MS)
    .map(({ startMs, endMs }) => ({ startMs, endMs }));
}

/**
 * The rest of the sittings an observed window selected at its edge
 * (edgeSittings), so each is told with all its battles: the same facts,
 * start, count, id and revision as an occurred read of the whole sitting
 * (Codex on #1223: a sitting begun on time and finished by battles
 * learned two days later was told as its two late games, under the
 * evidence version of all three). Each span walks back from its start and
 * on from its end while the gap stays under the session split, as
 * sittingAnchors walks, bounded at SITTING_WALK_STEPS each way, then reads
 * the player's own battles between: one probe a step on the player's own
 * (player_tag, battle_time) index, for these sittings only. Only battles
 * the record knew by the window's end, as the fetch it completes. `clan`
 * reads a clan's member rows (bp.clan_tag = $5) in its own columns.
 */
function sittingContextSql({ toMs, fromMs, clan = false }) {
  const known = `b.created_at < ${ts(toMs + 1)}`;
  const inClan = clan ? " and bp.clan_tag = $5" : "";
  const step = (dir) => `
         cross join lateral (
           select bp.battle_time
             from battle_participant bp join battle b on b.battle_id = bp.battle_id
            where bp.player_tag = w.p
              and bp.battle_time ${dir === "back" ? "<" : ">"} w.cur
              and bp.battle_time ${dir === "back" ? ">" : "<"} w.cur ${dir === "back" ? "-" : "+"} interval '${SESSION_GAP_MS / MIN_MS} minutes'
              and bp.battle_time < ${ts(toMs + 1)}
              and ${known}${inClan}
              and ${OWN_BATTLE_SQL}
            order by bp.battle_time ${dir === "back" ? "desc" : "asc"} limit 1) nxt
        where w.steps < ${SITTING_WALK_STEPS}`;
  const rows = clan
    ? `select ${CLAN_BATTLE_COLUMNS}, false as learned,
              (bp.battle_time >= ${ts(fromMs)} and bp.battle_time < ${ts(toMs)}) as played
         from battle_participant bp
         ${CLAN_BATTLE_JOINS}
        where bp.player_tag = sp.p${inClan}`
    : `select ${PLAYER_BATTLE_COLUMNS}
         from battle_participant bp
         join battle b on b.battle_id = bp.battle_id
         ${OTHERS_SQL}
        where bp.player_tag = sp.p`;
  return `with recursive s as (
       select t.i, t.p, to_timestamp(t.st / 1000.0) as st, to_timestamp(t.en / 1000.0) as en
         from unnest($1::int[], $2::text[], $3::float8[], $4::float8[]) as t(i, p, st, en)
     ), back as (
       select s.i, s.p, s.st as cur, 0 as steps from s
       union all
       select w.i, w.p, nxt.battle_time, w.steps + 1 from back w${step("back")}
     ), fwd as (
       select s.i, s.p, s.en as cur, 0 as steps from s
       union all
       select w.i, w.p, nxt.battle_time, w.steps + 1 from fwd w${step("fwd")}
     ), sp as (
       select s.i, s.p,
              (select min(cur) from back where back.i = s.i) as lo,
              (select max(cur) from fwd where fwd.i = s.i) as hi
         from s
     )
     select sp.p as batch_tag, x.*
       from sp
       cross join lateral (${rows}
          and bp.battle_time >= sp.lo and bp.battle_time <= sp.hi
          and ${known}
          and ${OWN_BATTLE_SQL}
        offset 0) x
      order by sp.i, x.battle_time`;
}

/** sittingContextSql's rows for `spans` ({p, startMs, endMs}), each
 *  under its player's tag (`batch_tag`). */
async function sittingContext(db, spans, { fromMs, toMs, clanTag = null }) {
  if (spans.length === 0) return [];
  const { rows } = await db.query(
    sittingContextSql({ fromMs, toMs, clan: clanTag !== null }),
    [
      spans.map((_, i) => i),
      spans.map((x) => x.p),
      spans.map((x) => x.startMs),
      spans.map((x) => x.endMs),
      ...(clanTag !== null ? [clanTag] : []),
    ],
  );
  return rows;
}

/** `rows` with the battles of `more` it does not hold yet (by battle). */
const withBattles = (rows, more) => {
  const have = new Set(rows.map((r) => r.battle_id));
  const add = [];
  for (const r of more)
    if (!have.has(r.battle_id)) {
      have.add(r.battle_id);
      add.push(r);
    }
  return add.length ? [...rows, ...add] : rows;
};

/** A per-player statement run once for every tag of a batch: each tag's
 *  rows come from the statement its player alone would run, on its
 *  player's own index. OFFSET 0 keeps the lateral a per-tag subquery the
 *  planner cannot flatten into one join over everyone's week: flattened,
 *  `player_tag = any(...)` on the owner's 52 players ran past a 120 s
 *  statement timeout in production (2026-11-12), where 52 single reads
 *  take seconds. */
const perTag = (sql, then = null) =>
  `select t.tag as batch_tag, x.*
     from unnest($1::text[]) with ordinality as t(tag, ord)
     cross join lateral (${sql} offset 0) x
    order by t.ord${then ? `, ${then}` : ""}`;

async function playerBattles(
  db,
  tag,
  fromMs,
  toMs,
  basis = "observed",
  prefetched = null,
  lateCounts = true,
) {
  // Learned in the window (observed), or played in it (occurred). An
  // occurred read also fetches the day before `from` (`wide`), so a
  // sitting begun before the window is built whole (Codex on #472): its
  // id, totals, decks and evidence are the sitting's, not the window's
  // slice of it; an observed read fetches the same day before, and
  // completes a sitting it selected at that edge (sittingContext), so it
  // tells a sitting whole too. late_captures counts the told battles the
  // record learned a day or more after play; null for a read that serves
  // no entry.
  let wide;
  if (prefetched) wide = prefetched.wide;
  else {
    const sql = playerBattlesSql("$1", fromMs, toMs, basis);
    wide = (await db.query(sql.wide, [tag])).rows;
    if (sql.earlier) {
      wide = [...(await db.query(sql.earlier, [tag])).rows, ...wide];
      // The rest of the sittings selected at the fetch's edge.
      const spans = edgeSittings(
        wide,
        (b) => learnedIn(b, fromMs, toMs),
        fromMs - DAY_MS,
      ).map((x) => ({ p: tag, ...x }));
      wide = withBattles(
        wide,
        (await sittingContext(db, spans, { fromMs, toMs })).map(
          ({ batch_tag: _t, ...r }) => r,
        ),
      );
    }
  }
  const rows = playedOf(wide, fromMs, toMs, basis);
  return {
    rows,
    wide,
    late: lateCounts ? rows.filter(isLateRow).length : null,
  };
}

/** The statements prefetchPlayers runs, each over `$1`, a tag array.
 *  Exported so {explain_timeline} can EXPLAIN what Home runs. */
export function prefetchStatements({ fromMs, toMs, basis = "observed" }) {
  const sql = playerBattlesSql("t.tag", fromMs, toMs, basis);
  return {
    wide: perTag(sql.wide, "x.battle_time"),
    // An observed window's battles played before it (late captures, all
    // of them) are found by when the record learned them, anyone's: per
    // tag, that is the whole window once for every player (263,921
    // buffers for a feed of 56 on a year's record, 2026-11-13, when it was
    // a count). They are read once instead, each battle's participants by
    // key, and kept for the batch's tags; each tag's rows are the ones its
    // own statement gives. The late-capture test is implied by the two
    // bounds; said, it keeps the estimate of the week's learned battles
    // small enough that the plan stays on the created_at index. Null for
    // an occurred window.
    earlier:
      basis === "occurred"
        ? null
        : `with learned as materialized (
             select b.battle_id from battle b
              where b.created_at >= ${ts(fromMs + 1)} and b.created_at < ${ts(toMs + 1)}
                and b.battle_time < b.created_at - interval '1 day'
                and b.battle_time < ${ts(fromMs - DAY_MS)}
           )
           select bp.player_tag as batch_tag, ${PLAYER_BATTLE_COLUMNS}
             from learned l
             cross join lateral (
               select bp.player_tag, bp.side, bp.outcome, bp.crowns, bp.trophy_change,
                      bp.starting_trophies, bp.clan_tag, bp.deck_hash, bp.battle_id
                 from battle_participant bp
                where bp.battle_id = l.battle_id and bp.player_tag = any($1::text[])
                offset 0) bp
             cross join lateral (
               select b.battle_id, b.type, b.event_tag, b.game_mode_name, b.battle_time,
                      b.created_at, b.league_number, b.deck_selection, b.boat_battle_side
                 from battle b where b.battle_id = l.battle_id limit 1) b
             ${OTHERS_SQL}
            where ${OWN_BATTLE_SQL}
            order by bp.player_tag, b.battle_time`,
    snapshot: (atMs) => perTag(snapshotSql("t.tag", atMs)),
  };
}

/**
 * The per-player reads a timeline of many players makes once for all of
 * them (Home's feed, G1 2026-11-12): each player's battles, profile before
 * and after the window, and the names of every deck and
 * event those battles carry. One player read them in seven statements; a
 * feed of fifty paid 350 round trips, about half its time, for the same
 * rows. The statements are playerBattles' and snapshotAt's own, run once per
 * tag inside one statement (perTag), so a batched entry is the entry its
 * player alone would get, read on the same index.
 */
async function prefetchPlayers(db, tags, { fromMs, toMs, basis }) {
  const sql = prefetchStatements({ fromMs, toMs, basis });
  const battles = new Map(tags.map((t) => [t, { wide: [] }]));
  if (sql.earlier)
    for (const { batch_tag: t, ...row } of (await db.query(sql.earlier, [tags]))
      .rows)
      battles.get(t)?.wide.push(row);
  for (const { batch_tag: t, ...row } of (await db.query(sql.wide, [tags]))
    .rows)
    battles.get(t)?.wide.push(row);
  // The rest of the sittings selected at the fetch's edge, every
  // player's in one statement, as playerBattles reads its own.
  if (sql.earlier) {
    const spans = tags.flatMap((t) =>
      edgeSittings(
        battles.get(t).wide,
        (b) => learnedIn(b, fromMs, toMs),
        fromMs - DAY_MS,
      ).map((x) => ({ p: t, ...x })),
    );
    const more = new Map();
    for (const { batch_tag: t, ...row } of await sittingContext(db, spans, {
      fromMs,
      toMs,
    }))
      more.set(t, [...(more.get(t) ?? []), row]);
    for (const [t, rows] of more) {
      const b = battles.get(t);
      if (b) b.wide = withBattles(b.wide, rows);
    }
  }
  const snapshots = async (atMs) => {
    const { rows } = await db.query(sql.snapshot(atMs), [tags]);
    return new Map(rows.map(({ batch_tag, ...r }) => [batch_tag, r]));
  };
  const before = await snapshots(fromMs);
  const after = await snapshots(toMs);
  const all = [...battles.values()].flatMap((b) => b.wide);
  const hashes = [...new Set(all.map((b) => b.deck_hash).filter(Boolean))];
  const events = [...new Set(all.map((b) => b.event_tag).filter(Boolean))];
  const partnerTags = [
    ...new Set(
      all.flatMap((b) => [
        ...(b.mates ?? []),
        ...(modeGroupOf(b.type, b.event_tag) === "casual"
          ? (b.foes ?? [])
          : []),
      ]),
    ),
  ];
  const named = {
    ids: hashes.length ? await deckIdentities(db, hashes) : new Map(),
    titles: await eventTitles(db, events),
    partners: await recordedPartners(db, partnerTags),
  };
  // The rest of an entry's per-player reads (2026-11-13: about seven
  // statements a player, 400-odd for a full follow list): who the player
  // is, the window's ledger rows and clan moves, the presence reads, and
  // the sittings' anchors and moments' first ids, each read once for
  // every tag. Each per-player statement runs per tag inside one
  // statement (perTag), on its player's own index range; the reads keyed
  // by a row's own id (hydration, first ids, arena names) take every
  // player's rows at once, as they take one player's.
  const groupBy = (rows) => {
    const out = new Map(tags.map((t) => [t, []]));
    for (const { batch_tag: t, ...row } of rows) out.get(t)?.push(row);
    return out;
  };
  const who = groupBy((await db.query(perTag(WHO_SQL("t.tag")), [tags])).rows);
  const raw = groupBy(
    (
      await db.query(
        perTag(playerLedgerSql("t.tag", fromMs, toMs, basis), "x.event_id"),
        [tags],
      )
    ).rows,
  );
  const hydrated = new Set(
    await hydratePlayerEvents(db, [...raw.values()].flat()),
  );
  const ledger = new Map(
    tags.map((t) => [
      t,
      raw
        .get(t)
        .filter(
          (r) => hydrated.has(r) && ledgerInWindow(r, fromMs, toMs, basis),
        ),
    ]),
  );
  const moves = groupBy(
    (
      await db.query(
        perTag(
          clanMovesSql("t.tag", fromMs, toMs),
          "coalesce(x.left_observed_at, x.joined_observed_at)",
        ),
        [tags],
      )
    ).rows,
  );
  const roleRows = groupBy(
    (
      await db.query(
        perTag(roleChangesSql("t.tag", fromMs, toMs, basis), "x.event_id"),
        [tags],
      )
    ).rows,
  );
  const promoted = await playerPromotions(db, [...roleRows.values()].flat());
  const promotedRows = new Set(promoted.rows);
  const warWeeks = groupBy(
    (
      await db.query(
        perTag(warWeeksSql("t.tag", fromMs, toMs, basis), "x.event_id"),
        [tags],
      )
    ).rows,
  );
  const weekForms = groupBy(
    (await db.query(perTag(weekFormsSql("t.tag", fromMs, toMs, basis)), [tags]))
      .rows,
  );
  const played = new Map(
    tags.map((t) => [t, playedOf(battles.get(t).wide, fromMs, toMs, basis)]),
  );
  // A return is judged from the battles learned on time (timelyOf).
  const presence = await presenceBatch(
    db,
    tags,
    new Map([...played].map(([t, rows]) => [t, timelyOf(rows)])),
    toMs,
  );
  const sessions = new Map(
    tags.map((t) => [
      t,
      windowSessions(battles.get(t).wide, played.get(t), toMs),
    ]),
  );
  const sittings = tags.flatMap((t) =>
    sessions.get(t).map((s) => sittingOf(t, s)),
  );
  const anchors = await sittingAnchors(db, sittings);
  const anchorsOf = new Map();
  for (const [i, s] of sittings.entries())
    anchorsOf.set(s.player_tag, [
      ...(anchorsOf.get(s.player_tag) ?? []),
      anchors[i],
    ]);
  const firstIds = await firstEventIds(
    db,
    "player_event",
    [...ledger.values()].flat().filter(momentRow),
  );
  const arenaNames = await arenaNamesFor(
    db,
    tags.flatMap((t) =>
      arenaIdsOf(before.get(t) ?? null, after.get(t) ?? null, ledger.get(t)),
    ),
  );
  return new Map(
    tags.map((t) => [
      t,
      {
        battles: battles.get(t),
        before: before.get(t) ?? null,
        after: after.get(t) ?? null,
        named,
        who: who.get(t),
        ledger: ledger.get(t),
        moves: moves.get(t),
        promotions: {
          rows: roleRows.get(t).filter((r) => promotedRows.has(r)),
          firstIds: promoted.firstIds,
        },
        warWeeks: warWeeks.get(t),
        weekForms: weekForms.get(t),
        presence: presence.get(t),
        anchors: anchorsOf.get(t) ?? [],
        firstIds,
        arenaNames,
      },
    ]),
  );
}

/** Who a player is now: name, clan and role (`tagSql` names the player). */
const WHO_SQL = (tagSql) =>
  `select p.name, cm.clan_tag, c.name as clan_name, cm.role
     from player p
     left join clan_membership cm
       on cm.player_tag = p.player_tag and cm.left_observed_at is null
     left join clan c on c.clan_tag = cm.clan_tag
    where p.player_tag = ${tagSql}`;

/** The player's clan joins and leaves the window observed. */
const clanMovesSql = (tagSql, fromMs, toMs) =>
  `select cm.clan_tag, c.name as clan_name, cm.role, cm.baseline,
          cm.joined_observed_at, cm.left_observed_at, joined.occasion_id as join_id, joined.roster_size as joined_size, gone.occasion_id as exit_id
     from clan_membership cm
     left join clan_lifecycle joined on joined.kind='welcome' and joined.clan_tag=cm.clan_tag and joined.player_tag=cm.player_tag and joined.stay_at=cm.joined_observed_at and joined.observed_at=cm.joined_observed_at
     left join clan_lifecycle gone on gone.kind='departure' and gone.clan_tag=cm.clan_tag and gone.player_tag=cm.player_tag and gone.stay_at=cm.joined_observed_at and gone.observed_at=cm.left_observed_at
     left join clan c on c.clan_tag = cm.clan_tag
    where cm.player_tag = ${tagSql}
      and ((cm.joined_observed_at >= ${ts(fromMs + 1)} and cm.joined_observed_at < ${ts(toMs + 1)})
        or (cm.left_observed_at >= ${ts(fromMs + 1)} and cm.left_observed_at < ${ts(toMs + 1)}))
    order by coalesce(cm.left_observed_at, cm.joined_observed_at)`;

/** The player's role changes the window observed (13.10.0), in any clan
 *  they have been in, on the clan ledger's own index: the clan's
 *  role_changed rows about them. Only promotions are told on the
 *  player's timeline (playerPromotions); a demotion stays the clan's. */
const roleChangesSql = (tagSql, fromMs, toMs, basis) =>
  `select ${CLAN_EVENT_COLUMNS},
          (select c.name from clan c where c.clan_tag = e.clan_tag) as clan_name
     from clan_event e
    where e.clan_tag in (select cm.clan_tag from clan_membership cm
                          where cm.player_tag = ${tagSql})
      and e.event_type = 'role_changed' and e.player_tag = ${tagSql}
      and ${ledgerWindowSql("e", fromMs, toMs, basis, (a) => `${a}window_end`)}
    order by e.event_id`;

/** The player's war weeks the window resolved (13.10.0): each week the
 *  clan's week_resolved row closed, with the player's own decks and
 *  points for the WEEK as the race recorded them (weekly aggregates
 *  only: never a day, never fame). A week with no deck played says
 *  nothing. One row a clan and week, the first resolution's. */
const warWeeksSql = (tagSql, fromMs, toMs, basis) =>
  `select * from (
     select distinct on (wp.clan_tag, wp.season_id, wp.section_index)
            e.event_id, e.window_end, e.occurred_at,
            wp.clan_tag, c.name as clan_name, wp.season_id, wp.section_index,
            coalesce(w.is_colosseum, false) as is_colosseum,
            wp.decks_used, wp.points
       from war_participation wp
       join clan_event e
         on e.clan_tag = wp.clan_tag and e.event_type = 'week_resolved'
        and e.war_season_id = wp.season_id and e.section_index = wp.section_index
       left join clan c on c.clan_tag = wp.clan_tag
       left join war_week w
         on w.clan_tag = wp.clan_tag and w.season_id = wp.season_id
        and w.section_index = wp.section_index
      where wp.player_tag = ${tagSql} and wp.decks_used > 0
        and ${ledgerWindowSql("e", fromMs, toMs, basis, (a) => `${a}window_end`)}
      order by wp.clan_tag, wp.season_id, wp.section_index, e.event_id) ww
    order by event_id`;

/** A player's stored week_form readings a window selects (0311): observed
 *  when the weekly run wrote them (computed_at), happened at the game
 *  week's end, as a ledger row's window (ledgerWindowSql). One
 *  primary-key read a player, or one for a batch. */
const weekFormsSql = (tagSql, fromMs, toMs, basis) => {
  const end = "(f.week_start + interval '7 days')";
  const observed = `f.computed_at >= ${ts(fromMs + 1)}`;
  const window =
    basis === "occurred"
      ? `${observed} and ${end} >= ${ts(fromMs + 1)} and ${end} < ${ts(toMs + 1)}`
      : `${observed} and f.computed_at < ${ts(toMs + 1)}`;
  return `select f.* from player_week_form f
    where f.player_tag = ${tagSql} and ${window}
    order by f.week_start`;
};

/** Role-change rows, hydrated, kept to promotions, with their story ids
 *  (the clan's own, so the two copies are one story). */
async function playerPromotions(db, rows) {
  const promoted = (await hydrateClanEvents(db, rows)).filter(
    (e) => e.payload?.direction === "promoted",
  );
  return {
    rows: promoted,
    firstIds: await firstEventIds(db, "clan_event", promoted),
  };
}

/** The window's battles of the wider fetch (playerBattles' `rows`):
 *  played in it, or learned in it. */
const playedOf = (wide, fromMs, toMs, basis) =>
  basis === "occurred"
    ? wide.filter((r) => r.battle_time.getTime() > fromMs)
    : wide.filter((r) => learnedIn(r, fromMs, toMs));

/** The battles the record learned within a day of play: what a return is
 *  judged by, though every battle is told. A late batch is a log read
 *  after a gap, and the gap before it may be battles Elixir never saw (a
 *  log keeps the last 30 or so), so "back after N days" from it would be
 *  a guess. */
const timelyOf = (rows) => rows.filter((b) => !isLateRow(b));

/** Whole sittings from the wider fetch, kept when the window holds one of
 *  their battles (not yet named: nameSessions). */
const windowSessions = (wide, played, toMs) => {
  const inWindow = new Set(played);
  return sessionsOf(wide, toMs, { learned: (b) => inWindow.has(b) }).filter(
    (x) => x.learned_at !== null,
  );
};

/** A sitting as sittingAnchors reads it. */
const sittingOf = (tag, s) => ({
  player_tag: tag,
  startMs: Date.parse(s.started_at),
  upToMs: Date.parse(s.ended_at),
});

/** A ledger row the timeline tells as a moment of its own. */
const momentRow = (r) =>
  PLAYER_MOMENT_KINDS.includes(r.event_type) &&
  (r.event_type !== "badge_earned" || badgeItemWorthy(r));

/**
 * A player's badge moments of one day, told as one story per badge and one
 * for all their Mastery badges (the owner, 2026-11-17): a badge taken up
 * twice in a day is told once at its latest level, and a day of Mastery
 * rungs is one item ("Pip reached Mastery level 5 with 4 cards"), so one
 * busy player cannot flood a feed (one Trophy Road climb gave 74 badge
 * level-ups in a week).
 *
 * The day is the UTC day of the read that saw the level (a badge row is
 * never pinned to a battle). The story is read whole, whatever the
 * window holds of it: every told badge row of that player and day the
 * record had learned by the window's end, so two windows over one day
 * tell one story. Its id is its first row's, so a day of one badge keeps
 * the id that badge always had, and its revision is how many level-ups it
 * holds, so a story that grows is the same story at a higher revision.
 */
const BADGE_GROUP = Symbol("badge_group");
const dayOf = (r) => iso(r.occurred_at ?? r.window_end).slice(0, 10);
const badgeGroupKey = (r) =>
  `${r.player_tag}|${dayOf(r)}|${isMasteryBadge(r.payload?.name) ? "Mastery" : r.payload?.name}`;

async function tellBadges(db, rows, toMs) {
  const badges = rows.filter((r) => r.event_type === "badge_earned");
  if (badges.length === 0) return { rows, firstIds: new Map() };
  const days = new Map();
  for (const r of badges) days.set(`${r.player_tag}|${dayOf(r)}`, r);
  const pairs = [...days.values()];
  const { rows: raw } = await db.query(
    `select x.* from unnest($1::text[], $2::date[]) as t(p, d)
      cross join lateral (
        select ${PLAYER_EVENT_COLUMNS} from player_event e
         where e.player_tag = t.p and e.event_type = 'badge_earned'
           and e.window_end >= t.d::timestamp at time zone 'UTC'
           and e.window_end < (t.d + 1)::timestamp at time zone 'UTC'
           and coalesce(e.evidence_observed_at, e.window_end) < ${ts(toMs + 1)}
           and coalesce(e.occurred_at, e.window_end) < ${ts(toMs + 1)}
        offset 0) x
      order by x.event_id`,
    [pairs.map((r) => r.player_tag), pairs.map(dayOf)],
  );
  const whole = (await hydratePlayerEvents(db, raw)).filter(momentRow);
  const firstIds = await firstEventIds(db, "player_event", whole);
  const groups = new Map();
  for (const r of whole) {
    const key = badgeGroupKey(r);
    const g = groups.get(key) ?? new Map();
    // The same level-up written twice (a later poll re-emitting it) is
    // one: the read-time dedupe's origin.
    const origin = firstIds.get(String(r.event_id)) ?? String(r.event_id);
    if (!g.has(origin)) g.set(origin, r);
    groups.set(key, g);
  }
  const told = new Set();
  const out = [];
  for (const r of rows) {
    if (r.event_type !== "badge_earned") {
      out.push(r);
      continue;
    }
    const key = badgeGroupKey(r);
    if (told.has(key)) continue;
    told.add(key);
    const members = [...(groups.get(key)?.values() ?? [r])];
    // The story's latest row speaks for it; its member's name rides along
    // (the clan path reads it with the row).
    const latest = { ...members.at(-1), name: r.name };
    latest[BADGE_GROUP] = {
      rows: members,
      origin:
        firstIds.get(String(members[0].event_id)) ??
        String(members[0].event_id),
    };
    out.push(latest);
  }
  return { rows: out, firstIds };
}

/** How many badges a told story lists at most; `badge_count` says all. */
const BADGE_LIST_CAP = 10;

/** A told badge story's facts: its latest row's, and when it holds more
 *  than one level-up, the first level it rose from and, for more than one
 *  badge, each badge at its latest level, highest first. */
function badgeStoryFacts(r) {
  const group = r[BADGE_GROUP];
  const facts = decorate("badge_earned", r.payload, new Map());
  if (!group || group.rows.length < 2) return facts;
  const byBadge = new Map();
  const maxLevel = new Map();
  for (const m of group.rows) {
    const cur = byBadge.get(m.payload.name);
    byBadge.set(m.payload.name, {
      badge: m.payload.name,
      badge_label: badgeLabel(m.payload.name),
      level: m.payload.level ?? null,
      prior_level: cur ? cur.prior_level : (m.payload.prior_level ?? null),
    });
    maxLevel.set(m.payload.name, m.payload.max_level ?? null);
  }
  const badges = [...byBadge.values()].sort(
    (a, b) => (b.level ?? 0) - (a.level ?? 0) || a.badge.localeCompare(b.badge),
  );
  if (badges.length === 1) {
    const [one] = badges;
    return {
      ...facts,
      ...(one.prior_level !== null ? { prior_level: one.prior_level } : {}),
    };
  }
  // The top-level badge facts are the highest badge's own, every one of
  // them: never another row's prior or max level beside its name.
  const [top] = badges;
  const rest = { ...facts };
  delete rest.level;
  delete rest.prior_level;
  delete rest.max_level;
  return {
    ...rest,
    badge: top.badge,
    badge_label: top.badge_label,
    ...(top.level !== null ? { level: top.level } : {}),
    ...(top.prior_level !== null ? { prior_level: top.prior_level } : {}),
    ...(maxLevel.get(top.badge) !== null
      ? { max_level: maxLevel.get(top.badge) }
      : {}),
    badges: badges.slice(0, BADGE_LIST_CAP),
    badge_count: badges.length,
  };
}

/** A told badge story's id: its first row's, at the revision of how many
 *  level-ups it holds. Any other row's, as ledgerStory says it. */
const momentStory = (firstIds, r) => {
  const group = r[BADGE_GROUP];
  if (!group) return ledgerStory("player_event", firstIds, r);
  return {
    ...moment("player_event", group.origin),
    ...(group.rows.length > 1 ? { revision: group.rows.length } : {}),
  };
};

/** The arenas an entry names: the profile's at each end, and the ledger's
 *  arena moves. */
const arenaIdsOf = (before, after, ledger) => [
  ...(before && after && after.arena_id !== null && before.arena_id !== null
    ? [before.arena_id, after.arena_id]
    : []),
  ...ledger
    .filter((r) => r.event_type === "arena_changed")
    .flatMap((r) => [r.payload.from, r.payload.to]),
];

/** presenceOf's three statements, each once for every tag: the last
 *  battle by the window's end, the last before the window's first
 *  battle (players who played in it), and the last battle-log read. */
async function presenceBatch(db, tags, played, toMs) {
  const out = new Map(
    tags.map((t) => [
      t,
      { lastBattle: null, prior: null, daysSincePoll: null },
    ]),
  );
  for (const r of (await db.query(perTag(lastBattleSql("t.tag", toMs)), [tags]))
    .rows)
    out.get(r.batch_tag).lastBattle = r.last_battle ?? null;
  const firsts = tags.filter((t) => played.get(t).length > 0);
  if (firsts.length)
    for (const r of (
      await db.query(
        `select t.tag as batch_tag, x.t
           from unnest($1::text[], $2::bigint[]) with ordinality as t(tag, first_ms, ord)
           cross join lateral (
             select max(bp.battle_time) as t from battle_participant bp
              where bp.player_tag = t.tag
                and bp.battle_time < to_timestamp(t.first_ms / 1000.0)
             offset 0) x
          order by t.ord`,
        [
          firsts,
          firsts.map((t) =>
            String(Math.floor(played.get(t)[0].battle_time.getTime())),
          ),
        ],
      )
    ).rows)
      out.get(r.batch_tag).prior = r.t ?? null;
  for (const r of (
    await db.query(
      perTag(
        `select ${daysSincePollSql("t.tag", ts(toMs), ts(toMs + 1))} as days_since_poll`,
      ),
      [tags],
    )
  ).rows)
    out.get(r.batch_tag).daysSincePoll = r.days_since_poll ?? null;
  return out;
}

const lastBattleSql = (tagSql, toMs) =>
  `select max(bp.battle_time) as last_battle
     from battle_participant bp
    where bp.player_tag = ${tagSql} and bp.battle_time < ${ts(toMs + 1)}`;

/** A player's presence; `read` is their share of presenceBatch, or null
 *  to read alone. */
async function presenceOf(db, tag, played, fromMs, toMs, read = null) {
  const lastBattle = read
    ? read.lastBattle
    : ((await db.query(lastBattleSql("$1", toMs), [tag])).rows[0]
        ?.last_battle ?? null);
  const daysQuiet = lastBattle
    ? Math.floor((toMs - lastBattle.getTime()) / DAY_MS)
    : null;
  let returned = null;
  // Every return in the window (stage 3 of the stored Timeline,
  // 2026-11-24): a timely battle after a gap of RETURN_AFTER_DAYS since the
  // player's previous battle of any kind, so a 35-day build tells the
  // return a 7-day read tells. The first battle's is `returned`, as the
  // entry has always said it.
  const returns = [];
  const priorTo = async (ms) =>
    (
      await db.query(
        `select max(bp.battle_time) as t from battle_participant bp
          where bp.player_tag = $1 and bp.battle_time < ${ts(ms)}`,
        [tag],
      )
    ).rows[0]?.t;
  const gapTo = (ms, t) => (t ? Math.floor((ms - t.getTime()) / DAY_MS) : null);
  if (played.length > 0) {
    const firstIn = played[0].battle_time.getTime();
    const gap = gapTo(firstIn, read ? read.prior : await priorTo(firstIn));
    if (gap !== null && gap >= RETURN_AFTER_DAYS) {
      returned = { after_days: gap, at: iso(firstIn) };
      returns.push(returned);
    }
  }
  // A later battle is a return only when the timely battle before it is a
  // gap's length away (the previous battle of any kind is no earlier), so
  // only those few are asked. Inside a window of RETURN_AFTER_DAYS or less
  // on the occurred basis there are none.
  for (let i = 1; i < played.length; i++) {
    const atMs = played[i].battle_time.getTime();
    if (atMs - played[i - 1].battle_time.getTime() < RETURN_AFTER_DAYS * DAY_MS)
      continue;
    const gap = gapTo(atMs, await priorTo(atMs));
    if (gap !== null && gap >= RETURN_AFTER_DAYS)
      returns.push({ after_days: gap, at: iso(atMs) });
  }
  const daysSincePoll = read
    ? read.daysSincePoll
    : ((
        await db.query(
          // Null only when no read at or before the window's end exists (Gym
          // #119: a negative day count read as nonsense). The last battle-log
          // read at or before the window's end (Gym #163: poll_state holds only
          // the latest read, so a past window had read null whenever a later
          // poll existed), from poll_state and the stretches unread (0259:
          // receipts are kept 28 days).
          `select ${daysSincePollSql("$1", ts(toMs), ts(toMs + 1))} as days_since_poll`,
          [tag],
        )
      ).rows[0]?.days_since_poll ?? null);
  // A rung crossed inside the window is a moment with an instant.
  let rungCrossed = null;
  if (lastBattle) {
    const last = lastBattle.getTime();
    const rung = QUIET_RUNGS_DAYS.filter(
      (r) => (toMs - last) / DAY_MS >= r && (fromMs - last) / DAY_MS < r,
    ).pop();
    if (rung !== undefined && (daysSincePoll === null || daysSincePoll < rung))
      rungCrossed = { rung, at: iso(last + rung * DAY_MS) };
  }
  return {
    last_battle_at: iso(lastBattle),
    days_quiet: daysQuiet,
    days_since_poll: daysSincePoll,
    returned_after_days: returned?.after_days ?? null,
    returned,
    returns,
    rungCrossed,
  };
}

async function arenaNamesFor(db, ids) {
  const wanted = [...new Set(ids.filter((v) => typeof v === "number"))];
  if (wanted.length === 0) return new Map();
  const { rows } = await db.query(
    `select arena_id, name from arena where arena_id = any($1::int[])`,
    [wanted],
  );
  return new Map(rows.map((r) => [r.arena_id, r.name]));
}

function sectionOfKind(kind) {
  switch (kind) {
    case "badge_earned":
    case "legendary_badge_earned":
      return "badges";
    case "arena_changed":
    case "best_trophies_band":
      return "trophies";
    case "ranked_promotion":
    case "ranked_season_finished":
      return "ranked";
    case "collection_level_step":
    case "card_unlocked":
    case "card_form_unlocked":
    case "card_maxed":
    case "king_tower_leveled":
      return "collection";
    case "career_wins_step":
    case "challenge_best_run":
    case "twelve_win_run":
    case "deck_switched":
    case "card_first_win":
      return "battles";
    default:
      return "notables";
  }
}

function decorate(kind, payload, arenaNames) {
  // The badge's or card's own name under its own key, so it never shadows
  // the member's `name` on a clan timeline ("Lava Hound unlocked Lava
  // Hound", 2026-09-16).
  // badge_label is the badge as a player says it (badge-names.mjs);
  // badge stays the API's identifier, which players_profile serves.
  if (kind === "badge_earned" || kind === "legendary_badge_earned") {
    const { name, ...rest } = payload;
    return { badge: name, badge_label: badgeLabel(name), ...rest };
  }
  if (kind === "twelve_win_run") {
    const { name, ...rest } = payload;
    return {
      badge: name,
      badge_label: badgeLabel(name),
      challenge: TWELVE_WIN_BADGES[name] ?? null,
      ...rest,
    };
  }
  if (
    kind === "card_unlocked" ||
    kind === "card_form_unlocked" ||
    kind === "card_maxed" ||
    kind === "card_first_win"
  ) {
    const { name, ...rest } = payload;
    return { card: name, ...rest };
  }
  // A deck switch says its decks by label; the hashes stay server-side.
  if (kind === "deck_switched") {
    return Object.fromEntries(
      Object.entries(payload).filter(([k]) => !k.endsWith("deck_hash")),
    );
  }
  // A step recorded before the step rule (2026-09-18) carries no step:
  // said as null, so the key is always there and the note explains it
  // (Gym #121).
  if (kind === "collection_level_step")
    return { ...payload, step: payload?.step ?? null };
  if (kind === "arena_changed")
    return {
      ...payload,
      from_name: arenaNames.get(payload.from) ?? null,
      to_name: payload.to_name ?? arenaNames.get(payload.to) ?? null,
    };
  if (kind === "ranked_promotion")
    return {
      ...payload,
      from_name: leagueName(payload.from),
      to_name: leagueName(payload.to),
    };
  if (kind === "ranked_season_finished")
    return { ...payload, league_name: leagueName(payload.league) };
  return payload;
}

/** A record per mode group, busiest first, from battles already read: no
 *  further read, so it holds for everyone however little time is left. */
function modeRecordsOf(played) {
  const by = new Map();
  for (const b of played) {
    const mode = modeGroupOf(b.type, b.event_tag);
    const row = by.get(mode) ?? { mode, battles: 0, wins: 0, losses: 0 };
    row.battles += 1;
    if (b.outcome === "win") row.wins += 1;
    else if (b.outcome === "loss") row.losses += 1;
    by.set(mode, row);
  }
  return [...by.values()].sort((a, b) => b.battles - a.battles);
}

export async function buildPlayerEntry(
  db,
  {
    tag,
    relationship = null,
    nickname = null,
    fromMs,
    toMs,
    timezone = "UTC",
    perf = null,
    basis = "observed",
    modeRecords = false,
    // This player's share of a batch read (prefetchPlayers), or null to
    // read alone.
    prefetched = null,
    // battles.late_captures counted, or null (buildTimeline's lateCounts).
    lateCounts = true,
  },
) {
  const who = prefetched?.who ?? (await db.query(WHO_SQL("$1"), [tag])).rows;
  const name = who[0]?.name ?? null;

  const {
    rows: played,
    wide,
    late,
  } = await timed(perf, "player.battles", () =>
    playerBattles(
      db,
      tag,
      fromMs,
      toMs,
      basis,
      prefetched?.battles,
      lateCounts,
    ),
  );
  const byMode = {};
  let won = 0;
  let lost = 0;
  let drawn = 0;
  let threeCrowns = 0;
  for (const b of played) {
    const group = modeGroupOf(b.type, b.event_tag);
    byMode[group] = (byMode[group] ?? 0) + 1;
    if (b.outcome === "win") won += 1;
    else if (b.outcome === "loss") lost += 1;
    else drawn += 1;
    if (b.outcome === "win" && b.crowns === 3) threeCrowns += 1;
  }
  const trophyNet = played
    .filter((b) => modeGroupOf(b.type, b.event_tag) === "ladder")
    .reduce((s, b) => s + (b.trophy_change ?? 0), 0);
  // Whole sittings from the wider fetch, kept when the window holds one
  // of their battles; the counts above are the window's own.
  const sessions = await timed(perf, "player.sessions", () =>
    nameSessions(db, windowSessions(wide, played, toMs), prefetched?.named),
  );

  const before = prefetched
    ? prefetched.before
    : await timed(perf, "player.snapshot", () => snapshotAt(db, tag, fromMs));
  const after = prefetched
    ? prefetched.after
    : await timed(perf, "player.snapshot", () => snapshotAt(db, tag, toMs));
  const diff = (key) =>
    before && after && after[key] !== null && before[key] !== null
      ? {
          from: before[key],
          to: after[key],
          changed: after[key] !== before[key],
        }
      : null;
  const trophies = diff("trophies");
  const best = diff("best_trophies");
  const arena = diff("arena_id");
  const league = diff("league");
  const rating = diff("rating");
  const rank = diff("rank");
  const collectionLevel = diff("collection_level");
  const wins = diff("wins");

  const ledger =
    prefetched?.ledger ??
    (await timed(perf, "player.ledger", () =>
      playerLedger(db, tag, fromMs, toMs, basis),
    ));
  const ofKind = (k) => ledger.filter((r) => r.event_type === k);
  const arenaNames =
    prefetched?.arenaNames ??
    (await arenaNamesFor(db, arenaIdsOf(before, after, ledger)));

  const moves =
    prefetched?.moves ??
    (await db.query(clanMovesSql("$1", fromMs, toMs), [tag])).rows;
  const clanChanges = [];
  const moveStories = new Map();
  for (const m of moves) {
    if (m.join_id)
      moveStories.set(`joined/${m.clan_tag}/${iso(m.joined_observed_at)}`, {
        id: m.join_id,
        size: m.joined_size,
      });
    if (m.exit_id)
      moveStories.set(`left/${m.clan_tag}/${iso(m.left_observed_at)}`, {
        id: m.exit_id,
      });
    const j = m.joined_observed_at.getTime();
    // A baseline row is Elixir's first sight of the player in the clan,
    // not a join it saw (0207; ingest/roster.mjs): no moment.
    if (j > fromMs && j <= toMs && !m.baseline)
      clanChanges.push({
        kind: "joined",
        clan_tag: m.clan_tag,
        clan_name: m.clan_name,
        at: iso(m.joined_observed_at),
      });
    const l = m.left_observed_at?.getTime();
    if (l && l > fromMs && l <= toMs)
      clanChanges.push({
        kind: "left",
        clan_tag: m.clan_tag,
        clan_name: m.clan_name,
        role: m.role,
        at: iso(m.left_observed_at),
      });
  }
  clanChanges.sort((a, b) => a.at.localeCompare(b.at));
  const promotions =
    prefetched?.promotions ??
    (await playerPromotions(
      db,
      (await db.query(roleChangesSql("$1", fromMs, toMs, basis), [tag])).rows,
    ));
  const warWeeks =
    prefetched?.warWeeks ??
    (await db.query(warWeeksSql("$1", fromMs, toMs, basis), [tag])).rows;
  // The player's stored week_form readings the window learned (0311).
  const weekForms =
    prefetched?.weekForms ??
    (await db.query(weekFormsSql("$1", fromMs, toMs, basis), [tag])).rows;

  const presence = await timed(perf, "player.presence", () =>
    presenceOf(
      db,
      tag,
      timelyOf(played),
      fromMs,
      toMs,
      prefetched?.presence ?? null,
    ),
  );
  const warBattles = played.filter(
    (b) => modeGroupOf(b.type, b.event_tag) === "war",
  );

  const notables = [];
  if (best?.changed && crossed(best.from, best.to, BEST_TROPHIES_BAND))
    notables.push({ kind: "best_trophies_band", value: best.to });
  if (arena?.changed && arena.to > arena.from)
    notables.push({
      kind: "arena_promotion",
      from: arenaNames.get(arena.from) ?? null,
      to: arenaNames.get(arena.to) ?? null,
    });
  if (league?.changed && league.to > league.from)
    notables.push({ kind: "ranked_promotion", league: leagueName(league.to) });
  if (
    collectionLevel?.changed &&
    crossed(
      collectionLevel.from,
      collectionLevel.to,
      collectionLevelStep(collectionLevel.to),
    )
  )
    notables.push({ kind: "collection_level", value: collectionLevel.to });
  if (wins?.changed && crossed(wins.from, wins.to, CAREER_WINS_STEP))
    notables.push({ kind: "career_wins", value: wins.to });
  for (const r of ofKind("legendary_badge_earned"))
    notables.push({ kind: "legendary_badge", name: r.payload.name });
  const badgeUps = ofKind("badge_earned");
  if (badgeUps.length > 0)
    notables.push({
      kind: "badge_level",
      count: badgeUps.length,
      names: badgeUps.slice(0, 3).map((r) => r.payload.name),
    });
  for (const c of clanChanges)
    notables.push({ kind: `clan_${c.kind}`, clan_name: c.clan_name });
  if (presence.returned_after_days !== null)
    notables.push({
      kind: "returned",
      after_days: presence.returned_after_days,
    });

  const unlocked = ofKind("card_unlocked").map(
    (r) => r.payload.name ?? `card ${r.payload.card_id}`,
  );
  // A form as a player says it: "Evolution Valkyrie", "Hero Knight".
  const formsUnlocked = ofKind("card_form_unlocked").map((r) =>
    formLabel(r.payload),
  );

  const entry = {
    kind: "player_activity",
    subject_tag: tag,
    name,
    nickname,
    relationship,
    window: { from: iso(fromMs), to: iso(toMs) },
    summary: null,
    battles: {
      played: played.length,
      won,
      lost,
      drawn,
      three_crown_wins: threeCrowns,
      sessions: sessions.length,
      by_mode: byMode,
      ...(modeRecords ? { mode_records: modeRecordsOf(played) } : {}),
      trophy_net_ladder: trophyNet,
      late_captures: late,
    },
    // Only when the ladder moved (#376: a ranked player's
    // "14,000 -> 14,000" said nothing); ranked movement is `ranked`.
    trophies:
      trophies?.changed || best?.changed
        ? {
            from: trophies?.from ?? null,
            to: trophies?.to ?? null,
            best: best?.to ?? null,
            new_best: Boolean(best?.changed && best.to > best.from),
            as_of: iso(after?.observed_at),
          }
        : null,
    arena: arena?.changed
      ? {
          from: arenaNames.get(arena.from) ?? null,
          to: arenaNames.get(arena.to) ?? null,
          from_id: arena.from,
          to_id: arena.to,
        }
      : null,
    // The ranked ladder's own movement (#376): league, rating and rank
    // as the profile read them at each end, when any moved. A league
    // lower at the end may be the season's reset; these are the two
    // readings, not a demotion.
    ranked:
      league?.changed || rating?.changed || rank?.changed
        ? {
            from: leagueName(league?.from ?? null),
            to: leagueName(league?.to ?? null),
            league_changed: Boolean(league?.changed),
            rating: rating?.changed
              ? { from: rating.from, to: rating.to }
              : null,
            rank: rank?.changed ? { from: rank.from, to: rank.to } : null,
            as_of: iso(after?.observed_at),
          }
        : null,
    collection: {
      level: collectionLevel?.changed
        ? { from: collectionLevel.from, to: collectionLevel.to }
        : null,
      unlocked: capList(unlocked, STANDOUT_CAP),
      forms_unlocked: capList(formsUnlocked, STANDOUT_CAP),
      leveled: ofKind("card_leveled").length,
    },
    badges: {
      earned: badgeUps.length,
      legendary: ofKind("legendary_badge_earned").length,
      names: capList(
        [...ofKind("legendary_badge_earned"), ...badgeUps].map(
          (r) => r.payload.name,
        ),
        STANDOUT_CAP,
      ),
    },
    clan: {
      tag: who[0]?.clan_tag ?? null,
      name: who[0]?.clan_name ?? null,
      role: who[0]?.role ?? null,
      changes: clanChanges,
    },
    // The week's war battles only: which war DAY each fell on is not
    // served (Jamie 2026-09-25: a war day's rollover cannot be placed
    // reliably at Elixir's scale; war facts are weekly aggregates).
    war: { battles: warBattles.length },
    presence: {
      last_battle_at: presence.last_battle_at,
      days_quiet: presence.days_quiet,
      days_since_poll: presence.days_since_poll,
      returned_after_days: presence.returned_after_days,
    },
    notables,
  };
  entry.summary = summarizePlayer(entry, timezone);

  // What the timeline needs from this build, without a second read.
  const items = [];
  // The in-game name is the subject's name everywhere it is said; a
  // reader's nickname is theirs, a field of its own (DECISIONS:
  // nicknames are private; #374: the same member was "Sam" in one copy
  // and "Plum Heron" in the other, and the bot posted the nickname).
  const subject = {
    subject_tag: tag,
    subject_name: name,
    ...(nickname ? { nickname } : {}),
    subjects: [{ tag, kind: "player", name }],
  };
  const self = { player_tag: tag, name };
  const anchored =
    prefetched?.anchors ??
    (await timed(perf, "player.sittings", () =>
      sittingAnchors(
        db,
        sessions.map((s) => sittingOf(tag, s)),
      ),
    ));
  for (const [i, s] of sessions.entries())
    items.push({
      ...subject,
      at: s.started_at,
      observed_at: s.learned_at ?? s.started_at,
      kind: "battle_session",
      section: "battles",
      facts: { ...self, ...sessionFacts(s) },
      [SPARK]: s.spark,
      ...deckOf(s),
      [STORY]: sittingStory(tag, anchored[i], s.started_at),
      ...sessionEvidence(tag, anchored[i], s.ended_at, s.open),
    });
  const told =
    prefetched?.told ??
    (await timed(perf, "player.badges", () =>
      tellBadges(db, ledger.filter(momentRow), toMs),
    ));
  const momentRows = told.rows;
  const firstIds =
    prefetched?.firstIds ??
    (await timed(perf, "player.story_ids", () =>
      firstEventIds(db, "player_event", momentRows),
    ));
  const switchDeck = await switchDecks(db, momentRows);
  for (const r of momentRows)
    items.push({
      ...subject,
      ...switchDeck(r),
      at: iso(r.occurred_at ?? r.window_end),
      // When a poll saw it, which is what selects it into a window (Gym
      // #118); `at` is when it happened.
      observed_at: iso(r.evidence_observed_at ?? r.window_end),
      kind: r.event_type,
      section: sectionOfKind(r.event_type),
      facts: {
        ...self,
        ...(r[BADGE_GROUP]
          ? badgeStoryFacts(r)
          : decorate(r.event_type, r.payload, arenaNames)),
      },
      [STORY]: momentStory(firstIds, r),
      ...crossingEvidence(r, firstIds.get(String(r.event_id))),
    });
  for (const c of clanChanges) {
    const occasion = moveStories.get(`${c.kind}/${c.clan_tag}/${c.at}`);
    const kind = c.kind === "joined" ? "clan_joined" : "clan_left";
    items.push({
      ...subject,
      at: c.at,
      kind,
      section: "clan",
      subjects: [
        ...subject.subjects,
        { tag: c.clan_tag, kind: "clan", name: c.clan_name ?? null },
      ],
      facts: {
        ...self,
        ...c,
        ...(occasion?.size != null ? { roster_size_after: occasion.size } : {}),
      },
      [STORY]: occasion
        ? moment("clan_event", `lifecycle:${occasion.id}`)
        : moment(kind, tag, c.clan_tag, c.at),
    });
  }
  // A promotion is the player's news as well as the clan's (the owner,
  // 2026-11-17): the clan's item about them, the clan's story id, so a
  // reader who follows both reads it once. A demotion stays the clan's:
  // a step down is not a moment to put in front of a player's friends.
  for (const e of promotions.rows)
    items.push({
      ...subject,
      subjects: [
        ...subject.subjects,
        { tag: e.clan_tag, kind: "clan", name: e.clan_name ?? null },
      ],
      at: iso(e.occurred_at ?? e.window_end),
      kind: "member_role_changed",
      section: "roster",
      facts: e.payload,
      [STORY]: ledgerStory("clan_event", promotions.firstIds, e),
    });
  // The player's own war week, at its close (13.10.0): decks and points
  // for the week, as the clan's resolved week lists them.
  for (const w of warWeeks)
    items.push({
      ...subject,
      at: iso(w.occurred_at ?? w.window_end),
      observed_at: iso(w.window_end),
      kind: "war_week_played",
      section: "war",
      facts: {
        ...self,
        clan_tag: w.clan_tag,
        clan_name: w.clan_name ?? null,
        season_id: w.season_id,
        section_index: w.section_index,
        is_colosseum: Boolean(w.is_colosseum),
        decks_used: w.decks_used,
        points: w.points,
      },
      [STORY]: moment(
        "war_week_played",
        tag,
        w.clan_tag,
        w.season_id,
        w.section_index,
      ),
    });
  // A closed game week well above the four before it, in one mode
  // (15.3.0): Stats' "This week vs your last 4", said when it rose. Only
  // a rise: a step down is not put in front of friends, as a demotion is
  // not. The player's own timeline only, never a clan's.
  for (const row of weekForms) {
    const f = weekFormFacts(row);
    items.push({
      ...subject,
      at: f.week.to,
      observed_at: new Date(row.computed_at).toISOString(),
      kind: "week_form",
      section: "battles",
      facts: { ...self, ...f },
      [STORY]: moment("week_form", tag, f.week.from),
    });
  }
  // A return and a quiet crossing name the player, so the same one on a
  // clan's timeline (the member's) is the same story.
  for (const r of presence.returns)
    items.push({
      ...subject,
      at: r.at,
      kind: "returned",
      section: "presence",
      facts: { ...self, after_days: r.after_days },
      [STORY]: moment("returned", tag, r.at),
    });
  if (presence.rungCrossed)
    items.push({
      ...subject,
      at: presence.rungCrossed.at,
      kind: "quiet_crossed",
      section: "presence",
      [STORY]: moment(
        "quiet_crossed",
        tag,
        presence.rungCrossed.rung,
        presence.rungCrossed.at,
      ),
      // As of the crossing, not the window's end (Gym #119): quiet for
      // exactly the rung's days at `at`.
      facts: {
        ...self,
        rung: presence.rungCrossed.rung,
        days_quiet: presence.rungCrossed.rung,
        days_since_poll: presence.days_since_poll,
      },
    });
  return { entry, items };
}

/* ------------------------------------------------------------------ */
/* Clan entry                                                          */
/* ------------------------------------------------------------------ */

/** The battles an observed window learned that were played more than a
 *  day before it opened: late captures, all of them, found by when the
 *  record learned them (the created_at index) and asked their
 *  participants by key. Every other battle a window learned was played
 *  since a day before `from`, on the clan's own (clan_tag, battle_time)
 *  range. */
const learnedEarlierSql = (fromMs, toMs) =>
  `select b.battle_id from battle b
    where b.created_at >= ${ts(fromMs + 1)} and b.created_at < ${ts(toMs + 1)}
      and b.battle_time < b.created_at - interval '1 day'
      and b.battle_time < ${ts(fromMs - DAY_MS)}`;

/** The empty-path probe (3.18.0): did this window hold a battle of the
 *  clan's at all. Every battle is told at its played time however late
 *  the record learned it (2026-11-23), so an observed window counts what
 *  it learned in two parts that each read what they need: `recent`,
 *  played since a day before `from`, and `earlier`, played before that
 *  (late captures). Exported so {explain_timeline} can EXPLAIN the same
 *  statement the tool runs. */
export function clanLearnedQuery({ tag, fromMs, toMs, basis = "observed" }) {
  const occurred = basis === "occurred";
  // A battle learned in the window and played after from - 1 day is the
  // clan's own (clan_tag, battle_time) range, each row asking its battle
  // (primary key) when it was learned: a cost that grows with the clan's
  // battles, not the record's (joined, the planner hashed the window's
  // battles). One played earlier can be played at any time, so that count
  // walks the window's battles off the created_at index, but asks a
  // battle's participants (primary key) only for one played before the
  // window, which are few, and hands their ids (`earlier_ids`) to the
  // member battles and the most-active count, so a read walks the
  // window's learned battles once. The per-battle probe for every battle learned
  // in the window (2026-11-09) made a 30-day read 4.2 s (#649); before it,
  // a joined statement hashed the window and scanned battle_participant
  // whole for a big clan. LIMIT keeps each lateral a per-row probe the
  // planner cannot flatten.
  if (!occurred)
    return {
      text: `select (select count(distinct bp.battle_id)::int
                       from battle_participant bp
                      cross join lateral (
                        select 1 from battle b
                         where b.battle_id = bp.battle_id
                           and b.created_at >= ${ts(fromMs + 1)} and b.created_at < ${ts(toMs + 1)}
                         limit 1) learned
                      where bp.clan_tag = $1
                        and bp.battle_time >= ${ts(fromMs - DAY_MS)}
                        and bp.battle_time < ${ts(toMs + 1)}) as recent,
                    cardinality(e.ids) as earlier, e.ids as earlier_ids
               from (select coalesce(array_agg(x.battle_id order by x.battle_id), '{}'::text[]) as ids
                       from (${learnedEarlierSql(fromMs, toMs)}) x
                      cross join lateral (
                        select 1 from battle_participant bp
                         where bp.battle_id = x.battle_id and bp.clan_tag = $1
                         limit 1) in_clan) e`,
      values: [tag],
    };
  // Played in the window: the clan's own (clan_tag, battle_time) range.
  return {
    text: `select count(distinct bp.battle_id)::int as recent, 0 as earlier,
                  '{}'::text[] as earlier_ids
             from battle_participant bp
            where bp.battle_time >= ${ts(fromMs)} and bp.battle_time < ${ts(toMs + 1)}
              and bp.clan_tag = $1`,
    values: [tag],
  };
}

/** The member battle columns clanMemberBattlesQuery reads, `learned` and
 *  `played` aside. */
const CLAN_BATTLE_COLUMNS = `bp.player_tag, bp.battle_id, b.type, b.event_tag, b.game_mode_name, b.battle_time, b.created_at, bp.outcome, bp.trophy_change, bp.deck_hash,
                  bp.crowns, bp.starting_trophies, b.league_number, b.deck_selection,
                  o.crowns_against, o.mates, o.foes`;
/** Each row's battle by key, off battle_timeline_cover (0249): joined, the
 *  planner scanned battle whole for one clan's week (2026-11-13, the Clan
 *  landing budget test; a parallel sequential scan live, note
 *  2026-11-12). LIMIT keeps it a per-row probe; battle_id is the key, so
 *  the rows are the join's. Then the other participants by key
 *  (2026-11-16): the opposing crowns, and who stood on each side, one
 *  probe a battle. */
const CLAN_BATTLE_JOINS = `cross join lateral (
               select b.type, b.event_tag, b.game_mode_name, b.battle_time,
                      b.created_at, b.boat_battle_side, b.league_number,
                      b.deck_selection
                 from battle b where b.battle_id = bp.battle_id limit 1) b
             ${OTHERS_SQL}`;

/** The day-wide member battle fetch behind sessions and standouts: the
 *  statement an empty window used to pay for. `earlier` (an observed
 *  window's late captures: the battle ids clanLearnedQuery's probe found
 *  learned in it but played before it) adds those battles by key. */
export function clanMemberBattlesQuery({
  tag,
  fromMs,
  toMs,
  basis = "observed",
  earlier = false,
}) {
  // `learned` marks the rows this window narrates: learned in it
  // (observed), or played in it (occurred, as the record knows now),
  // however late the record learned them (2026-11-23). `played` marks what
  // an occurred read counts: played in [from, to), the clan report's own
  // count (A13). A boat defense is not the member's battle (0171), on
  // either basis.
  const occurred = basis === "occurred";
  const range = `select ${CLAN_BATTLE_COLUMNS},
                  (${
                    occurred
                      ? `bp.battle_time >= ${ts(fromMs + 1)}`
                      : `b.created_at >= ${ts(fromMs + 1)} and b.created_at < ${ts(toMs + 1)}`
                  }) as learned,
                  (bp.battle_time >= ${ts(fromMs)} and bp.battle_time < ${ts(toMs)}) as played
             from battle_participant bp
             ${CLAN_BATTLE_JOINS}
            where bp.clan_tag = $1
              and ${OWN_BATTLE_SQL}
              and bp.battle_time >= ${ts(fromMs - DAY_MS)} and bp.battle_time < ${ts(toMs + 1)}${
                occurred
                  ? ""
                  : `
              and b.created_at < ${ts(toMs + 1)}`
              }`;
  const before =
    !occurred && earlier
      ? `
           union all
           select ${CLAN_BATTLE_COLUMNS}, true as learned, false as played
             from unnest($2::text[]) as e(battle_id)
             cross join lateral (
               select bp.* from battle_participant bp
                where bp.battle_id = e.battle_id and bp.clan_tag = $1
                offset 0) bp
             ${CLAN_BATTLE_JOINS}
            where ${OWN_BATTLE_SQL}`
      : "";
  return {
    text: `${range}${before}
            order by player_tag, battle_time`,
    values: before ? [tag, earlier] : [tag],
  };
}

/** The window's most active members, counted per member first and only
 *  then named, each name by primary key (2026-11-13, #649): with the
 *  player join before the count the planner hashed the whole player
 *  table for a clan's few members. Rows and order are the joined
 *  statement's (every participant tag is a player row). Every battle
 *  counts however late it was learned; `earlier` (battle ids) as for
 *  clanMemberBattlesQuery. */
export function clanMostQuery({
  tag,
  fromMs,
  toMs,
  basis = "observed",
  earlier = false,
}) {
  const occurred = basis === "occurred";
  const before =
    !occurred && earlier
      ? `
                    union all
                    select bp.player_tag, bp.battle_id
                      from unnest($3::text[]) as e(battle_id)
                      cross join lateral (
                        select bp.player_tag, bp.battle_id from battle_participant bp
                         where bp.battle_id = e.battle_id and bp.clan_tag = $1
                         offset 0) bp`
      : "";
  return {
    text: `select m.player_tag, p.name, m.battles
             from (select x.player_tag, count(distinct x.battle_id)::int as battles
                     from (select bp.player_tag, bp.battle_id
                     from battle_participant bp
                     -- Each row's battle by key, as clanMemberBattlesQuery.
                     cross join lateral (
                       select b.battle_time, b.created_at from battle b
                        where b.battle_id = bp.battle_id limit 1) b
                    where bp.clan_tag = $1
                      and ${
                        occurred
                          ? `bp.battle_time >= ${ts(fromMs + 1)} and bp.battle_time < ${ts(toMs + 1)}`
                          : `bp.battle_time >= ${ts(fromMs - DAY_MS)} and bp.battle_time < ${ts(toMs + 1)}
                      and b.created_at >= ${ts(fromMs + 1)} and b.created_at < ${ts(toMs + 1)}`
                      }${before}) x
                    group by x.player_tag) m
             join lateral (select p.name from player p
                            where p.player_tag = m.player_tag offset 0) p on true
            order by m.battles desc, p.name nulls last limit $2`,
    values: before ? [tag, STANDOUT_CAP, earlier] : [tag, STANDOUT_CAP],
  };
}

export async function buildClanEntry(
  db,
  {
    tag,
    scope = "comprehensive",
    fromMs,
    toMs,
    timezone = "UTC",
    perf = null,
    memberTag = null,
    basis = "observed",
    // Whether the entry's activity says its late captures and the battles
    // learned after the window (late_captures, played_here_learned_later).
    // Off only for a read that serves no activity section (elixir_timeline
    // compact, or sections without activity): no sentence or item says
    // either count, so the answer is the same without them.
    lateCounts = true,
    // The clan's stored telling (stage 5 of the stored Timeline,
    // 2026-11-26; story-store.mjs): an occurred build over the span that
    // keeps every member moment (no MEMBER_MOMENTS_CAP), every standout
    // a crossing played or learned in the span, and on each item what a
    // window's build selects it by (SUPERSET). clanWindowItems cuts a
    // window from it.
    stored = false,
  },
) {
  const occurred = basis === "occurred";
  const { rows: clanRows } = await db.query(
    `select name from clan where clan_tag = $1`,
    [tag],
  );
  const name = clanRows[0]?.name ?? null;
  const comprehensive = scope === "comprehensive";

  const sizeAt = async (atMs) =>
    (
      await db.query(
        `select count(*)::int as n from clan_membership
          where clan_tag = $1 and joined_observed_at <= ${ts(atMs)}
            and (left_observed_at is null or left_observed_at > ${ts(atMs)})`,
        [tag],
      )
    ).rows[0].n;
  const sizeFrom = await timed(perf, "clan.size", () => sizeAt(fromMs));
  const sizeTo = await timed(perf, "clan.size", () => sizeAt(toMs));

  // Activity: battles played while in this clan, learned in the window,
  // with sessions per member computed from the same rows. The fetch reaches
  // a day back on battle_time regardless of when a row was learned so a
  // session that straddles windows is judged whole; `learned` marks the
  // rows this window admitted, and the activity counts use only those.
  // The empty path first (3.18.0): 95-99% of the
  // Discord agents' reads return nothing, and the day-wide member
  // battle scan below is most of an empty read's cost. One probe off
  // the battle created_at index says whether this window learned a
  // battle of the clan's at all; when it did not, the session, standout,
  // returned and most-active queries have nothing to find and are
  // skipped. Every battle is told at its played time however late the
  // record learned it (2026-11-23); the probe says, too, whether an
  // observed window learned battles played before it, and which
  // (`earlier_ids`): the member battles and the most-active count read
  // those by key, so a read walks the window's learned battles once.
  const { rows: learnedRows } = await timed(perf, "clan.learned", () =>
    db.query(clanLearnedQuery({ tag, fromMs, toMs, basis })),
  );
  const learnedRecent = learnedRows[0]?.recent ?? 0;
  const earlierIds = learnedRows[0]?.earlier_ids ?? [];
  const learnedEarlier = earlierIds.length > 0 ? earlierIds : false;
  const anyLearned = learnedRecent > 0 || earlierIds.length > 0;
  const { rows: allBattles } = anyLearned
    ? await timed(perf, "clan.member_battles", () =>
        db.query(
          clanMemberBattlesQuery({
            tag,
            fromMs,
            toMs,
            basis,
            earlier: learnedEarlier,
          }),
        ),
      )
    : { rows: [] };
  // The rest of each member's sittings this window selected at the
  // fetch's edge (a late capture's, mostly), as a player's read completes
  // its own (edgeSittings), in the clan's member rows.
  if (!occurred && allBattles.length) {
    const byMember = new Map();
    for (const r of allBattles)
      byMember.set(r.player_tag, [...(byMember.get(r.player_tag) ?? []), r]);
    const spans = [...byMember].flatMap(([p, rows]) =>
      edgeSittings(rows, (r) => r.learned, fromMs - DAY_MS).map((x) => ({
        p,
        ...x,
      })),
    );
    if (spans.length) {
      const more = await timed(perf, "clan.sitting_context", () =>
        sittingContext(db, spans, { fromMs, toMs, clanTag: tag }),
      );
      const have = new Set(
        allBattles.map((r) => `${r.player_tag}|${r.battle_id}`),
      );
      // The statement's order kept: members as it gave them, each
      // member's battles by play time.
      const rank = new Map();
      for (const r of allBattles)
        if (!rank.has(r.player_tag)) rank.set(r.player_tag, rank.size);
      const before = allBattles.length;
      for (const r of more.map(({ batch_tag: _t, ...x }) => x))
        if (!have.has(`${r.player_tag}|${r.battle_id}`)) {
          have.add(`${r.player_tag}|${r.battle_id}`);
          allBattles.push(r);
        }
      if (allBattles.length > before)
        allBattles.sort(
          (x, y) =>
            rank.get(x.player_tag) - rank.get(y.player_tag) ||
            x.battle_time.getTime() - y.battle_time.getTime(),
        );
    }
  }
  const memberBattles = allBattles.filter((r) =>
    occurred ? r.played : r.learned,
  );
  // The told battles the record learned a day or more after play.
  const lateCount = new Set(
    memberBattles.filter(isLateRow).map((r) => r.battle_id),
  ).size;
  const distinctBattles = new Set();
  const byMode = {};
  const byPlayer = new Map();
  for (const r of memberBattles) {
    if (!distinctBattles.has(r.battle_id)) {
      distinctBattles.add(r.battle_id);
      const g = modeGroupOf(r.type, r.event_tag);
      byMode[g] = (byMode[g] ?? 0) + 1;
    }
    if (!byPlayer.has(r.player_tag)) byPlayer.set(r.player_tag, []);
    byPlayer.get(r.player_tag).push(r);
  }
  let sessionsTotal = 0;
  for (const rows of byPlayer.values())
    sessionsTotal += sessionsOf(rows, toMs).length;
  // One member's sessions as items when the reader asked about that
  // member (Gym #258): a clan feed carries only standout sessions, so a
  // member who played two ordinary games read 0 items.
  // Sessions of two or more battles, as a player's own timeline serves
  // them (Gym #265: single battles were served).
  // Whole sittings, from the day-wide fetch the standouts read, kept
  // when this window learned one of their battles (Gym #270: hourly
  // reads cut one sitting into per-window pieces).
  const memberSessions = memberTag
    ? sessionsOf(
        allBattles.filter((r) => r.player_tag === memberTag),
        toMs,
        { learned: (b) => b.learned },
      ).filter((x) => x.battles >= 2 && x.learned_at !== null)
    : [];
  await nameSessions(db, memberSessions);
  // Session standouts: every member's sessions over the wider fetch, kept
  // when a rung was crossed by a battle this window learned. Named below,
  // once the roster query has the names.
  const byPlayerAll = new Map();
  for (const r of allBattles) {
    if (!byPlayerAll.has(r.player_tag)) byPlayerAll.set(r.player_tag, []);
    byPlayerAll.get(r.player_tag).push(r);
  }
  const standoutSessions = [];
  // Stored, a crossing learned in the span counts too: an observed window
  // inside the span tells a crossing played before it and learned in it.
  const standoutLearned = stored
    ? (b) => b.learned || b.created_at?.getTime() > fromMs
    : (b) => b.learned;
  for (const [playerTag, rows] of byPlayerAll)
    for (const sess of sessionsOf(rows, toMs, { learned: standoutLearned }))
      if (sess.newly.length)
        standoutSessions.push({ player_tag: playerTag, ...sess });
  await timed(perf, "clan.sessions", () => nameSessions(db, standoutSessions));

  // Roster moves and war resolutions from the subject ledger, named.
  const { rows: ledgerRows } = await timed(perf, "clan.ledger", () =>
    db.query(
      `select ${CLAN_EVENT_COLUMNS} from clan_event
      where clan_tag = $1
        and ${ledgerWindowSql("", fromMs, toMs, basis, (a) => `${a}window_end`)}
      order by event_id`,
      [tag],
    ),
  );
  const ledger = await hydrateClanEvents(db, ledgerRows);
  // Rows written before 3.0.0 name the leaver by tag only; the player
  // table still knows the name.
  const unnamed = ledger
    .filter((e) => e.event_type === "member_left" && !e.payload?.name)
    .map((e) => e.payload?.player_tag)
    .filter(Boolean);
  const { rows: namedRows } = unnamed.length
    ? await db.query(
        `select player_tag, name from player where player_tag = any($1::text[])`,
        [unnamed],
      )
    : { rows: [] };
  const nameOf = new Map(namedRows.map((r) => [r.player_tag, r.name]));
  for (const e of ledger)
    if (e.event_type === "member_left" && e.payload && !e.payload.name)
      e.payload = {
        ...e.payload,
        name: nameOf.get(e.payload.player_tag) ?? null,
      };
  const joined = [];
  const left = [];
  const roleChanges = [];
  const resolved = [];
  for (const e of ledger) {
    const p = e.payload ?? {};
    const at = iso(e.occurred_at ?? e.window_end);
    if (e.event_type === "member_joined")
      joined.push({
        tag: p.player_tag,
        name: p.name ?? null,
        role: p.role ?? null,
        at,
      });
    else if (e.event_type === "member_left")
      left.push({
        tag: p.player_tag,
        name: p.name ?? null,
        role: p.role_at_departure ?? null,
        at,
      });
    else if (e.event_type === "role_changed")
      roleChanges.push({
        tag: p.player_tag,
        name: p.name ?? null,
        from: p.role_before ?? null,
        to: p.role_after ?? null,
        direction: p.direction ?? null,
        at,
      });
    else if (e.event_type === "week_resolved")
      resolved.push({
        season_id: p.season_id,
        week: (p.section_index ?? 0) + 1,
        is_colosseum: Boolean(p.is_colosseum),
        finished_at: at,
        fame: p.fame ?? null,
        rank: p.rank ?? null,
        trophy_change: p.trophy_change ?? null,
      });
  }
  const bounced = joined.filter((j) =>
    left.some((l) => l.tag === j.tag),
  ).length;
  // A resolved week's members as the race recorded them (#375): each
  // member's decks used and points for the WEEK (war facts are weekly
  // aggregates; points are the race's per-member points, not fame).
  const weekKey = (x) => `${x?.season_id}|${x?.section_index}`;
  const resolvedWeeks = ledger.filter(
    (e) => e.event_type === "week_resolved" && e.payload,
  );
  const weekMembers = new Map();
  if (resolvedWeeks.length) {
    const { rows: wm } = await timed(perf, "clan.week_members", () =>
      db.query(
        `select wp.season_id, wp.section_index, wp.player_tag, p.name,
                wp.decks_used, wp.points
           from war_participation wp
           join player p on p.player_tag = wp.player_tag
           join unnest($2::int[], $3::int[]) as w(season_id, section_index)
             on w.season_id = wp.season_id and w.section_index = wp.section_index
          where wp.clan_tag = $1
          order by wp.points desc, wp.decks_used desc, p.name nulls last, wp.player_tag`,
        [
          tag,
          resolvedWeeks.map((e) => e.payload.season_id),
          resolvedWeeks.map((e) => e.payload.section_index),
        ],
      ),
    );
    for (const r of wm) {
      const k = weekKey(r);
      if (!weekMembers.has(k)) weekMembers.set(k, []);
      weekMembers.get(k).push({
        player_tag: r.player_tag,
        name: r.name,
        decks_used: r.decks_used,
        points: r.points,
      });
    }
  }

  // War: the week the window ENDS in (Gym #166: a past window had
  // served the current week's race under the past day's label), or the
  // latest recorded week before it; the period from the calendar.
  let war = null;
  const p = await periodAt(db, toMs);
  const { rows: wk } = await db.query(
    `select season_id, section_index, is_colosseum, finished_observed_at, closed_at
       from war_week where clan_tag = $1
        and ($2::int is null or (season_id, section_index) <= ($2::int, $3::int))
      order by season_id desc, section_index desc limit 1`,
    [tag, p?.warSeasonId ?? null, p?.sectionIndex ?? null],
  );
  const sameWeek =
    p &&
    wk[0] &&
    wk[0].season_id === p.warSeasonId &&
    wk[0].section_index === p.sectionIndex;
  if (wk[0]) {
    const { rows: ours } = await db.query(
      `select fame, rank, trophy_change, finish_time from war_week_clan
        where clan_tag = $1 and participant_clan_tag = $1
          and season_id = $2 and section_index = $3`,
      [tag, wk[0].season_id, wk[0].section_index],
    );
    const { rows: standing } = await db.query(
      `select count(*)::int + 1 as place from war_week_clan
        where clan_tag = $1 and season_id = $2 and section_index = $3
          and participant_clan_tag <> $1 and fame > $4`,
      [tag, wk[0].season_id, wk[0].section_index, ours[0]?.fame ?? 0],
    );
    // A window that ends before the week's race closed reads the race as
    // it stood at `to` (Gym #213: 09-12..09-15 served the week's final
    // 10,146 and a finish 5 days after `to`, where the clan stood at
    // 3,435): the banked fame and place at the last war day closed by
    // then, and no finish.
    const finishedAt = finishInstant(ours[0]?.finish_time);
    // The finish instant decides when the record has one; otherwise the
    // API's own close stamp (war_week.closed_at, exact), and only then
    // when the log was seen closing, which can lag the close by a day
    // (the gate's 213.3: finished 09:38, seen the next day).
    const closedMs = finishedAt
      ? Date.parse(finishedAt)
      : (wk[0].closed_at?.getTime() ?? null);
    const closedAfterTo =
      closedMs !== null
        ? closedMs > toMs
        : Boolean(
            wk[0].finished_observed_at &&
            wk[0].finished_observed_at.getTime() > toMs &&
            toMs < Date.now() - 3_600_000,
          );
    let asOf = null;
    if (closedAfterTo) {
      const { rows: day } = await db.query(
        `select l.progress_start, l.progress_earned, l.progress_from_defenses,
                l.progress_end, l.end_of_day_rank
           from war_period_log l
           join war_period wp on wp.war_season_id = l.season_id and wp.period_index = l.period_index
          where l.clan_tag = $1 and l.participant_clan_tag = $1
            and l.season_id = $2 and l.section_index = $3
            and wp.ends_at < ${ts(toMs + 1)}
          order by l.period_index desc limit 1`,
        [tag, wk[0].season_id, wk[0].section_index],
      );
      const r = day[0];
      const parts = r
        ? [r.progress_start, r.progress_earned, r.progress_from_defenses]
        : [];
      // No day closed by `to` in the record (a Colosseum week has no boat
      // log, or the first war day was still open): unknown, never 0 (Gym
      // #249: the Colosseum read 0 against a final of 38,700).
      asOf = {
        fame: !r
          ? null
          : parts.every(Number.isInteger) &&
              r.progress_end === 10000 &&
              parts.reduce((a, b) => a + b, 0) > 10000
            ? parts.reduce((a, b) => a + b, 0)
            : r.progress_end,
        place:
          r && Number.isInteger(r.end_of_day_rank) && r.end_of_day_rank >= 0
            ? r.end_of_day_rank + 1
            : null,
      };
    }
    // The day is the calendar's at the window's end, always; the race's
    // facts are that week's record, and null when the record holds no
    // race for it - never another week's under this day's label (#166).
    war = {
      season_id: sameWeek || !p ? wk[0].season_id : p.warSeasonId,
      week: (sameWeek || !p ? wk[0].section_index : p.sectionIndex) + 1,
      is_colosseum: sameWeek || !p ? wk[0].is_colosseum : null,
      day_kind: null,
      war_day: null,
      fame: !(sameWeek || !p)
        ? null
        : asOf
          ? asOf.fame
          : (ours[0]?.fame ?? null),
      place_of_five: !(sameWeek || !p)
        ? null
        : asOf
          ? asOf.place
          : (standing[0]?.place ?? null),
      race_finished_at: sameWeek || !p ? (asOf ? null : finishedAt) : null,
      ...(asOf ? { as_of_window_end: true } : {}),
      decks: null,
      resolved,
    };
    if (p) {
      war.day_kind = p.kind;
      war.war_day = p.warDay ?? null;
      // A training day of the week in progress: no race day has run, so
      // there is no fame or place yet (Gym #266: it read fame 0, place 1
      // of 5, where war_current ranks every clan null).
      // The same until the week's first war day closes (Gym #319: an open
      // war day 1 read "0 fame, place 1 of 5" where every clan is 0 and
      // unranked; a past window in that state already served null).
      if (sameWeek && (!p.warDay || p.warDay === 1) && !finishedAt && !asOf) {
        war.fame = null;
        war.place_of_five = null;
      }
    }
    // One reading of the clock for the gate and the tally's as_of (11.8.0
    // dropped this declaration and left as_of naming it: every war-day
    // timeline threw from 2026-10-15).
    const nowMs = Date.now();
    if (
      warDeckTallyOpen({
        period: p,
        sameWeek,
        finishedAt,
        toMs,
        nowMs,
      })
    ) {
      if (p.warDay) {
        // The game's own counter, as war_current.decks_today reads it
        // (9.1.2, Jamie 2026-09-25): no longer raised to war battles
        // placed on the policy day, which was the per-day attribution
        // the weekly decision retired.
        const { rows: decks } = await db.query(
          `with merged as (
             select wp.player_tag,
                    least(coalesce(t.decks_used_today, 0), 4) as d
               from war_participation wp
               left join war_attendance_day t
                 on t.clan_tag = wp.clan_tag and t.season_id = wp.season_id
                and t.section_index = wp.section_index and t.war_day = $4
                and t.player_tag = wp.player_tag
              where wp.clan_tag = $1 and wp.season_id = $2 and wp.section_index = $3
                and exists (select 1 from clan_membership cm
                             where cm.clan_tag = wp.clan_tag and cm.player_tag = wp.player_tag
                               and cm.left_observed_at is null))
           select count(*) filter (where d = 0)::int as untouched,
                  count(*) filter (where d between 1 and 3)::int as partial,
                  count(*) filter (where d = 4)::int as finished,
                  count(*)::int as participants
             from merged`,
          [tag, wk[0].season_id, wk[0].section_index, p.warDay],
        );
        if (decks[0].participants > 0)
          war.decks = { as_of: iso(Math.min(toMs, nowMs)), ...decks[0] };
      }
    }
  }

  // Presence: rung crossings inside the window, returns, never recorded.
  const { rows: members } = await timed(perf, "clan.members", () =>
    db.query(
      `with membership as materialized (
         select player_tag, role, joined_observed_at, left_observed_at
           from clan_membership
          where clan_tag = $1 and joined_observed_at < ${ts(toMs + 1)})
       select distinct on (cm.player_tag) cm.player_tag, p.name, cm.role,
            (select jsonb_agg(jsonb_build_object('from', m.joined_observed_at, 'to', m.left_observed_at, 'role', m.role))
               from membership m where m.player_tag = cm.player_tag) as membership,
            (select max(bp.battle_time) from battle_participant bp
              where bp.player_tag = cm.player_tag and bp.battle_time < ${ts(toMs + 1)}) as last_battle,
            ${daysSincePollSql("cm.player_tag", ts(toMs), ts(toMs + 1))}
              as days_since_poll
       from membership cm
       join player p on p.player_tag = cm.player_tag
       order by cm.player_tag, cm.joined_observed_at desc`,
      [tag],
    ),
  );
  // Quiet and never-recorded summaries use membership at the window's end.
  // Moments use their own time; keep older tenures too, because a return
  // played before `from` may only be learned inside this window.
  const tenureAt = (m, at) =>
    m.membership.find(
      (period) =>
        Date.parse(period.from) <= at &&
        (period.to === null || Date.parse(period.to) > at),
    );
  const memberAt = (m, at) => Boolean(tenureAt(m, at));
  const quietCrossed = [];
  let neverRecorded = 0;
  for (const m of members) {
    if (!memberAt(m, toMs)) continue;
    if (!m.last_battle) {
      neverRecorded += 1;
      continue;
    }
    const last = m.last_battle.getTime();
    const rung = QUIET_RUNGS_DAYS.filter(
      (r) => (toMs - last) / DAY_MS >= r && (fromMs - last) / DAY_MS < r,
    ).pop();
    if (
      rung !== undefined &&
      (m.days_since_poll === null || m.days_since_poll < rung)
    )
      quietCrossed.push({
        tag: m.player_tag,
        name: m.name,
        role: m.role,
        days_quiet: Math.floor((toMs - last) / DAY_MS),
        days_since_poll: m.days_since_poll,
        rung,
        at: iso(last + rung * DAY_MS),
      });
  }
  quietCrossed.sort((a, b) => b.days_quiet - a.days_quiet);
  // Every crossing the window holds, for the items (Gym #247): from each
  // member's battle gaps, not the last battle as of `to`, so a member who
  // crossed five quiet days and then played again, or crossed ten, keeps
  // the crossing the window saw. The entry's quiet_crossed stays the
  // window-end state.
  const crossings = [];
  const returns = [];
  if (comprehensive && members.length) {
    const maxRung = QUIET_RUNGS_DAYS.at(-1);
    const { rows: times } = await timed(perf, "clan.quiet_gaps", () =>
      db.query(
        // Per member, on each one's (player_tag, battle_time) index
        // (perTag's form): a player_tag = any($1) batch is never planned
        // on this database again (2026-11-12).
        `select * from (
           select m.tag as player_tag, g.battle_time, g.learned_at
             from unnest($1::text[]) as m(tag)
             cross join lateral (
               select bp.battle_time,
                      (select b.created_at from battle b where b.battle_id = bp.battle_id) as learned_at
                 from battle_participant bp
                where bp.player_tag = m.tag
                  and bp.battle_time > ${ts(fromMs - maxRung * DAY_MS)}
                  and bp.battle_time < ${ts(toMs + 1)}
               offset 0) g
           union all
           -- Each member's last battle before that, so a return after a
           -- longer absence has the gap's start.
           select m.tag, lb.battle_time, null
             from unnest($1::text[]) as m(tag)
             join lateral (
               select bp.battle_time from battle_participant bp
                where bp.player_tag = m.tag
                  and bp.battle_time <= ${ts(fromMs - maxRung * DAY_MS)}
                order by bp.battle_time desc limit 1) lb on true
         ) t order by player_tag, battle_time`,
        [members.map((m) => m.player_tag)],
      ),
    );
    const byTag = new Map();
    const learnedAt = new Map();
    for (const r of times) {
      if (!byTag.has(r.player_tag)) byTag.set(r.player_tag, []);
      byTag.get(r.player_tag).push(r.battle_time.getTime());
      learnedAt.set(
        `${r.player_tag}|${r.battle_time.getTime()}`,
        r.learned_at?.getTime() ?? null,
      );
    }
    for (const m of members) {
      const t = byTag.get(m.player_tag) ?? [];
      // Gaps start at each battle; the last one runs to `to`.
      for (let i = 0; i < t.length; i += 1) {
        const start = t[i];
        const end = i + 1 < t.length ? t[i + 1] : toMs;
        const open = i + 1 === t.length;
        // A return is the battle that closes a long gap, observed when
        // the record learned it (Gym #272: a return whose absence began
        // inside the window was missed).
        const learnedMs = open
          ? null
          : occurred
            ? end
            : learnedAt.get(`${m.player_tag}|${end}`);
        // Never from a late capture (timelyOf): the gap before a log read
        // late may be battles the record never saw.
        const closedLate =
          !open &&
          (learnedAt.get(`${m.player_tag}|${end}`) ?? end) - end >= DAY_MS;
        if (
          !open &&
          !closedLate &&
          memberAt(m, end) &&
          end - start >= RETURN_AFTER_DAYS * DAY_MS &&
          (learnedMs ?? end) > fromMs &&
          (learnedMs ?? end) <= toMs
        )
          returns.push({
            tag: m.player_tag,
            name: m.name,
            after_days: Math.floor((end - start) / DAY_MS),
            at: iso(end),
            observed_at: iso(learnedMs ?? end),
            learned_at: iso(learnedAt.get(`${m.player_tag}|${end}`) ?? end),
          });
        for (const rung of QUIET_RUNGS_DAYS) {
          const atMs = start + rung * DAY_MS;
          // (from, to]: an open gap ends AT `to`, so a crossing there is
          // in this window (Gym #318: it was in neither window and paging
          // lost it); a closed gap ends at the battle that ended it.
          if (
            !memberAt(m, atMs) ||
            atMs <= fromMs ||
            atMs > toMs ||
            (open ? atMs > end : atMs >= end)
          )
            continue;
          // Never while the silence is ours (the gap still open and the
          // record not polling the member).
          // days_since_poll is today's, so it speaks only for a window
          // ending near now (a past window's crossings are the record's:
          // the older-items read lost two, Gym #274).
          if (
            open &&
            toMs >= Date.now() - DAY_MS &&
            m.days_since_poll !== null &&
            m.days_since_poll >= rung
          )
            continue;
          crossings.push({
            tag: m.player_tag,
            name: m.name,
            role: tenureAt(m, atMs).role,
            rung,
            // The member's poll lag rides along, as on every crossing (#163).
            days_since_poll: m.days_since_poll,
            at: iso(atMs),
          });
        }
      }
    }
  }
  const memberName = new Map(members.map((m) => [m.player_tag, m.name]));
  // Strongest crossing first: the highest rung index, then trophies moved.
  const strength = (sess) =>
    Math.max(
      ...sess.crossed.map((label) => {
        const [key, rung] = label.split(">=");
        return SESSION_RUNGS[key].indexOf(Number(rung));
      }),
    );
  standoutSessions.sort(
    (a, b) =>
      strength(b) - strength(a) ||
      Math.abs(b.trophy_net) - Math.abs(a.trophy_net),
  );
  const sessionStandouts = standoutSessions.map((sess) => ({
    tag: sess.player_tag,
    name: memberName.get(sess.player_tag) ?? null,
    ...sessionFacts(sess),
    crossed: sess.crossed,
    crossings: sess.crossings,
  }));
  // Returns come from the battle gaps below (Gym #272), which also see
  // a return whose absence began inside the window.
  // Standouts, bounded and named.
  const { rows: most } = !anyLearned
    ? { rows: [] }
    : await timed(perf, "clan.most", () =>
        db.query(
          clanMostQuery({
            tag,
            fromMs,
            toMs,
            basis,
            earlier: learnedEarlier,
          }),
        ),
      );
  // Member moments from the ledger: named, bounded.
  const { rows: momentRows } = await timed(perf, "clan.moments", () =>
    db.query(
      `select ${PLAYER_EVENT_COLUMNS.replaceAll(/(^|, )/g, "$1pe.")}, p.name
       from player_event pe
       join clan_membership cm on cm.player_tag = pe.player_tag
        and cm.clan_tag = $1 and cm.left_observed_at is null
       join player p on p.player_tag = pe.player_tag
      where pe.event_type = any($2::text[])
        and ${ledgerWindowSql("pe", fromMs, toMs, basis)}
      order by pe.event_id`,
      [tag, CLAN_MEMBER_MOMENT_KINDS],
    ),
  );
  // The same moment written twice in the ledger is one moment in the
  // entry too, as in the items (Gym #250: "Azure Beaver -> Master 2"
  // twice in the standouts and the summary while the items said it once).
  const moments = (await hydratePlayerEvents(db, momentRows))
    .filter((m) => ledgerInWindow(m, fromMs, toMs, basis))
    .filter(
      ((seen) => (m) => {
        const key = `${m.player_tag}|${m.event_type}|${JSON.stringify(m.payload ?? null)}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })(new Set()),
    );
  const arenaNames = await arenaNamesFor(
    db,
    moments
      .filter((m) => m.event_type === "arena_changed")
      .flatMap((m) => [m.payload.from, m.payload.to]),
  );
  const pick = (kind, map) =>
    moments
      .filter((m) => m.event_type === kind)
      .map((m) => ({ tag: m.player_tag, name: m.name, ...map(m.payload) }));
  const newBests = pick("best_trophies_band", (p) => ({ best: p.best }));
  newBests.sort((x, y) => y.best - x.best);
  const arenaPromotions = pick("arena_changed", (p) => ({
    arena: p.to_name ?? arenaNames.get(p.to) ?? null,
    ...(p.promoted_by
      ? {
          over:
            p.promoted_by.opponent?.name ??
            p.promoted_by.opponent?.player_tag ??
            null,
          score: `${p.promoted_by.crowns}-${p.promoted_by.crowns_against}`,
        }
      : {}),
  }));
  const rankedPromotions = pick("ranked_promotion", (p) => ({
    league: leagueName(p.to),
    ...(p.promoted_by
      ? {
          over:
            p.promoted_by.opponent?.name ??
            p.promoted_by.opponent?.player_tag ??
            null,
          score: `${p.promoted_by.crowns}-${p.promoted_by.crowns_against}`,
        }
      : {}),
  }));
  const collectionSteps = pick("collection_level_step", (p) => ({
    level: p.level,
  }));
  const badgeCounts = new Map();
  for (const m of moments) {
    if (
      m.event_type !== "badge_earned" &&
      m.event_type !== "legendary_badge_earned"
    )
      continue;
    const cur = badgeCounts.get(m.player_tag) ?? {
      tag: m.player_tag,
      name: m.name,
      count: 0,
      names: [],
    };
    cur.count += 1;
    if (cur.names.length < 3) cur.names.push(m.payload.name);
    badgeCounts.set(m.player_tag, cur);
  }
  const badges = [...badgeCounts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, STANDOUT_CAP);

  const { rows: don } = await timed(perf, "clan.donations", () =>
    db.query(
      // The members AT the window's end (Gym #216: a past week summed
      // today's roster, 8,977 where the week's 47 members gave 9,094; the
      // 117 was a member who left three days after the week closed).
      `with m as (select distinct player_tag from clan_membership
                 where clan_tag = $1 and joined_observed_at < ${ts(toMs + 1)}
                   and (left_observed_at is null or left_observed_at > ${ts(toMs)})),
     -- The week's donations are the highest counter value seen in its
     -- game days (Monday 10:00Z on; Jamie, 2026-09-23), not the latest
     -- read, which after the weekly reset is the new week's.
     latest as (select s.player_tag, max(s.donations)::int as donations
                  from player_snapshot_daily s join m on m.player_tag = s.player_tag
                 where s.observed_at < ${ts(toMs + 1)}
                   -- The game week the window ends in, read from its last
                   -- instant before to: a window ending on the Monday 10:00Z
                   -- boundary is the week that just closed (Gym #165).
                   and s.snapshot_date >= date_trunc('week', game_day(${ts(toMs - 1)}))::date
                   and s.snapshot_kind in ('daily', 'pre_reset')
                 group by s.player_tag)
     select coalesce(sum(latest.donations), 0)::int as total,
            count(*)::int as counted,
            -- The top giver named by key: joined, the planner could hash
            -- the whole player table for one name (2026-11-13).
            (select json_build_object('tag', l.player_tag,
                      'name', (select p.name from player p where p.player_tag = l.player_tag),
                      'given', l.donations)
               from latest l
              -- OFFSET 0 keeps the check a probe by key per row: pulled up
              -- into a semi-join, the planner could hash the whole player
              -- table, and which it chose moved with the table's stats
              -- (clan-landing-budget flaked on it, 2026-11-13).
              where exists (select 1 from player p
                             where p.player_tag = l.player_tag offset 0)
              order by l.donations desc nulls last limit 1) as leader
       from latest`,
      [tag],
    ),
  );

  // Battles PLAYED in the window that the record learned only after it
  // (a history backfill, a late poll): activity counts what the window
  // learned, so a backfilled week read "0 battles by 0 of 48 members"
  // where clans_standings, which counts by play time, had 3,547 (Gym #248).
  const { rows: laterRows } =
    comprehensive && !occurred && lateCounts
      ? await timed(perf, "clan.learned_later", () =>
          db.query(
            `select count(distinct b.battle_id)::int as n
             from battle_participant bp join battle b on b.battle_id = bp.battle_id
            where bp.clan_tag = $1
              and bp.battle_time >= ${ts(fromMs + 1)} and bp.battle_time < ${ts(toMs + 1)}
              and b.created_at >= ${ts(toMs + 1)}`,
            [tag],
          ),
        )
      : { rows: [] };
  const learnedLater = lateCounts ? (laterRows[0]?.n ?? 0) : null;
  const entry = {
    kind: "clan_activity",
    subject_tag: tag,
    name,
    scope,
    window: { from: iso(fromMs), to: iso(toMs) },
    summary: null,
    activity: comprehensive
      ? {
          battles: distinctBattles.size,
          members_active: byPlayer.size,
          members_total: sizeTo,
          sessions: sessionsTotal,
          by_mode: byMode,
          late_captures: lateCounts || occurred ? lateCount : null,
          played_here_learned_later: learnedLater,
          // Counted above because the record learned them here, though
          // they were played before the window opened (Gym #259: 39
          // battles said, 33 played in the window), late captures too.
          learned_here_played_before: memberBattles.filter(
            (r) => r.battle_time.getTime() <= fromMs,
          ).length,
          // What the counts select by: battles the record learned in the
          // window, or battles played in it (an occurred read).
          basis: occurred ? "played" : "recorded",
        }
      : {
          battles: null,
          members_active: null,
          members_total: sizeTo,
          sessions: null,
          by_mode: null,
          late_captures: null,
          basis:
            "activity scope records roster and war only; member battles are not recorded for this clan",
        },
    // Newest first, like the timeline they sit beside (Jamie,
    // 2026-09-23): the ledger reads oldest first, and a busy week keeps
    // its latest twenty.
    roster: {
      joined: capList([...joined].reverse()),
      left: capList([...left].reverse()),
      role_changes: capList([...roleChanges].reverse()),
      bounced,
      size: { from: sizeFrom, to: sizeTo },
    },
    war,
    presence: comprehensive
      ? {
          quiet_crossed: capList(quietCrossed.map(({ at: _at, ...r }) => r)),
          // Every return the window's battle gaps hold, as the items say
          // (Gym #272: a return whose absence began inside the window was
          // missing from the entry). Newest first.
          returned: capList(
            [...returns]
              .sort((a, b) => b.at.localeCompare(a.at))
              .map((r) => ({
                tag: r.tag,
                name: r.name,
                after_days: r.after_days,
              })),
          ),
          never_recorded: neverRecorded,
          rungs_days: QUIET_RUNGS_DAYS,
        }
      : {
          quiet_crossed: null,
          returned: null,
          never_recorded: null,
          rungs_days: QUIET_RUNGS_DAYS,
          basis:
            "activity scope: no member battle record to judge presence from",
        },
    standouts: comprehensive
      ? {
          most_battles: most.map((r) => ({
            tag: r.player_tag,
            name: r.name,
            battles: r.battles,
          })),
          new_bests: capList(newBests, STANDOUT_CAP),
          arena_promotions: capList(arenaPromotions, STANDOUT_CAP),
          ranked_promotions: capList(rankedPromotions, STANDOUT_CAP),
          collection_levels: capList(collectionSteps, STANDOUT_CAP),
          badges,
          sessions: capList(sessionStandouts, STANDOUT_CAP),
          session_rungs: SESSION_RUNGS,
        }
      : null,
    donations: {
      week_total: don[0]?.total ?? 0,
      members_counted: don[0]?.counted ?? 0,
      leader: don[0]?.leader ?? null,
      as_of: iso(toMs),
    },
  };
  entry.summary = summarizeClan(entry, timezone);

  // Timeline items for this clan: the ledger, member moments (bounded),
  // and the derived presence moments.
  const items = [];
  const clanSubject = { tag, kind: "clan", name };
  const subject = {
    subject_tag: tag,
    subject_name: name,
    subjects: [clanSubject],
  };
  // A story about a member names the member first, then the clan.
  const aboutMember = (playerTag, playerName) =>
    playerTag
      ? [
          { tag: playerTag, kind: "player", name: playerName ?? null },
          clanSubject,
        ]
      : [clanSubject];
  const clanLedgerRows = ledger.filter((e) =>
    CLAN_LEDGER_KINDS.includes(e.event_type),
  );
  const { rows: memberRows } = await timed(perf, "clan.badges", () =>
    tellBadges(
      db,
      moments.filter(
        (m) => m.event_type !== "badge_earned" || badgeItemWorthy(m),
      ),
      toMs,
    ),
  );
  const clanFirstIds = await timed(perf, "clan.story_ids", () =>
    firstEventIds(db, "clan_event", clanLedgerRows),
  );
  const memberFirstIds = await timed(perf, "clan.story_ids", () =>
    firstEventIds(db, "player_event", memberRows),
  );
  // Every sitting this read tells, anchored in one statement: the member
  // read's sessions, then the standouts (revision at the last rung this
  // window learned, so a new rung is the same story grown).
  const anchored = await timed(perf, "clan.sittings", () =>
    sittingAnchors(db, [
      ...memberSessions.map((s) => ({
        player_tag: memberTag,
        startMs: Date.parse(s.started_at),
        upToMs: Date.parse(s.ended_at),
      })),
      // Through the sitting's last battle, as its facts are (#375: the
      // facts said 24 battles and the evidence 20, cut at the crossing).
      ...standoutSessions.map((s) => ({
        player_tag: s.player_tag,
        startMs: Date.parse(s.started_at),
        upToMs: Date.parse(s.ended_at),
      })),
    ]),
  );
  const memberAnchored = anchored.slice(0, memberSessions.length);
  const standoutAnchored = anchored.slice(memberSessions.length);
  const standoutDetails = await timed(perf, "clan.sitting_details", () =>
    sittingDetails(
      db,
      standoutSessions.map((s) => ({
        player_tag: s.player_tag,
        startMs: Date.parse(s.started_at),
        endMs: Date.parse(s.ended_at),
      })),
    ),
  );
  for (const e of clanLedgerRows) {
    const warKind =
      e.event_type === "race_finished" ||
      e.event_type === "week_resolved" ||
      e.event_type === "bracket_observed";
    items.push({
      ...subject,
      subjects: warKind
        ? [clanSubject]
        : aboutMember(e.payload?.player_tag, e.payload?.name),
      at: iso(e.occurred_at ?? e.window_end),
      kind:
        e.event_type === "role_changed" ? "member_role_changed" : e.event_type,
      section: warKind ? "war" : "roster",
      facts:
        e.event_type === "week_resolved"
          ? { ...e.payload, members: weekMembers.get(weekKey(e.payload)) ?? [] }
          : e.payload,
      [STORY]: ledgerStory("clan_event", clanFirstIds, e),
      ...(stored ? { [SUPERSET]: { window_end: iso(e.window_end) } } : {}),
    });
  }
  const memberDeck = await switchDecks(db, memberRows);
  const memberItems = memberRows.map((m) => ({
    ...subject,
    ...memberDeck(m),
    subjects: aboutMember(m.player_tag, m.name),
    at: iso(m.occurred_at ?? m.window_end),
    observed_at: iso(m.evidence_observed_at ?? m.window_end),
    kind: m.event_type,
    section: "standouts",
    facts: {
      player_tag: m.player_tag,
      name: m.name,
      ...(m[BADGE_GROUP]
        ? badgeStoryFacts(m)
        : decorate(m.event_type, m.payload, arenaNames)),
    },
    [STORY]: momentStory(memberFirstIds, m),
    ...crossingEvidence(m, memberFirstIds.get(String(m.event_id))),
  }));
  // Newest first before the cap (Jamie, 2026-09-23: the timeline is a
  // stream of what is new), so what a busy window drops is the oldest,
  // counted in `more`. Moments at one instant go by story id
  // (2026-11-26), so the cut is the same from stored rows
  // (clanWindowItems).
  memberItems.sort(memberMomentOrder);
  const momentCap = stored ? Infinity : MEMBER_MOMENTS_CAP;
  items.push(...memberItems.slice(0, momentCap));
  // A standout session is an item at the instant of the first rung this
  // window learned, observed when the record learned that battle. Every
  // standout is an item (Gym #164: five were served and the rest dropped
  // with has_more false); the timeline's own cap and cursor bound them.
  for (const [i, sess] of memberSessions.entries())
    items.push({
      ...subject,
      // The member is who played it; the item stays on the clan's
      // timeline (Gym #265: the text named the clan as the player).
      subjects: aboutMember(memberTag, memberName.get(memberTag)),
      at: sess.started_at,
      observed_at: sess.learned_at ?? sess.started_at,
      kind: "battle_session",
      section: "battles",
      facts: {
        player_tag: memberTag,
        name: memberName.get(memberTag) ?? null,
        ...sessionFacts(sess),
      },
      [SPARK]: sess.spark,
      ...deckOf(sess),
      [STORY]: sittingStory(memberTag, memberAnchored[i], sess.started_at),
      ...sessionEvidence(
        memberTag,
        memberAnchored[i],
        sess.ended_at,
        sess.open,
      ),
    });
  for (const [i, sess] of standoutSessions.entries())
    items.push({
      ...subject,
      subjects: aboutMember(sess.player_tag, memberName.get(sess.player_tag)),
      // The sitting's start, as its battle_session says it (one story,
      // one instant); each rung's own battle is in crossings[].at.
      // The standout's moment is the battle that crossed its rung (each
      // rung's own is in crossings[]); the sitting's span is in facts.
      at: iso(sess.newly[0].at),
      observed_at: iso(Math.max(...sess.newly.map((n) => n.learnedAt))),
      kind: "session_standout",
      section: "standouts",
      facts: {
        player_tag: sess.player_tag,
        name: memberName.get(sess.player_tag) ?? null,
        ...sessionFacts(sess),
        crossed: sess.crossed,
        newly: sess.newly.map((n) => n.label),
        // Each rung with the value that crossed it, when and by which
        // battle (#373).
        crossings: sess.crossings,
        ...standoutDetails[i],
      },
      [SPARK]: sess.spark,
      ...deckOf(sess),
      ...(stored ? { [SUPERSET]: { crossings: sess.every } } : {}),
      [STORY]: sittingStory(
        sess.player_tag,
        standoutAnchored[i],
        sess.started_at,
      ),
      ...sessionEvidence(
        sess.player_tag,
        standoutAnchored[i],
        sess.ended_at,
        sess.open,
      ),
    });
  if (comprehensive) {
    for (const q of crossings)
      items.push({
        ...subject,
        subjects: aboutMember(q.tag, q.name),
        at: q.at,
        kind: "quiet_crossed",
        section: "presence",
        facts: {
          player_tag: q.tag,
          name: q.name,
          role: q.role,
          rung: q.rung,
          // At the crossing, as the player item (Gym #119).
          days_quiet: q.rung,
          days_since_poll: q.days_since_poll,
        },
        [STORY]: moment("quiet_crossed", q.tag, q.rung, q.at),
      });
    for (const r of returns)
      items.push({
        ...subject,
        subjects: aboutMember(r.tag, r.name),
        at: r.at,
        observed_at: r.observed_at,
        kind: "returned",
        section: "presence",
        facts: {
          player_tag: r.tag,
          name: r.name,
          after_days: r.after_days,
        },
        [STORY]: moment("returned", r.tag, r.at),
        ...(stored ? { [SUPERSET]: { learned_at: r.learned_at } } : {}),
      });
  }
  return {
    entry,
    items,
    more: Math.max(0, memberItems.length - momentCap),
    dropped: memberItems.slice(momentCap),
  };
}

/* ------------------------------------------------------------------ */
/* The timeline                                                        */
/* ------------------------------------------------------------------ */

/** Account events of one kind this close together are one item (#376:
 *  six connections revoked in one second were six items). An answer to
 *  feedback is never folded (#536): each carries its own words. */
const ACCOUNT_BURST_MS = 60_000;
/** The feedback answer's kind in the account ledger. */
const FEEDBACK_RESPONDED = "feedback_responded";
/** How much of the filer's message an answer item carries: the lead the
 *  answer mail prints. */
const FEEDBACK_MESSAGE_LEAD = 600;
async function accountItems(db, accountId, fromMs, toMs) {
  if (!accountId) return [];
  // The app a connection event is about, by the name its client gave
  // (the account's own administration: never published). An answer to
  // feedback reads its item as filed, which answer of the item's it is
  // (its revision), and whether a later answer has replaced it.
  const { rows } = await db.query(
    `select e.event_id, e.kind, e.detail, e.created_at, oc.client_name as app,
            fb.feedback_id as fb_id, fb.area as fb_area, fb.category as fb_category,
            fb.message as fb_message, fb.created_at as fb_filed_at,
            fb.response as fb_response, fb.shipped_in as fb_shipped_in,
            fa.answer_no, fa.answers
       from account_event e
       left join oauth_family f on f.family_id::text = e.detail->>'family_id'
       left join oauth_client oc
         on oc.client_id = coalesce(f.client_id, e.detail->>'client_id')
       left join feedback fb
         on e.kind = '${FEEDBACK_RESPONDED}'
        and fb.account_id = e.account_id
        and fb.feedback_id = case when e.detail->>'feedback_id' ~ '^[0-9]{1,18}$'
                                  then (e.detail->>'feedback_id')::bigint end
       left join lateral (
         select count(*) filter (where a.event_id <= e.event_id)::int as answer_no,
                count(*)::int as answers
           from account_event a
          where fb.feedback_id is not null
            and a.account_id = e.account_id and a.kind = '${FEEDBACK_RESPONDED}'
            and a.detail->>'feedback_id' = e.detail->>'feedback_id') fa on true
      where e.account_id = $1 and e.created_at >= ${ts(fromMs + 1)} and e.created_at < ${ts(toMs + 1)}
      order by e.event_id`,
    [accountId],
  );
  const bursts = [];
  // An item answered twice in the window is told once, at its later
  // answer: one story, the higher revision (timeline principle 2).
  const answers = new Map();
  for (const r of rows) {
    if (r.kind === FEEDBACK_RESPONDED) {
      const id = r.detail?.feedback_id;
      const told = id === undefined ? undefined : answers.get(String(id));
      if (told) told.rows = [r];
      else {
        const one = { kind: r.kind, rows: [r], single: true };
        bursts.push(one);
        if (id !== undefined) answers.set(String(id), one);
      }
      continue;
    }
    const last = bursts.at(-1);
    if (
      last &&
      !last.single &&
      last.kind === r.kind &&
      r.created_at.getTime() - last.rows.at(-1).created_at.getTime() <=
        ACCOUNT_BURST_MS
    )
      last.rows.push(r);
    else bursts.push({ kind: r.kind, rows: [r] });
  }
  return bursts.map(({ kind, rows: group }) => {
    const first = group[0];
    if (kind === FEEDBACK_RESPONDED) return answerItem(first);
    const apps = [...new Set(group.map((r) => r.app).filter(Boolean))];
    return {
      subject_tag: null,
      subject_name: "your account",
      subjects: [],
      at: iso(first.created_at),
      observed_at: iso(group.at(-1).created_at),
      kind: `account_${kind}`,
      section: "account",
      facts: { ...(first.detail ?? {}), count: group.length, apps },
      [STORY]: moment("account_event", String(first.event_id)),
    };
  });
}

/**
 * People items (Jamie, 2026-11-15): what an account did that its
 * followers see, section `people`, visibility `member` (signed-in Elixir
 * members, never cross-posted). Served only when the caller names whose:
 * `accounts` (account ids: followed accounts, or the one account a page is
 * about) and `playerTags` (followed players: their verification alone).
 *
 * - `player_verified`: an account verified a player as itself, primary or
 *   alt. "Verifying a player means NOBODY else can claim it", so it is
 *   told to the account's followers and the player's. One story per
 *   verification, whichever way the reader follows.
 * - `stamp_earned`: a Stamp level earned live (a launch backfill's legacy
 *   grants are not news).
 * - `place_set`: the account saved its place. The place itself is Clan's
 *   and never in the item; the account's page reads the current one.
 *
 * Each names the account by its page id (the passport id, never the
 * account UUID) and by the player it is: its primary, verified or claimed.
 */
const PERSON_IDENTITY_SQL = `
  select a.account_id, ap.passport_id as page_id,
         pc.player_tag as primary_tag, pp.name as primary_name,
         pc.status = 'verified' as primary_verified
    from account a
    join account_passport ap on ap.account_id = a.account_id
    left join claim pc on pc.account_id = a.account_id and pc.is_primary
    left join player pp on pp.player_tag = pc.player_tag
   where a.account_id = any($1::uuid[])
     and a.kind = 'person' and a.status = 'approved'`;

const personFacts = (who) => ({
  account_id: who.page_id,
  account_player_tag: who.primary_tag ?? null,
  account_name: who.primary_name ?? null,
  account_verified: who.primary_verified === true,
});

const personSubjects = (who) =>
  who.primary_tag
    ? [{ kind: "player", tag: who.primary_tag, name: who.primary_name ?? null }]
    : [];

export async function peopleItems(
  db,
  { accounts = [], playerTags = [], fromMs, toMs },
) {
  const ids = [...new Set(accounts.filter(Boolean))];
  const tags = [...new Set(playerTags.filter(Boolean))];
  if (!ids.length && !tags.length) return [];
  const between = (col) =>
    `${col} >= ${ts(fromMs + 1)} and ${col} < ${ts(toMs + 1)}`;
  const items = [];
  const { rows: verified } = await db.query(
    `select c.player_tag, p.name, c.account_id, c.verified_at,
            case when c.is_primary then 'primary' else c.relationship end
              as relationship,
            ap.passport_id as page_id,
            pc.player_tag as primary_tag, pp.name as primary_name,
            pc.status = 'verified' as primary_verified
       from claim c
       join account a on a.account_id = c.account_id
                     and a.kind = 'person' and a.status = 'approved'
       join account_passport ap on ap.account_id = c.account_id
       left join player p on p.player_tag = c.player_tag
       left join claim pc on pc.account_id = c.account_id and pc.is_primary
       left join player pp on pp.player_tag = pc.player_tag
      where c.status = 'verified'
        and (c.is_primary or c.relationship in ('primary', 'alt'))
        and (c.account_id = any($1::uuid[]) or c.player_tag = any($2::text[]))
        and ${between("c.verified_at")}`,
    [ids, tags],
  );
  const { rows: stamps } = ids.length
    ? await db.query(
        `select account_id, stamp_id, level::int as level, earned_at
           from account_stamp_earned
          where account_id = any($1::uuid[]) and legacy_before is null
            and ${between("earned_at")}
          order by earned_at, stamp_id, level`,
        [ids],
      )
    : { rows: [] };
  const { rows: places } = ids.length
    ? await db.query(
        `select distinct on (account_id) account_id, event_id, created_at
           from account_event
          where account_id = any($1::uuid[]) and kind = 'place_set'
            and ${between("created_at")}
          order by account_id, created_at desc`,
        [ids],
      )
    : { rows: [] };
  // A verification carries its account's identity in its own row; a Stamp
  // or a place reads it once for every account named.
  const named = [
    ...new Set([
      ...stamps.map((r) => r.account_id),
      ...places.map((r) => r.account_id),
    ]),
  ];
  const { rows: people } = named.length
    ? await db.query(PERSON_IDENTITY_SQL, [named])
    : { rows: [] };
  const whoOf = new Map(people.map((r) => [r.account_id, r]));
  for (const r of verified) {
    const who = r;
    items.push({
      subject_tag: r.player_tag,
      subject_name: r.name ?? null,
      subjects: [{ kind: "player", tag: r.player_tag, name: r.name ?? null }],
      at: iso(r.verified_at),
      kind: "player_verified",
      section: "people",
      facts: {
        player_tag: r.player_tag,
        name: r.name ?? null,
        relationship: r.relationship,
        ...personFacts(who),
      },
      [STORY]: moment("player_verified", r.player_tag, iso(r.verified_at)),
    });
  }
  // A burst of levels earned at one instant (a first reconcile) is one
  // item per account, naming each Stamp at its highest level.
  const bursts = new Map();
  for (const r of stamps) {
    const key = `${r.account_id}|${iso(r.earned_at)}`;
    const b = bursts.get(key) ?? { r, earned: new Map() };
    b.earned.set(r.stamp_id, Math.max(b.earned.get(r.stamp_id) ?? 0, r.level));
    bursts.set(key, b);
  }
  for (const { r, earned } of bursts.values()) {
    const who = whoOf.get(r.account_id);
    if (!who) continue;
    const list = [...earned].map(([id, level]) => ({
      stamp_id: id,
      name: stampById(id)?.name ?? id,
      level,
    }));
    items.push({
      subject_tag: who.primary_tag ?? null,
      subject_name: who.primary_name ?? null,
      subjects: personSubjects(who),
      at: iso(r.earned_at),
      kind: "stamp_earned",
      section: "people",
      facts: { stamps: list, ...personFacts(who) },
      [STORY]: moment("stamp_earned", who.page_id, iso(r.earned_at)),
    });
  }
  for (const r of places) {
    const who = whoOf.get(r.account_id);
    if (!who) continue;
    items.push({
      subject_tag: who.primary_tag ?? null,
      subject_name: who.primary_name ?? null,
      subjects: personSubjects(who),
      at: iso(r.created_at),
      kind: "place_set",
      section: "people",
      facts: personFacts(who),
      [STORY]: moment("account_event", String(r.event_id)),
    });
  }
  return items;
}

/**
 * The posts about a battle the followed players wrote in the window: since
 * 2026-11-17 a highlight is a post with a battle attached (account_post,
 * 0292), and the timeline serves each as it served a highlight, kind
 * `battle_highlight`, the one single-battle item, carrying the player's
 * words and the battle it names. The MCP vocabulary keeps its name; a
 * rename is a major, which is Jamie's call. It happened when it was
 * posted (`at`, and the occurred window); the record last learned it when
 * its words last changed (`observed_at`, and the observed window), so an
 * edit is the same story, at the same instant, grown to the post's
 * revision: a poller is served the correction and a cross-posted line is
 * edited in place. Its id is the post's own item id (a highlight's old
 * timeline id, kept by 0292), so cheers and comments name one item. Only
 * a visible post by an approved person, never one by anyone in a block
 * with the reader. Its share link is the owner's alone: served only when
 * the reader is the account that posted it.
 * Section "battles"; public, like the battle it names.
 */
async function highlightItems(
  db,
  subjects,
  { accountId, fromMs, toMs, basis = "observed", alsoTags = [] },
) {
  const players = [
    ...new Set([
      ...subjects.filter((s) => s.kind === "player").map((s) => s.tag),
      ...alsoTags,
    ]),
  ];
  if (players.length === 0) return [];
  const col =
    basis === "occurred"
      ? "p.created_at"
      : "coalesce(p.updated_at, p.created_at)";
  const rows = await battlePostRows(
    db,
    `p.player_tag = any($2::text[])
        and ${col} >= ${ts(fromMs + 1)} and ${col} < ${ts(toMs + 1)}
      order by ${col}`,
    [players],
    accountId ?? null,
  );
  if (rows.length === 0) return [];
  const links = await battleLinks(
    db,
    rows.map((r) => r.battle_id),
  );
  return rows.map((r) => {
    const { battle, versus } = battleOfRow(r, links);
    return {
      subject_tag: r.player_tag,
      subject_name: r.name ?? r.player_tag,
      subjects: [{ tag: r.player_tag, kind: "player", name: r.name ?? null }],
      at: iso(r.created_at),
      observed_at: iso(r.updated_at),
      kind: "battle_highlight",
      section: "battles",
      facts: {
        player_tag: r.player_tag,
        name: r.name ?? null,
        // The post's id (0292: a highlight is a post with a battle
        // attached). highlight_id carries the same value, so a reader
        // keyed on it still finds one id per highlight; before 0292 it was
        // the highlight's uuid.
        highlight_id: r.post_id,
        post_id: r.post_id,
        words: r.words,
        battle,
        ...(r.yours && r.share_id ? { share_url: postUrl(r.share_id) } : {}),
      },
      ...(versus ? { [VERSUS]: versus } : {}),
      [STORY]: {
        id: r.item_id,
        revision: Math.max(1, Number(r.revision) || 1),
      },
    };
  });
}

/**
 * A player's highlights (their posts about battles), newest first, for
 * players_highlights (slice 6, #764): every one they posted, not a window's, finished as the timeline
 * serves an item. The calling tool selects only the public battle fields.
 */
export async function playerHighlights(
  db,
  tag,
  { accountId, timezone = "UTC", limit = 30, now = Date.now() },
) {
  const items = await highlightItems(db, [{ kind: "player", tag }], {
    accountId,
    fromMs: -1,
    toMs: now,
    basis: "occurred",
  });
  return items
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, limit)
    .map((it) => finishedStory(it, -1, "occurred", timezone));
}

/** A highlight or an attested fact as the timeline serves it: its story
 *  as id and revision, then the fields every served item carries. */
function finishedStory(it, fromMs, basis, timezone) {
  const { [STORY]: story, ...rest } = it;
  const out = {
    id: story.id ?? storyId(...story.key),
    revision: story.revision ?? 1,
    ...rest,
  };
  out.observed_at ??= out.at;
  finishItem(out, { fromMs, basis, timezone });
  return out;
}

// Roster moves are real repeats, never a duplicated row, unless they
// share their instant (Gym #246: a same-day rejoin collapsed into the
// first join, and the feed ended on "alex left").
const ROSTER_KINDS = new Set([
  "member_joined",
  "member_left",
  "member_role_changed",
  "clan_joined",
  "clan_left",
  // A second absence at the same rung, or a second return, is a new
  // moment with the same facts (Gym #272).
  "quiet_crossed",
  "returned",
]);
const dedupeKey = (it) =>
  `${it.subject_tag}|${it.kind}|${ROSTER_KINDS.has(it.kind) ? it.at : ""}|${JSON.stringify(it.facts ?? null)}`;
/** The same moment written twice (feedback #48, Gym #121) is one: kept at
 *  its first instant (`items` sorted by `at`), with the newer evidence and
 *  the lowest ledger row's story (#111). The builder's, and Home's live
 *  facts' (Codex on #824), so both name one fact by one id. */
function collapseRepeats(items) {
  const seen = new Map();
  return items.filter((it) => {
    const key = dedupeKey(it);
    const kept = seen.get(key);
    if (kept) {
      if (
        it.evidence &&
        kept.evidence &&
        it.evidence.observed_at > kept.evidence.observed_at
      )
        Object.assign(kept, {
          evidence: it.evidence,
          [EVIDENCE]: it[EVIDENCE],
          observed_at: it.observed_at,
        });
      // The collapsed row's story is the lower ledger row's, whichever
      // of the two came first by instant (#111).
      const [a, b] = [kept[STORY]?.key, it[STORY]?.key];
      if (
        a &&
        b &&
        a[0] === b[0] &&
        LEDGERS.has(a[0]) &&
        BigInt(b[1]) < BigInt(a[1])
      )
        kept[STORY] = it[STORY];
      return false;
    }
    seen.set(key, it);
    return true;
  });
}

/**
 * The highlights a window of the subjects' timeline holds, finished as
 * buildTimeline finishes them (observed basis), for Home's stored week
 * (0245): the read serves these live in place of the stored ones, so a
 * highlight posted, edited or removed shows at once.
 */
export async function windowHighlights(
  db,
  subjects,
  { accountId, fromMs, toMs, timezone = "UTC" },
) {
  const items = await highlightItems(db, subjects, {
    accountId,
    fromMs,
    toMs,
  });
  return items.map((it) => finishedStory(it, fromMs, "observed", timezone));
}

/**
 * The attested facts a window of the subjects' timeline holds for this
 * reader, finished as buildTimeline finishes them (observed basis, the
 * same fact twice served once), for Home's stored week (0245): who may
 * see a clan or leaders' fact is decided when it is read (factItems), so
 * the read serves these live in place of the stored ones, and a reader
 * who left a clan or lost a role stops seeing them at once (Codex on
 * #818).
 */
/** Human Timeline overlay. Stored weeks, anonymous links and external feeds keep
 * game words. Only a current verified clan seat can fetch these paragraphs. */
export async function clanStoriesFor(
  db,
  items,
  subjects,
  { accountId, fromMs, toMs, timezone = "UTC", basis = "observed" },
) {
  const clans = subjects.filter((s) => s.kind === "clan").map((s) => s.tag);
  items = items.filter((it) => !it[LIFECYCLE_RECEIPT]);
  if (!accountId || !clans.length) return items;
  const { rows } = await db.query(
    `select l.occasion_id,l.clan_tag,l.player_tag,l.player_name,l.kind,l.paragraphs,l.observed_at,l.reported_at,
    l.published_at,l.event_id,l.classification,c.name as clan_name,f.fact_id,f.attester_tag,attester.name as reporter_name,
     exists(select 1 from claim p join account_block b on
        ((b.account_id=$2 and b.blocked_account_id=p.account_id) or (b.blocked_account_id=$2 and b.account_id=p.account_id))
        where p.player_tag=l.player_tag and p.status='verified') as blocked
    from clan_lifecycle l join clan c using(clan_tag)
    left join attested_fact f on f.source='clan.poapkings.com' and f.source_ref='action:'||l.action_id and f.clan_tag=l.clan_tag
    left join player attester on attester.player_tag=f.attester_tag
    where l.clan_tag=any($1::text[]) and l.published_at is not null and
      (l.published_at between $3 and $4 or l.observed_at between $3 and $4 or l.reported_at between $3 and $4 or f.recorded_at between $3 and $4)
      and exists(select 1 from claim seat join clan_membership cm on cm.player_tag=seat.player_tag and cm.left_observed_at is null
        where seat.account_id=$2 and seat.status='verified' and (seat.is_primary or seat.relationship in ('primary','alt')) and cm.clan_tag=l.clan_tag)`,
    [clans, accountId, new Date(fromMs + 1), new Date(toMs)],
  );
  if (!rows.length) return items;
  const byId = new Map(mergeStories(items).map((it) => [it.id, it]));
  for (const row of rows) {
    if (row.fact_id) byId.delete(storyId("attested_fact", String(row.fact_id)));
    if (row.blocked) continue;
    const id = storyId("clan_event", `lifecycle:${row.occasion_id}`);
    const clan_story = {
      clan_tag: row.clan_tag,
      lines: row.paragraphs,
      reported_only: !row.event_id,
      restricted:
        !row.event_id ||
        row.kind === "demotion" ||
        row.classification === "kick" ||
        row.classification === "leave",
      ...(row.reported_at
        ? {
            reported_at: iso(row.reported_at),
            reported_by: row.reporter_name ?? row.attester_tag ?? null,
          }
        : {}),
    };
    const base = byId.get(id);
    if (base) {
      byId.set(id, { ...base, clan_story });
      continue;
    }
    const at = iso(row.observed_at ?? row.reported_at);
    if (Date.parse(at) <= fromMs || Date.parse(at) > toMs) continue;
    const kind =
      row.kind === "welcome"
        ? "member_joined"
        : row.kind === "departure"
          ? "member_left"
          : "member_role_changed";
    const promotion = row.kind === "promotion";
    const item = {
      id,
      revision: 1,
      at,
      observed_at: at,
      kind,
      section: "roster",
      subject_tag: row.clan_tag,
      subject_name: row.clan_name,
      subjects: [
        { kind: "clan", tag: row.clan_tag, name: row.clan_name },
        { kind: "player", tag: row.player_tag, name: row.player_name },
      ],
      facts: {
        player_tag: row.player_tag,
        name: row.player_name,
        ...(kind === "member_role_changed"
          ? {
              role_before: promotion ? "member" : "elder",
              role_after: promotion ? "elder" : "member",
              direction: promotion ? "promoted" : "demoted",
            }
          : {}),
      },
      clan_story,
    };
    finishItem(item, { fromMs, basis, timezone });
    byId.set(id, item);
  }
  return [...byId.values()];
}

/** Match a classification the Discord reader already received to the exact
 * roster occasion. The one attested fact reader owns the source reference. */
export async function classifiedExitLinks(
  db,
  clanTag,
  classified,
  fromMs,
  toMs,
) {
  if (!classified.length) return new Map();
  const tags = [
    ...new Set(classified.map((it) => it.facts?.player_tag).filter(Boolean)),
  ];
  const { rows } = await db.query(
    `select f.fact_id,l.occasion_id,l.event_id,l.match_until
    from clan_lifecycle l join attested_fact f on f.source='clan.poapkings.com' and f.source_ref='action:'||l.action_id and f.clan_tag=l.clan_tag
    where l.clan_tag=$1 and l.kind='departure' and l.player_tag=any($2::text[]) and f.recorded_at between $3 and $4`,
    [clanTag, tags, new Date(fromMs), new Date(toMs)],
  );
  return new Map(
    rows.map((row) => [storyId("attested_fact", row.fact_id), row]),
  );
}

export async function windowFacts(
  db,
  subjects,
  // `interactive: false` is a reader outside the app (the RSS feed): no
  // leaders-only fact, as buildTimeline's own default.
  { accountId, fromMs, toMs, timezone = "UTC", interactive = true },
) {
  const items = await factItems(db, subjects, {
    accountId,
    fromMs,
    toMs,
    interactive,
  });
  items.sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
  for (const it of items) it.observed_at ??= it.at;
  return collapseRepeats(items).map((it) =>
    finishedStory(it, fromMs, "observed", timezone),
  );
}

/**
 * One answer to feedback as its item (#536 stage 2): the item as filed
 * and the answer as given. Its story is the feedback item, so a revised
 * answer is the same id at a higher revision. The words are the event's
 * (from 11.13.0); an event from before carries none, and its words are
 * the item's own only while it is still the latest answer, else null.
 */
function answerItem(r) {
  const d = r.detail ?? {};
  const found = r.fb_id !== null && r.fb_id !== undefined;
  const latest = found && r.answer_no === r.answers;
  const said = (key, current) =>
    key in d ? (d[key] ?? null) : latest ? (current ?? null) : null;
  const message =
    r.fb_message === null || r.fb_message === undefined
      ? null
      : String(r.fb_message).slice(0, FEEDBACK_MESSAGE_LEAD);
  return {
    subject_tag: null,
    subject_name: "your account",
    subjects: [],
    at: iso(r.created_at),
    observed_at: iso(r.created_at),
    kind: `account_${FEEDBACK_RESPONDED}`,
    section: "account",
    facts: {
      feedback_id: d.feedback_id ?? null,
      status: d.status ?? null,
      response: said("response", r.fb_response),
      shipped_in: said("shipped_in", r.fb_shipped_in),
      area: r.fb_area ?? null,
      category: r.fb_category ?? null,
      message,
      filed_at: iso(r.fb_filed_at),
      answered_at: iso(r.created_at),
      count: 1,
      apps: [],
    },
    // An event that names no item of the account's keeps its own story.
    [STORY]: !found
      ? moment("account_event", String(r.event_id))
      : {
          key: ["feedback", String(r.fb_id)],
          revision: Math.max(1, r.answer_no),
        },
  };
}

const ROLE_RANK_SQL = `max(case cm.role when 'leader' then 3 when 'coLeader' then 2
  when 'elder' then 1 else 0 end)`;

/**
 * Attested facts (9.2.0; Jamie, 2026-09-25): what a person did in a clan
 * through a family app, and what a family app's own game produced for a
 * player, held apart from the game record (attested_fact, 0178). Each is
 * shown only to the reader its type allows, decided here per reader:
 *
 *   - clan: the reader's (an agent's owner's) verified player is in the
 *     clan today;
 *   - leaders: a PERSON whose verified player leads it (leader or
 *     co-leader), reading with an INTERACTIVE credential (a session or
 *     their own OAuth consent, never a service key); never
 *     an agent;
 *   - player: the player is one of the reader's subjects.
 *
 * Who sees a type is read from the registry here, not from the row's
 * stored `visibility` (what the type said when it was written): 9.3.0
 * made a departure's kind `clan`, and the rows written under 9.2.0 follow
 * without a rewrite.
 *
 * Only clan subjects carry clan facts, and nothing without a reader
 * (the clan mail's composition) carries any. The one reader that is no
 * account is the clan's own Discord channel (`clanMember`, 2026-10-10):
 * it reads its clan's facts as any member does, the `clan` kinds only.
 * Selected by when Elixir recorded them, like every ledger item; `at` is
 * when they happened.
 */
const FACT_KINDS_SEEN_BY = (visibility) =>
  ATTESTED_FACT_KINDS.filter(
    (k) =>
      ATTESTED_FACT_TYPES[k].subject === "clan" &&
      ATTESTED_FACT_TYPES[k].visibility === visibility,
  );
export async function factItems(
  db,
  subjects,
  {
    accountId,
    fromMs,
    toMs,
    interactive = false,
    clanMember = false,
    basis = "observed",
  },
) {
  if (!accountId && !clanMember) return [];
  const clanTags = subjects.filter((s) => s.kind === "clan").map((s) => s.tag);
  const playerTags = subjects
    .filter((s) => s.kind === "player")
    .map((s) => s.tag);
  if (!clanTags.length && !playerTags.length) return [];
  if (!accountId)
    return readFactItems(db, subjects, {
      fromMs,
      toMs,
      basis,
      inClan: clanTags,
      leads: [],
      playerTags: [],
    });
  const { rows: who } = await db.query(
    `select kind, account_id as seat_account
       from account where account_id = $1`,
    [accountId],
  );
  if (!who[0]) return [];
  const seats = clanTags.length
    ? (
        await db.query(
          `select cm.clan_tag, ${ROLE_RANK_SQL} as rank
             from claim c
             join clan_membership cm
               on cm.player_tag = c.player_tag and cm.left_observed_at is null
            where c.account_id = $1 and c.status = 'verified'
              and cm.clan_tag = any($2::text[])
            group by cm.clan_tag`,
          [who[0].seat_account, clanTags],
        )
      ).rows
    : [];
  const inClan = seats.map((r) => r.clan_tag);
  const leads =
    who[0].kind === "person" && interactive
      ? seats.filter((r) => r.rank >= 2).map((r) => r.clan_tag)
      : [];
  if (!inClan.length && !playerTags.length) return [];
  return readFactItems(db, subjects, {
    fromMs,
    toMs,
    basis,
    inClan,
    leads,
    playerTags,
    dropReader: who[0].seat_account,
  });
}

async function readFactItems(
  db,
  subjects,
  {
    fromMs,
    toMs,
    basis = "observed",
    inClan,
    leads,
    playerTags,
    dropReader = null,
    onlyDrop = false,
  },
) {
  const { rows } = await db.query(
    `select f.*, exists(select 1 from clan_lifecycle l where f.fact_type='clan_message' and f.source='clan.poapkings.com' and l.clan_tag=f.clan_tag and l.action_id=split_part(f.source_ref,':',2) and f.source_ref ~ '^action:[^:]+:message:chat:[1-3]$') as lifecycle_receipt, cl.name as clan_name, p.name as player_name,
            ap.name as attester_name, pp.name as previous_name,
            dep.role as role_at_departure
       from attested_fact f
       left join clan cl on cl.clan_tag = f.clan_tag
       left join player p on p.player_tag = f.player_tag
       left join player ap on ap.player_tag = f.attester_tag
       left join player pp on pp.player_tag = f.detail->>'previous_player_tag'
       -- The role held in the stint this departure ended, so a leader's word
       -- reads like the roster's own line (redesign Q9). Never the open
       -- stint of a member who came back: no closed stint, no role.
       left join lateral (
         select cm.role from clan_membership cm
          where f.fact_type = 'departure_classified'
            and cm.clan_tag = f.clan_tag and cm.player_tag = f.player_tag
            and cm.left_observed_at is not null
            and cm.joined_observed_at <= coalesce((f.detail->>'left_at')::timestamptz, f.occurred_at)
          order by cm.joined_observed_at desc limit 1
       ) dep on true
      where f.recorded_at >= ${ts(fromMs + 1)}
        and ${basis === "occurred" ? `f.occurred_at >= ${ts(fromMs + 1)} and f.occurred_at < ${ts(toMs + 1)}` : `f.recorded_at < ${ts(toMs + 1)}`}
        and (f.fact_type <> 'drop_game' or exists (select 1 from claim owner_claim join account a using(account_id)
          where owner_claim.player_tag=f.player_tag and owner_claim.account_id=f.attester_account_id
            and owner_claim.status='verified' and (owner_claim.is_primary or owner_claim.relationship in ('primary','alt'))
            and a.kind='person' and a.status='approved'))
        and (not $7::boolean or f.fact_type = 'drop_game')
        and (f.fact_type <> 'drop_game' or exists (
          select 1 from claim c where c.player_tag = f.player_tag and c.account_id = $6::uuid
          and (c.notify or (c.status='verified' and (c.is_primary or c.relationship in ('primary','alt'))))
        ) or exists (
          select 1 from account_follow af join claim c on c.account_id = af.followed_account_id
          where af.account_id=$6::uuid and c.player_tag=f.player_tag and c.status='verified'
            and (c.is_primary or c.relationship in ('primary','alt'))
        ))
        and ((f.subject_kind = 'clan' and f.fact_type = any($4::text[])
              and f.clan_tag = any($1::text[]))
          or (f.subject_kind = 'clan' and f.fact_type = any($5::text[])
              and f.clan_tag = any($2::text[]))
          or (f.subject_kind = 'player' and f.player_tag = any($3::text[])))
      order by f.recorded_at, f.fact_id`,
    [
      inClan,
      leads,
      playerTags,
      FACT_KINDS_SEEN_BY("clan"),
      FACT_KINDS_SEEN_BY("leaders"),
      dropReader,
      onlyDrop,
    ],
  );
  const nicknames = new Map(
    subjects
      .filter((s) => s.kind === "player" && s.nickname)
      .map((s) => [s.tag, s.nickname]),
  );
  return rows.map((f) => {
    const clan = f.subject_kind === "clan";
    const nickname = clan ? null : nicknames.get(f.player_tag);
    return {
      subject_tag: clan ? f.clan_tag : f.player_tag,
      subject_name: clan ? f.clan_name : f.player_name,
      ...(nickname ? { nickname } : {}),
      subjects: [
        ...(f.player_tag
          ? [{ tag: f.player_tag, kind: "player", name: f.player_name }]
          : []),
        ...(clan ? [{ tag: f.clan_tag, kind: "clan", name: f.clan_name }] : []),
      ],
      at: iso(f.occurred_at),
      observed_at: iso(f.recorded_at),
      ...(f.lifecycle_receipt ? { [LIFECYCLE_RECEIPT]: true } : {}),
      kind: f.fact_type,
      section: "attested",
      facts: {
        ...f.detail,
        ...(f.player_tag
          ? { player_tag: f.player_tag, name: f.player_name }
          : {}),
        // The name beside the tag of who held a place before (9.10.1): a
        // lead changing hands is said with both names.
        ...(f.detail?.previous_player_tag
          ? { previous_name: f.previous_name ?? null }
          : {}),
        ...(f.role_at_departure
          ? { role_at_departure: f.role_at_departure }
          : {}),
        attested_by: {
          app: ATTESTED_SOURCE_NAMES[f.source] ?? f.source,
          player_tag: f.attester_tag,
          name: f.attester_name,
          role: f.attester_role,
        },
        visibility:
          ATTESTED_FACT_TYPES[f.fact_type]?.visibility ?? f.visibility,
      },
      [STORY]: moment("attested_fact", String(f.fact_id)),
    };
  });
}

/**
 * The timeline and its entries for a list of subjects over one window.
 * Player subjects with nothing to say are listed under `quiet` rather than
 * given an entry (§13.4); clan subjects always get one, because a clan's
 * silence is itself the clan's activity. Items are newest first, and
 * the cap keeps the newest.
 */
/** The timeline's cap. The timeline is a stream of what is new, read
 *  newest first by everyone (Jamie, 2026-09-23; contract 7.0.0), so a
 *  window past the cap keeps its newest items and the rest are counted,
 *  not paged: a reader catching up lands on the present. `items` is
 *  newest first. */
export function capTimeline(items, cap = TIMELINE_CAP) {
  return {
    kept: items.slice(0, cap),
    cut: items.slice(cap),
  };
}

export async function buildTimeline(
  db,
  subjects,
  {
    fromMs,
    toMs,
    timezone = "UTC",
    accountId = null,
    pageGameReader = null,
    perf = null,
    filter = null,
    memberTag = null,
    // A person reading with a session or their own consent, not a key
    // (factItems: leaders-only facts). False unless the caller says so.
    interactive = false,
    // No account: the clan's own channel, reading its clan's facts as a
    // member does (factItems).
    clanMember = false,
    // What the window selects by (ledgerWindowSql): what the record
    // learned in it, or what happened in it.
    basis = "observed",
    // Each player entry also carries battles.mode_records. Off for every
    // door: elixir_timeline's entries do not have it.
    modeRecords = false,
    clanStories = false,
    // Players whose highlights the read also serves, with no entry of
    // their own: Clan's Feed passes its current members (slice 8, #766),
    // whose highlights a clan subject alone does not carry.
    highlightTags = [],
    // The account's own administration (claims, recording started or
    // stopped, sign-ins, answers to feedback): served unless the caller
    // says not. Home's feed and the RSS feed leave it out at the read;
    // the bell tells it (2026-11-12). Every other door keeps it.
    accountLines = true,
    // People items (peopleItems): whose account-level activity to serve,
    // `{ accounts, players }`: account ids, and whether the followed
    // players' verifications come too. Null: none (MCP and the feeds that
    // leave Elixir never serve them).
    people = null,
    // Off only for the test that holds a batched read to the per-player
    // one.
    batchPlayers = true,
    // Late captures counted (a clan entry's, with its battles learned
    // after the window, and a player entry's battles.late_captures): off
    // only when the caller serves no entry, only items. A late capture (a
    // battle learned a day or more after it was played) is told at its
    // played time like any other on every read (2026-11-23); a return is
    // never judged from one (timelyOf), and a sitting of nothing else is
    // never sent as news (learnedLate).
    lateCounts = true,
    // Items kept after the filter. TIMELINE_CAP is sized to MCP's result
    // cap; the digest, which keeps no response under it and picks its own
    // few per person, reads further (DIGEST_TIMELINE_CAP), so a busy
    // week's sittings never push a highlight out of the mail.
    cap = TIMELINE_CAP,
    // Followed players' stories from their stored rows (stage 4 of the
    // stored Timeline, 2026-11-25): `{ read, now }`, where `read` is
    // story-store.mjs readPlayersStories (passed in, so this module does
    // not import the store that imports it). A player whose rows are
    // proven current is not built; the rest are, as today. For items-only
    // callers (Home's week): `entries` and `quiet` leave the stored
    // players out. Null: every player is built.
    storedPlayers = null,
    // Followed clans' stories from their stored rows (stage 6 of the
    // stored Timeline, 2026-11-27): `{ read, now }`, where `read` is
    // story-store.mjs readClansStories. A clan whose rows are proven
    // current has its window cut from them for its subject's scope
    // (clanWindowItems) and gets no entry; the rest are built, as today.
    // Never with `memberTag` (a member's own clan view is always built).
    // For items-only callers that pass `lateCounts: false`, as the clan's
    // write does (Home's week). Null: every clan is built.
    storedClans = null,
    // Record, per clan subject, the ids of the items its telling gave
    // (`finished.clan_told`), as `storedClans` does: what Home's shadow
    // attributes a difference by (home-feed.mjs). Never served.
    clanTold = false,
    // A clan's stored telling (buildClanEntry's `stored`): the store's
    // own clan build (story-store.mjs) and nothing else.
    clanStored = false,
  },
) {
  const entries = [];
  const quiet = [];
  const items = [];
  let more = 0;
  // Every item a cap left out, so the caller can say where a reader must
  // continue from (Gym #120) and count only what its filters would show.
  const dropped = [];
  const playerTags = [
    ...new Set(subjects.filter((s) => s.kind !== "clan").map((s) => s.tag)),
  ];
  const clanTags = [
    ...new Set(subjects.filter((s) => s.kind === "clan").map((s) => s.tag)),
  ];
  const fromStore = storedPlayers
    ? await storedSubjectStories(
        db,
        playerTags,
        storedPlayers,
        { fromMs, toMs, basis },
        {
          // Entry items are public; people items and attested facts are
          // read live by buildTimeline (peopleItems, factItems), never
          // from a row.
          visibilities: ["public"],
          omitSections: ["people", "attested"],
        },
      )
    : null;
  // A member's own clan view never reads clan rows: every clan is built.
  const fromClanStore = !storedClans
    ? null
    : memberTag === null
      ? await storedSubjectStories(db, clanTags, storedClans, {
          fromMs,
          toMs,
          basis,
        })
      : {
          items: new Map(),
          written: new Map(),
          counts: {
            stored: 0,
            computed: clanTags.length ? { member: clanTags.length } : {},
            ms: 0,
          },
        };
  // Per clan tag, the ids its items carried (built or cut): a Map of its
  // own, never shared with a player's (a player and a clan tag can be one
  // string).
  const told =
    storedClans || clanTold
      ? new Map(clanTags.map((tag) => [tag, new Set()]))
      : null;
  const tellClan = (tag, list) => {
    if (!told) return;
    for (const it of list) told.get(tag)?.add(idOf(it));
  };
  const builtTags = fromStore
    ? playerTags.filter((t) => !fromStore.items.has(t))
    : playerTags;
  // Two players or more read their battles, profiles and names in one
  // batch (G1, 2026-11-12); one player reads alone, as it always did.
  const batch =
    batchPlayers && builtTags.length > 1
      ? await timed(perf, "players.batch", () =>
          prefetchPlayers(db, builtTags, { fromMs, toMs, basis }),
        )
      : null;
  for (const s of subjects) {
    const stored = s.kind !== "clan" ? fromStore?.items.get(s.tag) : null;
    if (stored) {
      // Where buildPlayerEntry puts the reader's nickname: on every item.
      items.push(
        ...saidStories(stored).map((it) =>
          s.nickname ? { ...it, nickname: s.nickname } : { ...it },
        ),
      );
      continue;
    }
    if (s.kind === "clan") {
      const rows = fromClanStore?.items.get(s.tag);
      if (rows) {
        // The window cut for this reader's scope, at the clan's place in
        // the loop, as a build's items would come; no entry.
        const cut = clanWindowItems(rows, {
          fromMs,
          toMs,
          basis,
          scope: s.scope,
        });
        items.push(...cut.items);
        more += cut.more;
        dropped.push(...cut.dropped);
        tellClan(s.tag, cut.items);
        tellClan(s.tag, cut.dropped);
        continue;
      }
      const built = await buildClanEntry(db, {
        tag: s.tag,
        scope: s.scope,
        fromMs,
        toMs,
        timezone,
        perf,
        memberTag,
        basis,
        lateCounts,
        stored: clanStored,
      });
      entries.push(built.entry);
      items.push(...built.items);
      more += built.more;
      dropped.push(...(built.dropped ?? []));
      tellClan(s.tag, built.items);
      tellClan(s.tag, built.dropped ?? []);
      continue;
    }
    const built = await buildPlayerEntry(db, {
      tag: s.tag,
      relationship: s.relationship ?? null,
      nickname: s.nickname ?? null,
      fromMs,
      toMs,
      timezone,
      perf,
      basis,
      modeRecords,
      prefetched: batch?.get(s.tag) ?? null,
      lateCounts,
    });
    const e = built.entry;
    // A moment item is something said, whatever the entry counts: a
    // player whose window held only a season's finish, a maxed card or a
    // deck switch was listed quiet and their item dropped (found 13.8.0).
    // A promotion or a war week alone is something said too (13.10.0).
    // The one item an entry builds while saying nothing is a quiet
    // crossing; saidStories says the same of a player's stored rows.
    const said =
      built.items.some(
        (it) =>
          PLAYER_MOMENT_KINDS.includes(it.kind) ||
          it.kind === "member_role_changed" ||
          it.kind === "war_week_played" ||
          it.kind === "week_form",
      ) ||
      built.items.some(
        (it) =>
          it.evidence?.kind === "crossing" &&
          it.evidence.status === "proved" &&
          it.evidence.attachment_revision > 1,
      ) ||
      e.battles.played > 0 ||
      e.notables.length > 0 ||
      e.clan.changes.length > 0 ||
      e.collection.unlocked.items.length > 0 ||
      e.collection.forms_unlocked.items.length > 0;
    if (said) {
      entries.push(e);
      items.push(...built.items);
    } else
      quiet.push({
        tag: e.subject_tag,
        name: e.name,
        nickname: e.nickname,
        relationship: e.relationship,
        days_quiet: e.presence.days_quiet,
        days_since_poll: e.presence.days_since_poll,
      });
  }
  if (accountLines)
    items.push(...(await accountItems(db, accountId, fromMs, toMs)));
  if (people)
    items.push(
      ...(await peopleItems(db, {
        accounts: people.accounts ?? [],
        playerTags: people.players ? playerTags : [],
        fromMs,
        toMs,
      })),
    );
  items.push(
    ...(await highlightItems(db, subjects, {
      accountId,
      fromMs,
      toMs,
      basis,
      alsoTags: highlightTags,
    })),
  );
  if (pageGameReader) {
    items.push(
      ...(await readFactItems(db, subjects, {
        fromMs,
        toMs,
        basis,
        inClan: [],
        leads: [],
        playerTags: subjects
          .filter((s) => s.kind === "player")
          .map((s) => s.tag),
        dropReader: pageGameReader,
        onlyDrop: true,
      })),
    );
  }
  items.push(
    ...(await factItems(db, subjects, {
      accountId,
      fromMs,
      toMs,
      interactive,
      clanMember,
      basis,
    })),
  );
  const finished = await finishTimeline(db, tellItems(items), {
    subjects,
    accountId,
    clanStories,
    filter,
    fromMs,
    toMs,
    timezone,
    basis,
    cap,
    more,
    dropped,
    entries,
    quiet,
  });
  if (fromStore) {
    finished.stored_players = fromStore.counts;
    // Which players were served from rows, and when each was written:
    // the shadow's causes (home-feed.mjs compareWeeks). Never logged.
    finished.stored_written = fromStore.written;
    // Players served as written (asWritten), whose write the caller
    // wakes. Never logged.
    if (fromStore.behind.length) finished.stored_behind = fromStore.behind;
  }
  if (fromClanStore) {
    finished.stored_clans = fromClanStore.counts;
    // Which clans were served from rows, and when each was written: a
    // Map of its own, keyed by clan tag. Never logged.
    finished.stored_clans_written = fromClanStore.written;
    if (fromClanStore.behind?.length)
      finished.stored_clans_behind = fromClanStore.behind;
  }
  if (told) finished.clan_told = told;
  return finished;
}

/** Where a stored read's own time and statements end (stage 4). */
const STORED_READ_STATEMENT_MS = 500;

/**
 * The stored rows of `tags` for one window, through `read`
 * (readPlayersStories, or readClansStories for clans) under a statement
 * budget, with `extra` options for the read. Answers
 * `{ items: Map(tag -> items), written: Map(tag -> ms), counts }`, the
 * counts `{ stored, computed: { <reason>: n }, ms }` and, when the read
 * failed, `error` (its class, never its message). A failed read serves
 * nothing: every subject is built, under reason `error`.
 */
async function storedSubjectStories(
  db,
  tags,
  {
    read,
    now = Date.now(),
    statementMs = STORED_READ_STATEMENT_MS,
    // Home's direct read (2026-11-28): its own probe budget, and the
    // refusals it serves as written (readPlayersStories' asWritten).
    probesMs = undefined,
    asWritten = undefined,
  },
  { fromMs, toMs, basis },
  extra = {},
) {
  const started = Date.now();
  const out = {
    items: new Map(),
    written: new Map(),
    // Tags served as written (`asWritten`), whose write the caller wakes.
    behind: [],
    counts: { stored: 0, computed: {}, ms: 0 },
  };
  const computed = (reason) => {
    out.counts.computed[reason] = (out.counts.computed[reason] ?? 0) + 1;
  };
  if (!tags.length) return out;
  try {
    const answers = await read(db, tags, {
      fromMs,
      toMs,
      basis,
      ...extra,
      ...(probesMs === undefined ? {} : { probesMs }),
      ...(asWritten === undefined ? {} : { asWritten }),
      now,
      statementMs,
    });
    for (const tag of tags) {
      const a = answers.get(tag);
      if (a?.ok) {
        out.items.set(tag, a.items);
        out.written.set(tag, Date.parse(a.written_at));
        out.counts.stored += 1;
        if (a.behind) {
          out.behind.push(tag);
          const w = (out.counts.as_written ??= {});
          w[a.behind] = (w[a.behind] ?? 0) + 1;
        }
      } else computed(a?.reason ?? "missing");
    }
  } catch (err) {
    out.items.clear();
    out.written.clear();
    out.behind = [];
    out.counts = { stored: 0, computed: { error: tags.length }, ms: 0 };
    out.counts.error = err?.code ?? err?.name ?? "error";
  }
  out.counts.ms = Date.now() - started;
  return out;
}

/** The story fields of a built item, first on it: its id and revision
 *  from what its builder named (STORY), or, for an item no builder named
 *  (none today), the story its dedupe key says. */
const told = (it) => {
  const { [STORY]: named, ...rest } = it;
  const story = named ?? moment("item", dedupeKey(it));
  return {
    id: story.id ?? storyId(...story.key),
    revision: story.revision ?? 1,
    ...rest,
  };
};

/** Built items as stories: in the order they happened, each saying when
 *  the record observed it, repeats collapsed, told (their ids), and a
 *  crossing's late proof folded into its original observation. */
function tellItems(built) {
  let items = [...built];
  items.sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
  // The same moment written twice (feedback #48, still in the 09-14
  // ledger rows, Gym #121): identical subject, kind and facts is one
  // moment, kept at its first instant. Nothing is deleted; the read
  // serves it once.
  // Every item says when the record observed it; an item that is not a
  // polled moment (a battle session, a join) was observed at its instant.
  for (const it of items) it.observed_at ??= it.at;
  items = collapseRepeats(items);
  // The story fields, after the dedupe (#111), first on each item.
  items = items.map(told);
  // A late proof and its original observation are one moment. Keep the
  // latest evidence under the original id, including legacy duplicate rows.
  const origins = new Map();
  return items.filter((it) => {
    if (!it.evidence || it.evidence.kind !== "crossing") return true;
    const key = `${it.subject_tag}|${it.id}`;
    const kept = origins.get(key);
    if (!kept) {
      origins.set(key, it);
      return true;
    }
    if (
      it.evidence.observed_at > kept.evidence.observed_at ||
      (it.evidence.status === "proved" && kept.evidence.status !== "proved")
    )
      Object.assign(kept, it);
    return false;
  });
}

/** A told timeline as a door serves it: the caller's filter, one item
 *  per story, newest first by sort_at, the cap cut in the order the basis
 *  selects by, and each kept item finished for the reader. buildTimeline
 *  and a read of stored stories (storedTimeline) end here alike. */
async function finishTimeline(
  db,
  input,
  {
    subjects,
    accountId = null,
    clanStories = false,
    filter = null,
    fromMs,
    toMs,
    timezone,
    basis,
    cap,
    more = 0,
    dropped = [],
    entries = [],
    quiet = [],
  },
) {
  let items = input;
  // The caller's filter (kinds, sections, a member) applies BEFORE the
  // cap (Gym #244: the cap counted items the filter then removed, so a
  // filtered reader got 18 of 50 items and a busy-window note).
  if (clanStories && accountId)
    items = await clanStoriesFor(db, items, subjects, {
      accountId,
      fromMs,
      toMs,
      timezone,
      basis,
    });
  if (filter) items = items.filter(filter);
  // One item per story (#374): a member followed as a player and seen on
  // their clan's timeline was two items under one id.
  items = mergeStories(items);
  for (const it of items) it.sort_at = sortAt(it);
  // Served newest first by when the story last moved (sort_at). Stories
  // that moved at one instant go by when each happened, then by id: a
  // total order, so a read of stored rows (storedTimeline), which carry
  // no build order, serves what a build serves.
  const sortMs = (it) => Date.parse(it.sort_at ?? it.at);
  items.sort(
    (a, b) =>
      sortMs(b) - sortMs(a) ||
      (a.at ?? "").localeCompare(b.at ?? "") ||
      String(a.id).localeCompare(String(b.id)),
  );
  // The cap cuts in the order the window SELECTS by (Gym #317): cut by
  // `at`, an item learned 17 h late was the oldest left out, its
  // observed_at became the boundary, and a continuation to that instant
  // held the same item and served nothing, forever. An occurred read
  // selects by sort_at, so it cuts by it. Display order stays sort_at.
  const pageMs = basis === "occurred" ? sortMs : observedOf;
  const { kept, cut } = capTimeline(
    [...items].sort((a, b) => pageMs(b) - pageMs(a)),
    cap,
  );
  const keptSet = new Set(kept);
  dropped.push(...cut);
  items = items.filter((it) => keptSet.has(it));
  for (const it of items) finishItem(it, { fromMs, basis, timezone });
  return {
    window: { from: iso(fromMs), to: iso(toMs) },
    timeline: items,
    timeline_more: more + cut.length,
    timeline_dropped: dropped.map((it) => {
      const t = it.id === undefined ? told(it) : it;
      t.sort_at ??= sortAt(t);
      return t;
    }),
    entries,
    quiet,
  };
}

/**
 * One player's stored stories as a build of the same window tells them.
 * buildTimeline lists a player quiet, and drops what their entry built,
 * when the entry says nothing in the window (its `said`). The one item an
 * entry builds while saying nothing is a quiet crossing, so a crossing is
 * told only beside another story of the entry's. The store's 35-day build
 * holds battles a week's read does not, so a row can hold a crossing a
 * week's build would drop: this drops it. An attested fact is not the
 * entry's (factItems). Takes items or rows: it reads `kind` and `section`.
 */
export function saidStories(stories) {
  const said = stories.some(
    (s) => s.kind !== "quiet_crossed" && s.section !== "attested",
  );
  return said ? stories : stories.filter((s) => s.kind !== "quiet_crossed");
}

/**
 * One player's timeline from their stored stories (stage 3 of the stored
 * Timeline, 2026-11-24): what buildTimeline answers for that one player
 * subject, from `stored` (story-store.mjs readSubjectStories' items, as
 * the builder finished them) in place of a build. What the store never
 * holds is read live, as the builder reads it: with `people.players`, the
 * player's verification (peopleItems: an account's claim, which can be
 * removed at any time); with `pageGameReader`, the player's completed
 * Drop games that reader may see. A crossing the window's build would
 * not tell is dropped (saidStories). Then the builder's own tail
 * (finishTimeline): the caller's filter, sort_at, newest first in its one
 * total order, the cap and the reader's zone. `entries` and `quiet` are
 * empty: the store keeps items only. A battle_highlight is never stored
 * and never added, so `timeline_more` here does not count highlights past
 * the cap (the player page drops them anyway).
 */
export async function storedTimeline(
  db,
  tag,
  stored,
  {
    fromMs,
    toMs,
    timezone = "UTC",
    basis = "occurred",
    people = null,
    pageGameReader = null,
    filter = null,
    cap = TIMELINE_CAP,
  },
) {
  const subjects = [
    { kind: "player", tag, relationship: null, nickname: null },
  ];
  const live = [];
  if (people?.players)
    live.push(
      ...(await peopleItems(db, {
        accounts: [],
        playerTags: [tag],
        fromMs,
        toMs,
      })),
    );
  if (pageGameReader)
    live.push(
      ...(await readFactItems(db, subjects, {
        fromMs,
        toMs,
        basis,
        inClan: [],
        leads: [],
        playerTags: [tag],
        dropReader: pageGameReader,
        onlyDrop: true,
      })),
    );
  return finishTimeline(db, [...saidStories(stored), ...tellItems(live)], {
    subjects,
    filter,
    fromMs,
    toMs,
    timezone,
    basis,
    cap,
  });
}

/** A story's id, told or not yet (its STORY). */
const idOf = (it) =>
  String(
    it.id ?? it[STORY]?.id ?? (it[STORY]?.key ? storyId(...it[STORY].key) : ""),
  );
/** A clan's member moments as its cap takes them: newest first, then by
 *  story id (2026-11-26), one order for a build and for stored rows. */
const memberMomentOrder = (a, b) =>
  (b.at ?? "").localeCompare(a.at ?? "") || idOf(a).localeCompare(idOf(b));

const inWindow = (instant, fromMs, toMs) => {
  const t = Date.parse(instant);
  return t > fromMs && t <= toMs;
};
const unsuperset = ({ [SUPERSET]: _s, ...it }) => it;
/** Kinds an activity-scope clan never tells: buildClanEntry reads
 *  presence for comprehensive clans only. */
const PRESENCE_KINDS = new Set(["quiet_crossed", "returned"]);

/**
 * A clan's stored standout as a window's build tells it (stage 5 of the
 * stored Timeline, 2026-11-26), or null when the window learned none of
 * its crossings. A build keeps a standout when a rung was crossed by a
 * battle the window selects: played in it (occurred) or learned in it
 * (observed). Its `at` is the first such crossing's battle, its
 * `observed_at` the latest of their learned instants, and `facts.newly`
 * their labels; everything else is the sitting's and the same in any
 * window. The stored item keeps every crossing (SUPERSET) for this.
 */
export function standoutInWindow(item, { fromMs, toMs, basis }) {
  const newly = (item[SUPERSET]?.crossings ?? []).filter((c) =>
    basis === "occurred"
      ? inWindow(c.at, fromMs, toMs)
      : c.learned_at !== null && inWindow(c.learned_at, fromMs, toMs),
  );
  if (!newly.length) return null;
  return {
    ...item,
    at: newly[0].at,
    observed_at: iso(
      Math.max(...newly.map((c) => Date.parse(c.learned_at ?? c.at))),
    ),
    facts: { ...item.facts, newly: newly.map((c) => c.label) },
  };
}

/**
 * One window of a clan's stored items (restoredItem's, SUPERSET kept), as
 * buildClanEntry would select it for a reader of `scope`, with
 * buildTimeline's `more` and `dropped`. Pure: each kind by the instant
 * its build selects by.
 *
 *  - The ledger (roster and war): observed, its row's window_end in the
 *    window; occurred, `at` in it and window_end after `from`.
 *  - Member moments: observed, `observed_at` in the window; occurred,
 *    `at` in it and `observed_at` after `from`. Then MEMBER_MOMENTS_CAP,
 *    in the builder's order (memberMomentOrder).
 *  - Standouts: standoutInWindow.
 *  - Returns: observed, the instant the record learned the battle that
 *    ended the gap, which is the item's `observed_at`; occurred, `at`.
 *  - Quiet crossings: `at`, on either basis.
 *
 * An activity-scope reader gets no presence (quiet_crossed, returned).
 * What a window's build decides that rows cannot hold (the note lists
 * it) is left to the comparison.
 */
export function clanWindowItems(
  items,
  { fromMs, toMs, basis, scope = "comprehensive" },
) {
  const occurred = basis === "occurred";
  const kept = [];
  const moments = [];
  for (const it of items) {
    if (scope !== "comprehensive" && PRESENCE_KINDS.has(it.kind)) continue;
    const sup = it[SUPERSET];
    if (it.kind === "session_standout") {
      const told = standoutInWindow(it, { fromMs, toMs, basis });
      if (told) kept.push(unsuperset(told));
    } else if (it.kind === "returned") {
      const learned = sup?.learned_at ?? it.at;
      if (inWindow(occurred ? it.at : learned, fromMs, toMs))
        kept.push(
          unsuperset({ ...it, observed_at: occurred ? it.at : learned }),
        );
    } else if (sup?.window_end) {
      if (
        occurred
          ? inWindow(it.at, fromMs, toMs) && Date.parse(sup.window_end) > fromMs
          : inWindow(sup.window_end, fromMs, toMs)
      )
        kept.push(unsuperset(it));
    } else if (it.section === "standouts") {
      const seen = it.observed_at ?? it.at;
      if (
        occurred
          ? inWindow(it.at, fromMs, toMs) && Date.parse(seen) > fromMs
          : inWindow(seen, fromMs, toMs)
      )
        moments.push(unsuperset(it));
    } else if (inWindow(it.at, fromMs, toMs)) kept.push(unsuperset(it));
  }
  moments.sort(memberMomentOrder);
  return {
    items: [...kept, ...moments.slice(0, MEMBER_MOMENTS_CAP)],
    more: Math.max(0, moments.length - MEMBER_MOMENTS_CAP),
    dropped: moments.slice(MEMBER_MOMENTS_CAP),
  };
}

/**
 * One clan's timeline for a window from its stored items (stage 5,
 * 2026-11-26): clanWindowItems, then the builder's own tail
 * (finishTimeline). Compared with a build in shadow (story-clans.mjs);
 * no door serves it yet. Entries and quiet are empty.
 */
export async function storedClanTimeline(
  db,
  tag,
  stored,
  {
    fromMs,
    toMs,
    basis,
    scope = "comprehensive",
    timezone = "UTC",
    filter = null,
    cap = TIMELINE_CAP,
  },
) {
  const cut = clanWindowItems(stored, { fromMs, toMs, basis, scope });
  return finishTimeline(db, cut.items, {
    subjects: [{ kind: "clan", tag, scope }],
    filter,
    fromMs,
    toMs,
    timezone,
    basis,
    cap,
    more: cut.more,
    dropped: cut.dropped,
  });
}

const observedOf = (it) => Date.parse(it.observed_at ?? it.at);

/** The instant a story sorts by: a sitting's last battle (it moved
 *  then), every other item's own instant. */
const SITTINGS = new Set(["battle_session", "session_standout"]);
const sortAt = (it) =>
  SITTINGS.has(it.kind) && it.facts?.ended_at ? it.facts.ended_at : it.at;

/** The instant a reader sees beside an item, and sorts it by: every door's
 *  one rule, so the order and the time shown cannot disagree. */
export const shownAt = (it) => it.sort_at ?? sortAt(it) ?? "";

/** Which copy of a story tells it: the richer kind, then the copy whose
 *  facts say more. */
const KIND_RANK = { session_standout: 1, member_joined: 1, member_left: 1 };
const copyRank = (it) => [
  KIND_RANK[it.kind] ?? 0,
  Object.keys(it.facts ?? {}).length,
];
const isPlayerCopy = (it) =>
  Boolean(it.subject_tag) &&
  it.subjects?.[0]?.kind === "player" &&
  it.subjects[0].tag === it.subject_tag;

/**
 * Copies of one story (one id) become one item: the richer copy's kind
 * and facts, every subject either copy names (players first, then
 * clans), the highest revision, the latest observation and the latest
 * evidence. subject_tag is the player when the reader follows the
 * player, else the clan whose timeline holds it.
 */
export function mergeStories(items) {
  const byId = new Map();
  const out = [];
  for (const it of items) {
    const kept = byId.get(it.id);
    if (!kept) {
      byId.set(it.id, it);
      out.push(it);
      continue;
    }
    const [ra, rb] = [copyRank(kept), copyRank(it)];
    const better = rb[0] > ra[0] || (rb[0] === ra[0] && rb[1] > ra[1]);
    const base = better ? it : kept;
    const other = better ? kept : it;
    const player = [kept, it].find(isPlayerCopy);
    const subjects = [];
    for (const sub of [...(base.subjects ?? []), ...(other.subjects ?? [])])
      if (!subjects.some((x) => x.tag === sub.tag && x.kind === sub.kind))
        subjects.push(sub);
    subjects.sort(
      (a, b) => (a.kind === "player" ? 0 : 1) - (b.kind === "player" ? 0 : 1),
    );
    const evidenceFrom =
      (other.evidence?.count ?? -1) > (base.evidence?.count ?? -1) ||
      (other.evidence?.count === base.evidence?.count &&
        (other.evidence?.observed_at ?? "") >
          (base.evidence?.observed_at ?? ""))
        ? other
        : base;
    const merged = {
      ...base,
      subject_tag: (player ?? base).subject_tag,
      subject_name: (player ?? base).subject_name,
      subjects,
      revision: Math.max(base.revision ?? 1, other.revision ?? 1),
      observed_at:
        observedOf(other) > observedOf(base)
          ? other.observed_at
          : base.observed_at,
      ...(evidenceFrom.evidence
        ? {
            evidence: evidenceFrom.evidence,
            [EVIDENCE]: evidenceFrom[EVIDENCE],
          }
        : {}),
    };
    const nickname = player?.nickname ?? base.nickname ?? other.nickname;
    delete merged.nickname;
    if (nickname) merged.nickname = nickname;
    for (const k of Reflect.ownKeys(kept)) delete kept[k];
    Object.assign(kept, merged);
  }
  return out;
}

/** Who may see an item, by its source (DECISIONS: leaders-only items and
 *  the account's own administration never leave Elixir; attested facts
 *  by their type's rule): public is the game record; clan and player are
 *  the attested rules; leaders and owner never publish. */
export function itemVisibility(it) {
  if (it.clan_story?.reported_only) return "clan";
  if (it.section === "account") return "owner";
  if (it.section === "people") return "member";
  if (it.section === "attested")
    return ATTESTED_FACT_TYPES[it.kind]?.visibility ?? "owner";
  return "public";
}
const PUBLISHABLE = new Set(["public", "clan", "player"]);
/** Whether an item may leave Elixir (cross-posting reads this, server
 *  side): usable as a buildTimeline filter, before the item is finished. */
export const isPublishable = (it) =>
  !it[LIFECYCLE_RECEIPT] &&
  it.kind !== "drop_game" &&
  // An away is the clan's to see in Elixir (2026-11-24), never posted
  // out of it, as it was not while it was the leaders' alone.
  it.kind !== "member_away" &&
  PUBLISHABLE.has(itemVisibility(it));

/** The local reading of an instant in the reader's zone. */
export function localOf(isoAt, timeZone) {
  const d = new Date(isoAt);
  const parts = (tz) =>
    Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      })
        .formatToParts(d)
        .map((x) => [x.type, x.value]),
    );
  let tz = timeZone;
  let p;
  try {
    p = parts(tz);
  } catch {
    tz = "UTC";
    p = parts(tz);
  }
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}`,
    weekday: p.weekday,
    tz,
  };
}

/** The fields every served item carries beside its story (#373-#376):
 *  its instants in three forms, whether a poller learned it late, who
 *  may see it, its facts' schema, and its time-free sentence. */
function finishItem(it, { fromMs, basis, timezone }) {
  it.sort_at ??= sortAt(it);
  // The time a reader is shown is the time the feed sorts by, so rows never
  // read out of order. `at` stays what happened first (a sitting's first
  // battle); `facts.started_at` and `facts.ended_at` say both.
  const shown = shownAt(it);
  it.at_unix = Math.floor(Date.parse(shown) / 1000);
  it.local = localOf(shown, timezone);
  // Happened before the window that selected it: an observed read
  // learned it late (it belongs to an earlier day's story).
  it.late = basis === "observed" && Date.parse(it.sort_at) <= fromMs;
  it.visibility = itemVisibility(it);
  it.publishable = isPublishable(it);
  it.schema = itemSchema(it.kind);
  it.text = it.clan_story?.reported_only
    ? it.clan_story.lines.join("\n\n")
    : itemText(it, timezone);
}

/**
 * Whether a window could hold a timeline item, without building it
 * (skip_empty, 11.7.0). A poll that finds nothing should cost one
 * statement, not a build: on 2026-10-09 the three Discord agents' polls
 * were 89% of MCP calls, 96% of them empty, each paying ~24 queries.
 *
 * One column per item source in buildTimeline, each a superset of what
 * that source can serve, so "false everywhere" proves an empty timeline
 * and "true" only means build it. A source missed here is a lost post,
 * which is worse than a slow poll: every kind in ITEM_KINDS belongs to a
 * source below, and the test walks them all. A source is checked only
 * when the caller's `kinds` keeps one of its kinds (the kinds filter
 * runs before the cap, so a kind it drops cannot change the answer);
 * `sections` is not consulted, which errs toward building.
 *
 * Two sources are time, not rows: a quiet rung is crossed when the days
 * since a battle reach it, so the check asks for a battle a rung before
 * the window with nothing after it until the rung.
 */
export const NEWS_SOURCES = {
  // buildPlayerEntry: sessions from battles learned in the window, and a
  // return, which needs one of them.
  player_battles: ["battle_session", "returned"],
  player_moments: PLAYER_MOMENT_KINDS,
  // Joins and leaves; a promotion and a war week read the clans the
  // player has been in (13.10.0).
  player_clan_moves: [
    "clan_joined",
    "clan_left",
    "member_role_changed",
    "war_week_played",
  ],
  player_quiet: ["quiet_crossed"],
  // A closed game week's form (15.3.0): the weekly run's stored readings
  // (0311), learned when it wrote them.
  player_week_form: ["week_form"],
  // highlightItems: a followed player's highlights posted or edited in
  // the window.
  player_highlights: ["battle_highlight"],
  // buildClanEntry: the ledger (role_changed is served as
  // member_role_changed), member moments, sessions and returns from
  // member battles the window learned, and quiet rungs.
  clan_ledger: [
    "member_joined",
    "member_left",
    "member_role_changed",
    "bracket_observed",
    "race_finished",
    "week_resolved",
  ],
  clan_member_moments: CLAN_MEMBER_MOMENT_KINDS,
  clan_member_battles: ["session_standout", "battle_session", "returned"],
  clan_quiet: ["quiet_crossed"],
  // accountItems serves account_<kind>; factItems the attested kinds.
  account: ["account_*"],
  attested: ATTESTED_FACT_KINDS,
};

export async function timelineNews(
  db,
  subjects,
  { fromMs, toMs, accountId = null, kinds = null, lifecycle = false },
) {
  const wants = (source) =>
    !kinds ||
    source === "clan_lifecycle" ||
    NEWS_SOURCES[source].some((k) =>
      k === "account_*"
        ? kinds.some((x) => x.startsWith("account_"))
        : kinds.includes(k),
    );
  const players = subjects.filter((s) => s.kind === "player").map((s) => s.tag);
  const clans = subjects.filter((s) => s.kind === "clan").map((s) => s.tag);
  const comprehensive = subjects
    .filter(
      (s) =>
        s.kind === "clan" && (s.scope ?? "comprehensive") === "comprehensive",
    )
    .map((s) => s.tag);
  const inWindow = (col) =>
    `${col} >= ${ts(fromMs + 1)} and ${col} < ${ts(toMs + 1)}`;
  // A battle `r` days before the window with none after it until the rung
  // (presenceOf and the clan's battle gaps: a crossing at battle + r in
  // (from, to] whose gap is still open there). Lateral per tag and rung,
  // so each is a range on battle_participant_player_time_cover: joined
  // to the tag set with the rung's bounds, the planner scanned the whole
  // table (512 ms of a 526 ms check, live on 2026-10-10).
  const quietSql = (tagsSql) =>
    `exists (select 1 from (${tagsSql}) as t(player_tag)
       cross join unnest(array[${QUIET_RUNGS_DAYS.join(", ")}]) as r(days)
       cross join lateral (
         select bp.battle_time from battle_participant bp
          where bp.player_tag = t.player_tag
            and bp.battle_time > ${ts(fromMs)} - make_interval(days => r.days)
            and bp.battle_time <= ${ts(toMs)} - make_interval(days => r.days)) bp
      where not exists (select 1 from battle_participant nx
                         where nx.player_tag = t.player_tag
                           and nx.battle_time > bp.battle_time
                           and nx.battle_time <= bp.battle_time + make_interval(days => r.days)))`;
  const members = (tagsParam, extra = "") =>
    `select cm.player_tag from clan_membership cm
      where cm.clan_tag = any(${tagsParam}) and cm.joined_observed_at < ${ts(toMs + 1)}${extra}`;
  const checks = {
    // A battle played before a day ahead of the window is a late capture,
    // told at its played time (2026-11-23): asked off the created_at
    // index, as the entry reads it (learnedEarlierSql).
    player_battles:
      players.length &&
      `(exists (select 1 from battle_participant bp join battle b on b.battle_id = bp.battle_id
                where bp.player_tag = any(p.players)
                  and bp.battle_time >= ${ts(fromMs - DAY_MS)} and bp.battle_time < ${ts(toMs + 1)}
                  and ${inWindow("b.created_at")})
        or exists (select 1 from (${learnedEarlierSql(fromMs, toMs)}) e
                    where exists (select 1 from battle_participant bp
                                   where bp.battle_id = e.battle_id
                                     and bp.player_tag = any(p.players))))`,
    player_moments:
      players.length &&
      `exists (select 1 from player_event pe
                where pe.player_tag = any(p.players) and pe.event_type = any(p.moment_kinds)
                  and ${inWindow("coalesce(pe.evidence_observed_at, pe.window_end)")})`,
    player_clan_moves:
      players.length &&
      `(exists (select 1 from clan_membership cm
                where cm.player_tag = any(p.players)
                  and ((${inWindow("cm.joined_observed_at")}) or (${inWindow("cm.left_observed_at")})))
        or exists (select 1 from clan_membership cm
                    join clan_event e on e.clan_tag = cm.clan_tag
                   where cm.player_tag = any(p.players)
                     and e.event_type = 'role_changed' and e.player_tag = cm.player_tag
                     and ${inWindow("e.window_end")})
        or exists (select 1 from war_participation wp
                    join clan_event e
                      on e.clan_tag = wp.clan_tag and e.event_type = 'week_resolved'
                     and e.war_season_id = wp.season_id and e.section_index = wp.section_index
                   where wp.player_tag = any(p.players) and wp.decks_used > 0
                     and ${inWindow("e.window_end")}))`,
    player_quiet: players.length && quietSql("select unnest(p.players)"),
    player_week_form:
      players.length &&
      `exists (select 1 from player_week_form f
                where f.player_tag = any(p.players) and ${inWindow("f.computed_at")})`,
    player_highlights:
      players.length &&
      // Observed when its words last changed: a post, or an edit (0240).
      `exists (select 1 from account_post h
                 join account au on au.account_id = h.account_id
                   and au.kind = 'person' and au.status = 'approved'
                where h.player_tag = any(p.players) and h.battle_id is not null
                  and h.status = 'visible' and ${postReaderAllowsSql("h", "p.account_id")}
                  and ${inWindow("coalesce(h.updated_at, h.created_at)")})`,
    clan_ledger:
      clans.length &&
      `exists (select 1 from clan_event e
                where e.clan_tag = any(p.clans) and e.event_type = any(p.ledger_kinds)
                  and ${inWindow("e.window_end")})`,
    clan_member_moments:
      clans.length &&
      `exists (select 1 from player_event pe
                join clan_membership cm on cm.player_tag = pe.player_tag
                 and cm.clan_tag = any(p.clans) and cm.left_observed_at is null
                where pe.event_type = any(p.clan_moment_kinds)
                  and ${inWindow("coalesce(pe.evidence_observed_at, pe.window_end)")})`,
    // Standouts and a member's sessions read battles in the clan; a return
    // reads a member's battles wherever they were played, back to the
    // deepest rung, so both are asked.
    clan_member_battles:
      clans.length &&
      `(exists (select 1 from battle b join battle_participant bp on bp.battle_id = b.battle_id
                where ${inWindow("b.created_at")}
                  and bp.battle_time > ${ts(fromMs - QUIET_RUNGS_DAYS.at(-1) * DAY_MS)}
                  and bp.battle_time < ${ts(toMs + 1)}
                  and (bp.clan_tag = any(p.clans)
                       or bp.player_tag in (${members("p.clans")})))
        or exists (select 1 from (${learnedEarlierSql(fromMs, toMs)}) e
                    where exists (select 1 from battle_participant bp
                                   where bp.battle_id = e.battle_id
                                     and bp.clan_tag = any(p.clans))))`,
    clan_quiet:
      comprehensive.length &&
      quietSql(
        members(
          "p.comprehensive",
          ` and (cm.left_observed_at is null or cm.left_observed_at > ${ts(fromMs)})`,
        ),
      ),
    account:
      accountId &&
      `exists (select 1 from account_event
                where account_id = p.account_id and ${inWindow("created_at")})`,
    attested:
      (players.length || clans.length) &&
      `exists (select 1 from attested_fact f
                where ${inWindow("f.recorded_at")}
                  and ((f.subject_kind = 'clan' and f.clan_tag = any(p.clans))
                    or (f.subject_kind = 'player' and f.player_tag = any(p.players))))`,
    // With `lifecycle` (a clan's stored stories, 2026-11-26): an occasion
    // bound to a roster observation renames its ledger story
    // (firstEventIds).
    clan_lifecycle:
      lifecycle &&
      clans.length &&
      `exists (select 1 from clan_lifecycle l
                where l.clan_tag = any(p.clans) and ${inWindow("l.observed_at")})`,
  };
  const asked = Object.entries(checks).filter(([k, sql]) => sql && wants(k));
  const sources = Object.fromEntries(
    Object.keys(NEWS_SOURCES).map((k) => [k, false]),
  );
  if (lifecycle) sources.clan_lifecycle = false;
  if (asked.length) {
    const {
      rows: [row],
    } = await db.query(
      // Every parameter typed once, here (pg-param-type-from-first-use).
      `select ${asked.map(([k, sql]) => `${sql} as ${k}`).join(",\n")}
         from (select $1::text[] as players, $2::text[] as clans,
                      $3::text[] as comprehensive, $4::text[] as moment_kinds,
                      $5::text[] as ledger_kinds, $6::uuid as account_id,
                      $7::text[] as clan_moment_kinds) p`,
      [
        players,
        clans,
        comprehensive,
        PLAYER_MOMENT_KINDS,
        CLAN_LEDGER_KINDS,
        accountId,
        CLAN_MEMBER_MOMENT_KINDS,
      ],
    );
    for (const [k] of asked) sources[k] = row[k] === true;
  }
  return { any: Object.values(sources).some(Boolean), sources };
}

/** Entries only: the ops preview and the console read this shape. */
export async function buildEntries(db, subjects, opts) {
  const out = await buildTimeline(db, subjects, opts);
  return { window: out.window, entries: out.entries, quiet: out.quiet };
}
