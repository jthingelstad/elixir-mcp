/**
 * {year_recap_read} (2026-12-06): one stored recap and the run's last
 * attempt, read only, and refusals for anything but {player_tag, year}.
 * On a scratch database; the tag is invented (docs/invented-tags.json).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { scratchDb } from "../../../packages/ingest/test/helpers.mjs";
import { classifyOp } from "../../../infra/scripts/lib/ops-invoke.mjs";
import {
  readYearRecapSpec,
  yearRecapRead,
  yearRecapReadOn,
} from "../src/ops-year-recap.mjs";

const TAG = "#0Y2RLPGJ";
const FACTS = { recorded_days: 40, activity: { battles: 120 } };

let ctx;
before(async () => {
  ctx = await scratchDb("year_recap_read");
  await ctx.db.query(
    `insert into year_recap (subject_kind, subject_tag, year, version, facts)
     values ('player', $1, 2026, 1, $2)`,
    [TAG, FACTS],
  );
  await ctx.db.query(
    `insert into year_recap_attempt (subject_kind, subject_tag, year, attempted_at)
     values ('player', $1, 2026, '2026-12-06T06:30:00Z')`,
    [TAG],
  );
});
after(() => ctx?.drop());

test("year_recap_read returns the stored row and the run's last attempt", async () => {
  const out = await yearRecapRead(ctx.url, { player_tag: TAG, year: 2026 });
  assert.equal(out.recap.subject_tag, TAG);
  assert.equal(out.recap.version, 1);
  assert.deepEqual(out.recap.facts, FACTS);
  assert.match(out.recap.computed_at, /^\d{4}-\d\d-\d\dT/);
  assert.equal(out.recap.frozen_at, null);
  assert.equal(out.attempted_at, "2026-12-06T06:30:00.000Z");
  // A tag typed without its # or in lower case is the same player.
  const typed = await yearRecapReadOn(
    ctx.db,
    readYearRecapSpec({
      player_tag: TAG.slice(1).toLowerCase(),
      year: 2026,
    }),
  );
  assert.equal(typed.recap.subject_tag, TAG);
  // No row is null, not an error.
  assert.deepEqual(
    await yearRecapRead(ctx.url, { player_tag: TAG, year: 2027 }),
    { recap: null, attempted_at: null },
  );
});

test("year_recap_read refuses anything but a tag and a year, and is a read", () => {
  for (const bad of [
    true,
    {},
    { player_tag: TAG },
    { player_tag: TAG, year: "2026" },
    { player_tag: "not a tag", year: 2026 },
    { player_tag: TAG, year: 2026, apply: true },
  ])
    assert.ok(readYearRecapSpec(bad).error, JSON.stringify(bad));
  assert.equal(
    classifyOp("migrate", { year_recap_read: { player_tag: TAG, year: 2026 } })
      .kind,
    "read",
  );
});
