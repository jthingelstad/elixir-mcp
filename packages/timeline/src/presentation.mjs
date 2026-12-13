import { observedOf, LIFECYCLE_RECEIPT } from "./identity.mjs";
import { EVIDENCE } from "./story-format.mjs";
import { ATTESTED_FACT_TYPES } from "@elixir-mcp/contracts";
import { itemSchema } from "./schemas.mjs";
import { itemText } from "./summary.mjs";

/** The instant a story sorts by: a sitting's last battle (it moved
 *  then), every other item's own instant. */
const SITTINGS = new Set(["battle_session", "session_standout"]);
export const sortAt = (it) =>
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
export function finishItem(it, { fromMs, basis, timezone }) {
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
