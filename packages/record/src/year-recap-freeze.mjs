/**
 * The year's freeze (2026-12-06): one last full compute of a year's
 * recaps once the year is over, then `frozen_at` on every row of it, so
 * the recap people saw on January 1 is the one they keep. The nightly run
 * stops on the year at the same instant (`yearOver`), and RECAP_YEAR is a
 * constant: nothing starts computing the next year on its own.
 *
 * When. A year is bound in UTC (yearBounds: 00:00Z January 1 to 00:00Z
 * January 1), but the record still moves for it after midnight: a
 * player_snapshot_daily row of game day December 31 takes reads until
 * 10:00Z (its game day ends then), and a battle played at 23:59Z is often
 * learned an hour or more later. FREEZE_AFTER_MS puts the freeze at
 * 10:00Z on January 1, the first instant both are settled; the 06:35Z
 * nightly run of January 1 still runs (before it), and is not trusted as
 * the last compute.
 *
 * How, in bounded steps, each idempotent and resumable:
 *  1. Recompute every subject not computed since the freeze time: the
 *     followed players and clans (storeYearRecaps, with `since` the
 *     freeze time, so a subject done by an earlier invocation is not
 *     done again), then any subject with an unfrozen row that nobody
 *     follows any more (a row left by a player unfollowed in December).
 *  2. Freeze, FREEZE_BATCH rows a statement, ONLY the rows whose subject
 *     was computed since the freeze time (year_recap_attempt). A run that
 *     stops in step 1 still freezes what it recomputed, and never a row
 *     it has not: the next invocation carries on with the rest.
 * The answer says `incomplete` while anything is left; the jobs function
 * throws on it, so the Lambda's own retry, and the rule's later firings,
 * carry on. A rerun after the end finds nothing to do.
 *
 * A dry run counts and writes nothing: the subjects still to recompute,
 * the rows ready to freeze and the rows frozen already.
 */
import { CLANS_REMAINING_SQL } from "./clan-year-recap.mjs";
import {
  RECAP_YEAR,
  REMAINING_SQL,
  storeYearRecaps,
  yearBounds,
} from "./year-recap.mjs";

/** After the year's end, the freeze waits for game day December 31 to
 *  close (10:00Z) and its late battles to arrive. */
export const FREEZE_AFTER_MS = 10 * 3_600_000;
/** Rows frozen in one statement. */
export const FREEZE_BATCH = 500;
/** Orphaned rows (no follower) recomputed between deadline checks. */
const ORPHAN_BATCH = 20;

/** The instant a year's freeze may start, and the nightly run stops. */
export function freezeAt(year) {
  return yearBounds(year).toMs + FREEZE_AFTER_MS;
}

/** Whether the nightly run is done with `year`: from its freeze time on,
 *  only the freeze computes it. */
export const yearOver = (year, nowMs = Date.now()) => nowMs >= freezeAt(year);

/** Unfrozen rows of the year whose subject was not computed since the
 *  freeze time: those nobody follows are left after step 1's sets. */
const STALE_ROWS = `from year_recap r
     left join year_recap_attempt a
       on a.subject_kind = r.subject_kind and a.subject_tag = r.subject_tag
      and a.year = r.year
    where r.year = $1 and r.frozen_at is null
      and (a.attempted_at is null or a.attempted_at < $2)`;

/** Unfrozen rows recomputed since the freeze time: ready to freeze. */
const READY_ROWS = `from year_recap r
     join year_recap_attempt a
       on a.subject_kind = r.subject_kind and a.subject_tag = r.subject_tag
      and a.year = r.year
    where r.year = $1 and r.frozen_at is null and a.attempted_at >= $2`;

async function counts(db, year, since) {
  const one = async (sql, params) => (await db.query(sql, params)).rows[0].n;
  return {
    to_compute:
      (await one(REMAINING_SQL, [year, since])) +
      (await one(CLANS_REMAINING_SQL, [year, since])),
    stale_rows: await one(`select count(*)::int as n ${STALE_ROWS}`, [
      year,
      since,
    ]),
    ready: await one(`select count(*)::int as n ${READY_ROWS}`, [year, since]),
    frozen: await one(
      "select count(*)::int as n from year_recap where year = $1 and frozen_at is not null",
      [year],
    ),
  };
}

/**
 * Freeze `year` (default RECAP_YEAR). `remainingMs` (a function) stops
 * between batches once under `reserveMs`. Refuses (`not_yet`) before the
 * year's freeze time unless `dryRun`.
 */
export async function freezeYearRecaps(
  db,
  {
    year = RECAP_YEAR,
    dryRun = true,
    remainingMs = null,
    reserveMs = 60_000,
    now = new Date(),
    batch = FREEZE_BATCH,
  } = {},
) {
  const since = new Date(freezeAt(year));
  const out = {
    year,
    dry_run: dryRun,
    freeze_at: since.toISOString(),
  };
  if (dryRun) return { ...out, ...(await counts(db, year, since)) };
  if (now.getTime() < since.getTime())
    return {
      ...out,
      error: "not_yet",
      message: `Not before ${out.freeze_at}.`,
    };
  const low = () => {
    const left = remainingMs?.() ?? null;
    return left !== null && left < reserveMs;
  };
  out.computed = 0;
  out.frozen = 0;
  out.incomplete = false;

  // 1. The followed set, stalest first, carrying on from any earlier run.
  const store = await storeYearRecaps(db, {
    year,
    remainingMs,
    reserveMs,
    startedAt: now,
    since,
  });
  out.computed += store.players + store.clans;
  if (!store.incomplete) {
    // 1b. Rows nobody follows any more, one subject at a time.
    for (;;) {
      if (low()) break;
      const { rows } = await db.query(
        `select r.subject_kind, r.subject_tag ${STALE_ROWS}
          order by r.subject_kind, r.subject_tag limit $3`,
        [year, since, ORPHAN_BATCH],
      );
      if (!rows.length) break;
      for (const r of rows) {
        await storeYearRecaps(db, {
          year,
          startedAt: now,
          ...(r.subject_kind === "clan"
            ? { clanTag: r.subject_tag }
            : { playerTag: r.subject_tag }),
        });
        out.computed += 1;
      }
    }
  }

  // 2. Freeze only what was computed since the freeze time.
  for (;;) {
    if (low()) break;
    const { rowCount } = await db.query(
      `update year_recap r set frozen_at = $3
        where (r.subject_kind, r.subject_tag, r.year) in (
          select r.subject_kind, r.subject_tag, r.year ${READY_ROWS}
           limit $4)`,
      [year, since, now, batch],
    );
    out.frozen += rowCount;
    if (rowCount < batch) break;
  }

  const left = await counts(db, year, since);
  out.remaining = left.to_compute + left.stale_rows + left.ready;
  out.incomplete = out.remaining > 0;
  return out;
}
