/**
 * {year_recap_read} (2026-12-06): one subject's stored year recap, as the
 * nightly run wrote it, for operating the recap (a player says the page
 * is wrong; is the row there, which version, when was it computed).
 *
 *   {"year_recap_read": {"player_tag": "#TAG", "year": 2026}}
 *   {"year_recap_read": {"clan_tag": "#TAG", "year": 2026}}
 *
 * The answer: `{recap: {subject_kind, subject_tag, year, version, facts,
 * computed_at, frozen_at} | null, attempted_at}`; `attempted_at` is the
 * run's last attempt at the subject (year_recap_attempt, 0324), null when
 * none. Reads only, in a read-only session; one primary-key read each.
 */
import pg from "pg";
import { normalizeTag } from "@elixir-mcp/contracts";
import { readYearRecap } from "@elixir-mcp/record/year-recap";

/** The request, checked: `{kind, tag, year}`, or `{error}`. */
export function readYearRecapSpec(spec) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec))
    return { error: "year_recap_read takes {player_tag | clan_tag, year}" };
  const unknown = Object.keys(spec).filter(
    (k) => k !== "player_tag" && k !== "clan_tag" && k !== "year",
  );
  if (unknown.length) return { error: "unknown_keys", keys: unknown };
  if ((spec.player_tag == null) === (spec.clan_tag == null))
    return { error: "year_recap_read needs a player_tag or a clan_tag" };
  const kind = spec.clan_tag == null ? "player" : "clan";
  let tag;
  try {
    tag = normalizeTag(String(spec.clan_tag ?? spec.player_tag));
  } catch {
    return { error: "year_recap_read needs a player_tag or a clan_tag" };
  }
  if (!tag)
    return { error: "year_recap_read needs a player_tag or a clan_tag" };
  const year = spec.year;
  if (!Number.isInteger(year) || year < 2000 || year > 2100)
    return { error: "year_recap_read needs a four-digit year" };
  return { kind, tag, year };
}

export async function yearRecapRead(databaseUrl, spec) {
  const req = readYearRecapSpec(spec);
  if (req.error) return req;
  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    await db.query("set default_transaction_read_only = on");
    return await yearRecapReadOn(db, req);
  } finally {
    await db.end();
  }
}

/** The read itself, on a connection the caller holds (the test's). */
export async function yearRecapReadOn(db, { kind = "player", tag, year }) {
  const row = await readYearRecap(db, { kind, tag, year });
  const {
    rows: [attempt],
  } = await db.query(
    `select attempted_at from year_recap_attempt
      where subject_kind = $3 and subject_tag = $1 and year = $2`,
    [tag, year, kind],
  );
  return {
    recap: row
      ? {
          subject_kind: row.subject_kind,
          subject_tag: row.subject_tag,
          year: row.year,
          version: row.version,
          facts: row.facts,
          computed_at: row.computed_at?.toISOString?.() ?? row.computed_at,
          frozen_at: row.frozen_at?.toISOString?.() ?? row.frozen_at ?? null,
        }
      : null,
    attempted_at: attempt?.attempted_at?.toISOString?.() ?? null,
  };
}
