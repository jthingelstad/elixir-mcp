/**
 * The year's freeze (2026-12-06) on a scratch database: its payload and
 * limits, the scheduled rule, a dry run that counts, a refusal before the
 * freeze time, a run out of time that freezes nothing it has not
 * recomputed, a full run that recomputes (a battle of December 31
 * included) and freezes every row, a rerun that changes nothing, and the
 * nightly run skipping the year from then on without rolling forward.
 * Every tag here is invented.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { eventOps } from "../src/index.mjs";
import { JOB_LIMITS } from "../src/db.mjs";
import {
  runYearRecap,
  runYearRecapFreeze,
  yearRecapFreezeSpec,
  yearRecapSpec,
} from "../src/year-recap.mjs";
import { readYearRecap, storeYearRecaps } from "@elixir-mcp/record/year-recap";
import {
  freezeAt,
  freezeYearRecaps,
  yearOver,
} from "@elixir-mcp/record/year-recap-freeze";
import { scratchDb } from "../../../packages/ingest/test/helpers.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");

const FOLLOWED = ["#0PYQ2LGU", "#0GLQ89UC", "#0RJ0QU2Y"];
const ORPHAN = "#0RJ0QU2V"; // a row, and nobody follows them now
const DAY = 86_400_000;
const DEC = new Date("2026-12-06T12:00:00Z");
const FREEZE = new Date(freezeAt(2026));

let scratch;

async function battles(db, tag, { start, days, perDay = 2 }) {
  for (let d = 0; d < days; d += 1)
    for (let i = 0; i < perDay; i += 1) {
      const t = new Date(Date.parse(start) + d * DAY + i * 600_000);
      const id = `${tag}-${t.toISOString()}`;
      await db.query(
        "insert into battle(battle_id,battle_time,type,type_class,created_at) values ($1,$2,'PvP','pvp',$2)",
        [id, t],
      );
      await db.query(
        "insert into battle_participant(battle_id,player_tag,side,battle_time,type,type_class,deck_hash) values ($1,$2,0,$3,'PvP','pvp','deck-f')",
        [id, tag, t],
      );
    }
}

const unfrozen = async (db) =>
  (
    await db.query(
      "select count(*)::int as n from year_recap where year = 2026 and frozen_at is null",
    )
  ).rows[0].n;

before(async () => {
  scratch = await scratchDb("year_recap_freeze");
  const { db } = scratch;
  const made = new Date("2026-01-01T00:00:00Z");
  const {
    rows: [{ account_id }],
  } = await db.query(
    "insert into account(email_hash,status,created_at,timezone) values ('year-freeze-a','approved',$1,'UTC') returning account_id",
    [made],
  );
  await db.query(
    "insert into deck(deck_hash,card_ids,card_count,first_seen_at,last_seen_at) values ('deck-f',$1,8,$2,$2)",
    [
      [
        26000000, 26000001, 26000002, 26000003, 26000004, 26000005, 26000006,
        26000007,
      ],
      made,
    ],
  );
  for (const tag of [...FOLLOWED, ORPHAN]) {
    await db.query("insert into player(player_tag,name) values ($1,$2)", [
      tag,
      `Invented ${tag}`,
    ]);
    await battles(db, tag, { start: "2026-10-01T18:00:00Z", days: 40 });
  }
  for (const tag of FOLLOWED)
    await db.query(
      "insert into claim(account_id,player_tag,relationship,created_at) values ($1,$2,'friend',$3)",
      [account_id, tag, made],
    );
  // December's nightly run, and the orphan computed by hand back then.
  await storeYearRecaps(db, { year: 2026, startedAt: DEC });
  await storeYearRecaps(db, { year: 2026, playerTag: ORPHAN, startedAt: DEC });
  // A battle late on December 31, learned after the last nightly run.
  await battles(db, FOLLOWED[0], {
    start: "2026-12-31T23:30:00Z",
    days: 1,
    perDay: 1,
  });
});

after(async () => scratch?.drop());

test("{year_recap_freeze} is its own op, with the batch limits and a rule", () => {
  assert.deepEqual(eventOps({ year_recap_freeze: { year: 2026 } }), [
    "year_recap_freeze",
  ]);
  assert.ok(JOB_LIMITS.year_recap_freeze);
  assert.deepEqual(yearRecapFreezeSpec({ year: 2026 }), {
    year: 2026,
    dryRun: false,
  });
  assert.equal(yearRecapFreezeSpec({ year: 2026, dry_run: true }).dryRun, true);
  assert.throws(() => yearRecapFreezeSpec(true), /takes/);
  assert.throws(() => yearRecapFreezeSpec({}), /year/);
  assert.throws(() => yearRecapFreezeSpec({ year: 2026, x: 1 }), /unknown/);
  const template = readFileSync(
    path.join(repoRoot, "infra/template.yaml"),
    "utf8",
  );
  assert.match(
    template,
    /ScheduleExpression: cron\(0 10-15 1 1 \? 2027\)\s+Targets:\s+- Arn: !GetAtt JobsFunction\.Arn\s+Id: year-recap-freeze\s+Input: '\{"year_recap_freeze": \{"year": 2026\}\}'/,
  );
  assert.equal(FREEZE.toISOString(), "2027-01-01T10:00:00.000Z");
});

test("a dry run counts and writes nothing; before the freeze time, no run", async () => {
  const { db } = scratch;
  const dry = await freezeYearRecaps(db, { year: 2026, dryRun: true });
  assert.deepEqual(
    [dry.to_compute, dry.stale_rows, dry.ready, dry.frozen],
    [3, 4, 0, 0],
  );
  const early = await freezeYearRecaps(db, {
    year: 2026,
    dryRun: false,
    now: new Date(FREEZE.getTime() - 60_000),
  });
  assert.equal(early.error, "not_yet");
  assert.equal(await unfrozen(db), 4);
});

test("out of time before recomputing: nothing is frozen", async () => {
  const { db } = scratch;
  const out = await freezeYearRecaps(db, {
    year: 2026,
    dryRun: false,
    now: FREEZE,
    remainingMs: () => 0,
  });
  assert.equal(out.computed, 0);
  assert.equal(out.frozen, 0);
  assert.equal(out.incomplete, true);
  assert.equal(await unfrozen(db), 4);
});

test("out of time while freezing: only recomputed rows, and a rerun carries on", async () => {
  const { db } = scratch;
  // Time for the compute and one freeze batch of two.
  let calls = 0;
  const out = await freezeYearRecaps(db, {
    year: 2026,
    dryRun: false,
    now: FREEZE,
    batch: 2,
    remainingMs: () => (++calls <= 5 ? 1e9 : 0),
  });
  assert.equal(out.computed, 4, "three followed and the orphan");
  assert.equal(out.frozen, 2);
  assert.equal(out.incomplete, true);
  assert.equal(out.remaining, 2);
  const { rows } = await db.query(
    `select count(*)::int as n from year_recap r
       join year_recap_attempt a using (subject_kind, subject_tag, year)
      where r.year = 2026 and r.frozen_at is not null and a.attempted_at < $1`,
    [FREEZE],
  );
  assert.equal(rows[0].n, 0, "no frozen row was missed by the last compute");

  const rest = await runYearRecapFreeze(scratch.url, {
    spec: { year: 2026 },
    now: new Date(FREEZE.getTime() + 3_600_000),
  });
  assert.equal(rest.computed, 0, "nothing computed twice");
  assert.equal(rest.frozen, 2);
  assert.equal(rest.incomplete, false);
  assert.equal(await unfrozen(db), 0);
  // The last compute took the battle of December 31.
  const row = await readYearRecap(db, { tag: FOLLOWED[0], year: 2026 });
  assert.equal(row.facts.activity.battles, 81);

  const again = await runYearRecapFreeze(scratch.url, {
    spec: { year: 2026 },
    now: new Date(FREEZE.getTime() + 2 * 3_600_000),
  });
  assert.deepEqual(
    [again.computed, again.frozen, again.incomplete],
    [0, 0, false],
  );
  const dry = await freezeYearRecaps(db, { year: 2026, dryRun: true });
  assert.deepEqual(
    [dry.to_compute, dry.stale_rows, dry.ready, dry.frozen],
    [0, 0, 0, 4],
  );
});

test("after the freeze time the nightly run skips the year and never rolls forward", async () => {
  assert.equal(yearOver(2026, FREEZE.getTime() - 1), false);
  assert.equal(yearOver(2026, FREEZE.getTime()), true);
  const nightly = await runYearRecap(scratch.url, {
    spec: true,
    nowMs: FREEZE.getTime() + DAY,
  });
  assert.equal(nightly.skipped, "year_over");
  assert.equal(nightly.year, 2026);
  // Through 2027 the run's year is still 2026, and it still skips it.
  const june = Date.parse("2027-06-01T06:35:00Z");
  assert.equal(yearRecapSpec(true, june).year, 2026);
  assert.equal(
    (await runYearRecap(scratch.url, { spec: true, nowMs: june })).skipped,
    "year_over",
  );
  const { rows } = await scratch.db.query(
    "select count(*)::int as n from year_recap where year <> 2026",
  );
  assert.equal(rows[0].n, 0);
});
