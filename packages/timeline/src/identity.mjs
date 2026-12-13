import { rankedLeagueName } from "@elixir-mcp/record/ranked-leagues";
import { PLAYER_MOMENT_KINDS } from "./sources.mjs";
import { ATTESTED_FACT_KINDS } from "@elixir-mcp/contracts";
import {
  UNTOLD_BADGES,
  TWELVE_WIN_BADGES,
} from "@elixir-mcp/record/badge-names";
import { createHash } from "node:crypto";
import { playerEventOriginSql } from "@elixir-mcp/record/event-origin";

export const MIN_MS = 60_000;
export const RETURN_AFTER_DAYS = 7;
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
export const SESSION_RUNGS = {
  won_in_a_row: [5, 10, 20],
  trophy_net: [150, 300, 500],
  battles: [20, 40],
};
const LIST_CAP = 20;
export const STANDOUT_CAP = 5;
// Items per response, sized to the 48,000-character result cap: 200
// compact items ran 54,766 once every session_standout became an item
// (6.34.0); the rest page through next_cursor.
export const TIMELINE_CAP = 150;
export const MEMBER_MOMENTS_CAP = 100;

/** A league by its name in the game (`@elixir-mcp/record/ranked-leagues`). */
export const leagueName = (n) =>
  n === null || n === undefined ? null : (rankedLeagueName(n) ?? `League ${n}`);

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
export function badgeItemWorthy(row) {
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

export const iso = (v) => (v ? new Date(v).toISOString() : null);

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
export const STORY = Symbol("story");
/** "tl_" and 20 hex characters: 80 bits, about 25 characters on the wire. */
export function storyId(namespace, ...parts) {
  return `tl_${createHash("sha256")
    .update([namespace, ...parts].map(String).join("|"))
    .digest("hex")
    .slice(0, 20)}`;
}
/** The namespaces whose part is a ledger row's id. */
export const LIFECYCLE_RECEIPT = Symbol("lifecycle delivery receipt");
export const LEDGERS = new Set([
  "player_event",
  "clan_event",
  "account_event",
  "attested_fact",
]);
/** A moment that never grows: one story, revision 1. */
export const moment = (namespace, ...parts) => ({ key: [namespace, ...parts] });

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
export async function firstEventIds(db, ledger, rows) {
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
export const ledgerStory = (ledger, firstIds, row) => ({
  ...moment(ledger, firstIds.get(String(row.event_id)) ?? String(row.event_id)),
  ...(ledger === "player_event" && CROSSINGS.has(row.event_type)
    ? { revision: Math.max(1, Number(row.evidence_version) || 1) }
    : {}),
});
export const CROSSINGS = new Set([
  "arena_changed",
  "ranked_promotion",
  "best_trophies_band",
  "career_wins_step",
]);

/** Optional per-query timings for the ops preview (perf is a plain object). */
export async function timed(perf, name, fn) {
  if (!perf) return fn();
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    perf[name] = (perf[name] ?? 0) + Math.round(performance.now() - t0);
  }
}
export const capList = (rows, cap = LIST_CAP) =>
  rows.length > cap
    ? { items: rows.slice(0, cap), more: rows.length - cap }
    : { items: rows, more: 0 };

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
export const dedupeKey = (it) =>
  `${it.subject_tag}|${it.kind}|${ROSTER_KINDS.has(it.kind) ? it.at : ""}|${JSON.stringify(it.facts ?? null)}`;

/** The story fields of a built item, first on it: its id and revision
 *  from what its builder named (STORY), or, for an item no builder named
 *  (none today), the story its dedupe key says. */
export const told = (it) => {
  const { [STORY]: named, ...rest } = it;
  const story = named ?? moment("item", dedupeKey(it));
  return {
    id: story.id ?? storyId(...story.key),
    revision: story.revision ?? 1,
    ...rest,
  };
};

/** A story's id, told or not yet (its STORY). */
const idOf = (it) =>
  String(
    it.id ?? it[STORY]?.id ?? (it[STORY]?.key ? storyId(...it[STORY].key) : ""),
  );
/** A clan's member moments as its cap takes them: newest first, then by
 *  story id (2026-11-26), one order for a build and for stored rows. */
export const memberMomentOrder = (a, b) =>
  (b.at ?? "").localeCompare(a.at ?? "") || idOf(a).localeCompare(idOf(b));

export const inWindow = (instant, fromMs, toMs) => {
  const t = Date.parse(instant);
  return t > fromMs && t <= toMs;
};

export const observedOf = (it) => Date.parse(it.observed_at ?? it.at);
