/**
 * A session (a sitting): a run of one player's battles where no two
 * consecutive battles are SESSION_GAP_MS or more apart. Sessions are not
 * stored; every reader derives them from battle times with this one rule:
 * the Timeline's sittings (@elixir-mcp/tools/activity/entries) and the
 * year recap (./year-recap.mjs).
 */

/** A session breaks on a gap of thirty minutes or more (Jamie, 2026-09-13). */
export const SESSION_GAP_MS = 30 * 60_000;

/** Whether a battle at `atMs` starts a new session after one whose last
 *  battle was at `lastMs` (null: no session yet). */
export const startsSession = (lastMs, atMs) =>
  lastMs === null || lastMs === undefined || atMs - lastMs >= SESSION_GAP_MS;

/** The sessions in a list of battle instants (ms, any order): each its
 *  start, end and battle count, in time order. */
export function sessionsOf(times) {
  const sorted = [...times].sort((a, b) => a - b);
  const out = [];
  let cur = null;
  for (const t of sorted) {
    if (!cur || startsSession(cur.endMs, t)) {
      cur = { startMs: t, endMs: t, battles: 0 };
      out.push(cur);
    }
    cur.endMs = t;
    cur.battles += 1;
  }
  return out;
}
