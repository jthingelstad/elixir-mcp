/** The nightly year_recap run ({year_recap: true}, EventBridge 06:35Z):
 *  computes and stores every followed player's recap of RECAP_YEAR above
 *  the floor, then every followed clan's, frozen rows never rewritten
 *  (0323, @elixir-mcp/record/year-recap and clan-year-recap). By hand,
 *  {year_recap: {player_tag}} or {year_recap: {clan_tag}} computes one
 *  named player's or clan's now (one added later gets theirs then), and {year_recap: {year}} names a year (2026 at the earliest,
 *  never one that has not started).
 *
 *  Idempotent: a second run computes the same facts and writes nothing.
 *  Players are taken stalest first (never computed, then by their last
 *  computation, 0324), so a run that stops short at its deadline is a
 *  normal partial result, not a failure: it says how many are left, and
 *  the next run starts with them. */
import { normalizeTag } from "@elixir-mcp/contracts";
import { RECAP_YEAR, storeYearRecaps } from "@elixir-mcp/record/year-recap";
import { openJobsClient } from "./db.mjs";

/** The run's arguments from its payload: `true`, or {year?, player_tag?}
 *  or {year?, clan_tag?}. */
export function yearRecapSpec(spec, nowMs = Date.now()) {
  const value = spec === true || spec == null ? {} : spec;
  const year = value.year ?? RECAP_YEAR;
  if (
    !Number.isInteger(year) ||
    year < 2026 ||
    year > new Date(nowMs).getUTCFullYear()
  )
    throw new Error("year_recap: year must be 2026 or later and started");
  return {
    year,
    playerTag:
      value.player_tag == null ? null : normalizeTag(String(value.player_tag)),
    clanTag:
      value.clan_tag == null ? null : normalizeTag(String(value.clan_tag)),
  };
}

export async function runYearRecap(
  databaseUrl,
  { spec = null, remainingMs = null, nowMs = Date.now() } = {},
) {
  const args = yearRecapSpec(spec, nowMs);
  const db = await openJobsClient(databaseUrl, { op: "year_recap" });
  try {
    return await storeYearRecaps(db, { ...args, remainingMs });
  } finally {
    await db.end();
  }
}
