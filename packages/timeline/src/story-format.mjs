/** Server-only provenance. Evidence requests resolve an authorized item first;
 * a caller cannot supply a player, bounds or a battle as authority. */
export const EVIDENCE = Symbol("evidence source");
/** A sitting every battle of which was a late capture (learned a day or
 *  more after it was played; sittingAnchors' `learned_late`). Told at its
 *  played time like any sitting (2026-11-23); never sent as news: the
 *  digest, the Discord cross-post and the clan's Discord leave it out
 *  (learnedLate). Server-only, so MCP's shape does not change. */
export const LEARNED_LATE = Symbol("learned late");
/** Whether an item is a sitting Elixir learned only late: true for a
 *  battle_session or session_standout whose every battle was a late
 *  capture, false for anything else. A send path (mail, push, Discord)
 *  never announces one as if it had just been played. */
export const learnedLate = (item) => item?.[LEARNED_LATE] === true;
/** A sitting's battles in order, for Home's sparkline (slice 7, #765): each
 *  battle's outcome and its crown margin (crowns minus the other side's;
 *  null when the record lacks either). Web-only and never on the wire: JSON
 *  drops a symbol, so MCP's battle_session shape does not change. */
export const SPARK = Symbol("session spark");
/** The battles of a battle_session or session_standout item, in order, or
 *  null for any other item. */
export const sessionSpark = (item) => item?.[SPARK] ?? null;
/** A sitting's deck for the website's deck row (design canvas,
 *  2026-11-13): the most played deck of its most played archetype, as
 *  `{label, cards: [{id, name, form, elixir_cost}]}`. Web-only, like the
 *  spark: MCP's facts keep the labels alone. */
export const DECK = Symbol("session deck");
/** A battle_session or session_standout item's deck, or null. */
export const sessionDeck = (item) => item?.[DECK] ?? null;
/** What a clan's stored story keeps beyond what its build serves
 *  (2026-11-26, stage 5 of the stored Timeline): the instants a window's
 *  build selects it by, so a window can be cut from the 8-day rows
 *  (clanWindowItems). A ledger row's `window_end`; a standout's every
 *  crossing with when it was played and learned; a return's learned
 *  instant. Server-only, never served: clanWindowItems strips it. */
export const SUPERSET = Symbol("clan story superset");
/** A finished item as a stored story keeps it (story-store.mjs): its
 *  server-only fields as plain keys, so they survive JSON. Never served:
 *  `restoredItem` puts them back under their symbols. A row stored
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
