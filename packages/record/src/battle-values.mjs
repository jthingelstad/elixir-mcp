import { modeGroupOf } from "@elixir-mcp/contracts";
/** A race finish instant as the wire should carry it: the API marks a
 *  clan that did not finish with epoch zero (19691231T235959.000Z,
 *  cr-agent-api-docs clans.md), which the record stores as observed;
 *  at read it is null, never a time (interface review Phase 2
 *  acceptance, 2026-09-18). */
export function finishInstant(value) {
  if (value === null || value === undefined) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return new Date(ms).toISOString();
}
/**
 * Whether a battle's `starting_trophies` and `trophy_change` are a
 * trophy standing (feedback #384). On Trophy Road and Path of Legends
 * they are; on war and casual rows `starting_trophies` is the side's
 * Trophy Road count. Event content is a standing only under the Ladder
 * ruleset (game mode `Ladder`, the seasonal Trophy Road past 14,000):
 * in a Classic Challenge, a 20-Win Challenge or another event run the
 * game reports the run's win counter there (1-10, +1 a win), and in a
 * tournament its score. A field that is not a standing is never rated
 * or summed beside one that is.
 */
export function trophiesAreStanding(type, eventTag, gameModeName) {
  const group = modeGroupOf(type, eventTag);
  if (group === "event") return gameModeName === "Ladder";
  return group !== "challenge" && group !== "tournament";
}
/** What the battle's signature proves about how long it ran (6.18.0).
 *  The log carries no duration, but the game's clock makes the crown
 *  pair a bound: a King Tower is the ONLY way to end before 3:00, and
 *  overtime ends on the next tower, so level crowns means overtime
 *  expired and the tower-hitpoints tiebreaker resolved it - exactly
 *  5:00. Head-to-head 1v1 only: a duel sums crowns over up to three
 *  games and a boat battle has no overtime. */
const H2H_TYPES = new Set(["PvP", "pathOfLegend", "riverRacePvP"]);
export function durationOf(me, opponent, type) {
  if (!H2H_TYPES.has(type) || !opponent) return null;
  const a = me.crowns;
  const b = opponent.crowns;
  if (!Number.isInteger(a) || !Number.isInteger(b)) return null;
  if (a === 3 || b === 3)
    return {
      at_least_s: null,
      at_most_s: 300,
      exact_s: null,
      basis: "king_tower_fell",
    };
  if (a === b)
    return {
      at_least_s: 300,
      at_most_s: 300,
      exact_s: 300,
      basis: "overtime_expired",
    };
  return {
    at_least_s: 180,
    at_most_s: 300,
    exact_s: null,
    basis: "regulation_ran",
  };
}
