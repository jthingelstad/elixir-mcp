import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";
import {
  createScratch,
  dropScratch,
} from "../../../packages/ingest/test/helpers.mjs";

/**
 * 0327 gives Every email a row of its own (kind 'all'), and writes it,
 * off, for the accounts that turned every email off before it existed:
 * off rows for all four kinds "Every email" has written since 0137 and no
 * kind switched on. A person who left anything on, or turned only some
 * off, gets no row; a re-run writes nothing new. The scratch database has
 * the whole ladder, so this runs the file's backfill statement again over
 * rows written as the old code wrote them.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const FILE = path.join(repoRoot, "db/migrations/0327_year_recap_notice.sql");
const ADMIN_URL =
  process.env.PG_ADMIN_URL ?? "postgres://otto@localhost:5432/postgres";
const SCRATCH = `elixir_mcp_test_every_email_off_${process.pid}`;
const SCRATCH_URL = ADMIN_URL.replace(/\/postgres$/, `/${SCRATCH}`);
const OLD_ALL = [
  "tracking_report",
  "collector_activity",
  "clan_actions_waiting",
  "feedback_answer",
];

let db;
let backfill;

before(async () => {
  await createScratch(SCRATCH);
  db = new pg.Client({ connectionString: SCRATCH_URL });
  await db.connect();
  const sql = await readFile(FILE, "utf8");
  backfill = sql.slice(sql.indexOf("insert into account_email_pref"));
  assert.match(backfill, /on conflict \(account_id, kind\) do nothing;\s*$/);
});

after(async () => {
  await db.end();
  await dropScratch(SCRATCH);
});

async function person(name, prefs) {
  const {
    rows: [{ account_id }],
  } = await db.query(
    `insert into account (email_hash, status) values ($1, 'approved')
     returning account_id`,
    [`every-email-off-${name}`],
  );
  for (const [kind, enabled] of Object.entries(prefs))
    await db.query(
      `insert into account_email_pref (account_id, kind, enabled, via)
       values ($1, $2, $3, 'profile')`,
      [account_id, kind, enabled],
    );
  return account_id;
}

const allRow = async (id) =>
  (
    await db.query(
      `select enabled, via from account_email_pref where account_id = $1 and kind = 'all'`,
      [id],
    )
  ).rows[0] ?? null;

test("Every email off before 0327 gets its own off row; anyone who left a mail on gets none", async () => {
  const off = Object.fromEntries(OLD_ALL.map((k) => [k, false]));
  // Every email off before the activity mail (four rows).
  const early = await person("early", off);
  // Every email off later: the later kinds' rows too.
  const later = await person("later", {
    ...off,
    activity_today: false,
    digest_daily: false,
    digest_season: false,
  });
  // Off, then one kind turned back on: not every email off.
  const backOn = await person("back-on", { ...off, activity_today: true });
  // Only some off.
  const some = await person("some", {
    tracking_report: false,
    feedback_answer: false,
  });
  // Nothing touched.
  const fresh = await person("fresh", {});
  await db.query(backfill);
  assert.deepEqual(await allRow(early), { enabled: false, via: "ops" });
  assert.deepEqual(await allRow(later), { enabled: false, via: "ops" });
  for (const id of [backOn, some, fresh]) assert.equal(await allRow(id), null);
  // A re-run writes nothing new.
  const count = async () =>
    (
      await db.query(
        "select count(*)::int as n from account_email_pref where kind = 'all'",
      )
    ).rows[0].n;
  const before = await count();
  await db.query(backfill);
  assert.equal(await count(), before);
});
