/**
 * The nightly year_recap run (0323): its own payload and limits, its
 * 06:35Z rule, and what it stores on a scratch database: a followed
 * player above the floor gets a row, one below gets none, a frozen row is
 * never rewritten, a second run writes nothing, and one named player is
 * computed on demand. The facts themselves are tested pure
 * (packages/record/test/year-recap.test.mjs).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { eventOps } from "../src/index.mjs";
import { JOB_LIMITS } from "../src/db.mjs";
import { runYearRecap, yearRecapSpec } from "../src/year-recap.mjs";
import { readYearRecap, storeYearRecaps } from "@elixir-mcp/record/year-recap";
import {
  CHILDREN,
  KEPT,
  OWN_TRIMS,
  TRIMMED,
  retentionTrim,
} from "@elixir-mcp/record/retention";
import { scratchDb } from "../../../packages/ingest/test/helpers.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");

const ACTIVE = "#0PYQ2LG8"; // followed, a busy year from October
const QUIET = "#0GLQ89UV"; // followed, below the floor
const NAMED = "#0RJ0QU2C"; // followed by nobody yet
const DAY = 86_400_000;
const NOW = Date.parse("2026-12-06T12:00:00Z");

let scratch;

async function seedBattles(db, tag, { start, days, perDay }) {
  for (let d = 0; d < days; d += 1)
    for (let i = 0; i < perDay; i += 1) {
      const t = new Date(Date.parse(start) + d * DAY + i * 600_000);
      const id = `${tag}-${t.toISOString()}`;
      await db.query(
        "insert into battle(battle_id,battle_time,type,type_class,created_at) values ($1,$2,'PvP','pvp',$2)",
        [id, t],
      );
      await db.query(
        "insert into battle_participant(battle_id,player_tag,side,battle_time,type,type_class,deck_hash) values ($1,$2,0,$3,'PvP','pvp','deck-a')",
        [id, tag, t],
      );
    }
}

before(async () => {
  scratch = await scratchDb("year_recap");
  const { db } = scratch;
  const made = new Date("2026-01-01T00:00:00Z");
  const {
    rows: [{ account_id }],
  } = await db.query(
    "insert into account(email_hash,status,created_at,timezone) values ('year-recap-a','approved',$1,'UTC') returning account_id",
    [made],
  );
  for (const tag of [ACTIVE, QUIET, NAMED])
    await db.query("insert into player(player_tag,name) values ($1,$2)", [
      tag,
      `Invented ${tag}`,
    ]);
  for (const tag of [ACTIVE, QUIET])
    await db.query(
      "insert into claim(account_id,player_tag,relationship,created_at) values ($1,$2,'friend',$3)",
      [account_id, tag, made],
    );
  await db.query(
    "insert into deck(deck_hash,card_ids,card_count,first_seen_at,last_seen_at) values ('deck-a',$1,8,$2,$2)",
    [
      [
        26000000, 26000001, 26000002, 26000003, 26000004, 26000005, 26000006,
        26000007,
      ],
      made,
    ],
  );
  await seedBattles(db, ACTIVE, {
    start: "2026-10-01T18:00:00Z",
    days: 40,
    perDay: 2,
  });
  await seedBattles(db, QUIET, {
    start: "2026-10-01T18:00:00Z",
    days: 5,
    perDay: 2,
  });
  await seedBattles(db, NAMED, {
    start: "2026-09-01T18:00:00Z",
    days: 35,
    perDay: 2,
  });
  // One river race duel: a whole row with no deck, two rounds with one.
  const duelAt = new Date("2026-10-20T12:00:00Z");
  await db.query(
    "insert into battle(battle_id,battle_time,type,type_class,created_at) values ('duel-1',$1,'riverRaceDuel','pvp',$1)",
    [duelAt],
  );
  await db.query(
    "insert into battle_participant(battle_id,player_tag,side,battle_time,type,type_class) values ('duel-1',$1,0,$2,'riverRaceDuel','pvp')",
    [ACTIVE, duelAt],
  );
  for (const round of [1, 2])
    await db.query(
      "insert into battle_participant_round(battle_id,player_tag,round,deck_hash) values ('duel-1',$1,$2,'deck-a')",
      [ACTIVE, round],
    );
});

after(async () => scratch?.drop());

// The runs above stamp their attempts from the real clock, so the nights
// after them count from it too. A fixed date would stop being later.
const suiteStart = Date.now();
const nightAt = (n) => new Date(suiteStart + n * 86_400_000);

test("{year_recap: true} is its own op with the batch limits", () => {
  assert.deepEqual(eventOps({ year_recap: true }), ["year_recap"]);
  assert.ok(JOB_LIMITS.year_recap);
});

test("the payload: a started year from 2026, a tag normalized", () => {
  assert.deepEqual(yearRecapSpec(true, NOW), {
    year: 2026,
    playerTag: null,
    clanTag: null,
  });
  assert.equal(yearRecapSpec({ player_tag: "0rj0qu2c" }, NOW).playerTag, NAMED);
  assert.equal(yearRecapSpec({ clan_tag: "0rj0qu2c" }, NOW).clanTag, NAMED);
  assert.throws(() => yearRecapSpec({ year: 2025 }, NOW), /2026 or later/);
  assert.throws(() => yearRecapSpec({ year: 2027 }, NOW), /started/);
  assert.throws(() => yearRecapSpec({ year: "2026" }, NOW), /2026 or later/);
});

test("the nightly run stores followed players above the floor, once", async () => {
  const { db, url } = scratch;
  const first = await runYearRecap(url, { spec: true, nowMs: NOW });
  assert.deepEqual(
    {
      players: first.players,
      recaps: first.recaps,
      written: first.written,
      incomplete: first.incomplete,
    },
    { players: 2, recaps: 1, written: 1, incomplete: false },
  );
  const row = await readYearRecap(db, { tag: ACTIVE, year: 2026 });
  assert.equal(row.version, 1);
  assert.equal(row.frozen_at, null);
  // The duel is one battle; its two rounds are two games of its cards.
  assert.equal(row.facts.activity.battles, 81);
  assert.equal(row.facts.cards.most_played[0].games, 82);
  assert.equal(row.facts.since.battles, "2026-10-01T18:00:00.000Z");
  assert.equal(row.facts.cards.deck.deck_hash, "deck-a");
  assert.equal(await readYearRecap(db, { tag: QUIET, year: 2026 }), null);
  assert.equal(await readYearRecap(db, { tag: NAMED, year: 2026 }), null);

  // Nothing changed: nothing is rewritten and computed_at stays.
  const again = await storeYearRecaps(db, { year: 2026, batch: 1 });
  assert.equal(again.players, 2);
  assert.equal(again.written, 0);
  const same = await readYearRecap(db, { tag: ACTIVE, year: 2026 });
  assert.equal(same.computed_at.getTime(), row.computed_at.getTime());
});

test("a frozen row is never rewritten, by the run or by hand", async () => {
  const { db } = scratch;
  await db.query(
    "update year_recap set facts = '{\"kept\": true}', frozen_at = now() where subject_tag = $1",
    [ACTIVE],
  );
  const run = await storeYearRecaps(db, { year: 2026 });
  assert.equal(run.players, 1, "the frozen player is not even read");
  assert.equal(run.written, 0);
  const byHand = await storeYearRecaps(db, { year: 2026, playerTag: ACTIVE });
  assert.equal(byHand.frozen, true);
  const row = await readYearRecap(db, { tag: ACTIVE, year: 2026 });
  assert.deepEqual(row.facts, { kept: true });
});

test("one named player on demand, followed or not", async () => {
  const { db, url } = scratch;
  const result = await runYearRecap(url, {
    spec: { player_tag: NAMED },
    nowMs: NOW,
  });
  assert.deepEqual(
    { players: result.players, recaps: result.recaps, written: result.written },
    { players: 1, recaps: 1, written: 1 },
  );
  const row = await readYearRecap(db, { tag: NAMED, year: 2026 });
  assert.equal(row.facts.activity.battles, 70);
  const below = await storeYearRecaps(db, { year: 2026, playerTag: QUIET });
  assert.equal(below.written, 0);
});

test("a run out of time stops between batches and says how many are left", async () => {
  const result = await storeYearRecaps(scratch.db, {
    year: 2026,
    remainingMs: () => 1_000,
  });
  assert.equal(result.incomplete, true);
  assert.equal(result.players, 0);
  assert.equal(
    result.remaining,
    1,
    "QUIET: ACTIVE is frozen, NAMED followed by nobody",
  );
});

test("short runs always advance: the stalest first, a player below the floor in its turn", async () => {
  const { db } = scratch;
  const attempts = async () =>
    new Map(
      (
        await db.query(
          "select subject_tag, attempted_at from year_recap_attempt where year = 2026",
        )
      ).rows.map((r) => [r.subject_tag, r.attempted_at.getTime()]),
    );
  // Each night has time for one batch of one player.
  const night = async (n) => {
    let batches = 0;
    return storeYearRecaps(db, {
      year: 2026,
      batch: 1,
      startedAt: nightAt(n),
      remainingMs: () => (batches++ === 0 ? 600_000 : 1_000),
    });
  };
  // NAMED is followed now: two unfrozen followed players, QUIET and NAMED.
  await db.query(
    "insert into claim(account_id,player_tag,relationship,created_at) select account_id,$1,'friend',now() from account limit 1",
    [NAMED],
  );
  const before = await attempts();
  const first = await night(1);
  assert.equal(first.players, 1);
  assert.equal(first.incomplete, true);
  assert.equal(first.remaining, 1);
  const second = await night(2);
  assert.equal(second.players, 1);
  assert.equal(second.remaining, 1);
  const after = await attempts();
  // The two nights took the two unfrozen followed players, one each,
  // QUIET (below the floor, no recap row) included: neither night took
  // the same player twice.
  const night1 = nightAt(1).getTime();
  const night2 = nightAt(2).getTime();
  const taken = [...after].filter(([t, at]) => at !== before.get(t));
  assert.deepEqual(taken.map(([, at]) => at).sort(), [night1, night2]);
  assert.ok(taken.some(([t]) => t === QUIET));
  // The third night starts again with whoever the first night took.
  const firstTaken = taken.find(([, at]) => at === night1)[0];
  await night(3);
  assert.equal((await attempts()).get(firstTaken), nightAt(3).getTime());
});

test("a never-computed player goes before every stale one", async () => {
  const { db } = scratch;
  const FRESH = "#0Y2RLPGJ";
  await db.query("insert into player(player_tag,name) values ($1,$2)", [
    FRESH,
    "Invented fresh",
  ]);
  await db.query(
    "insert into claim(account_id,player_tag,relationship,created_at) select account_id,$1,'friend',now() from account limit 1",
    [FRESH],
  );
  const run = await storeYearRecaps(db, {
    year: 2026,
    batch: 1,
    startedAt: nightAt(4),
    remainingMs: (() => {
      let n = 0;
      return () => (n++ === 0 ? 600_000 : 1_000);
    })(),
  });
  assert.equal(run.players, 1);
  const { rows } = await db.query(
    "select attempted_at from year_recap_attempt where subject_tag = $1",
    [FRESH],
  );
  assert.equal(rows[0]?.attempted_at.toISOString(), nightAt(4).toISOString());
});

test("players and clans take turns: a short night still reaches a clan", async () => {
  const { db } = scratch;
  const CLAN = "#0GRJCUV"; // followed, never computed
  await db.query("insert into clan(clan_tag,name) values ($1,$2)", [
    CLAN,
    "Invented turn clan",
  ]);
  await db.query(
    "insert into account_clan(account_id,clan_tag,scope) select account_id,$1,'activity' from account limit 1",
    [CLAN],
  );
  // Time for two batches: one batch of one player, then one of the clan,
  // though three players are still waiting.
  let n = 0;
  const run = await storeYearRecaps(db, {
    year: 2026,
    batch: 1,
    startedAt: nightAt(5),
    remainingMs: () => (n++ < 2 ? 600_000 : 1_000),
  });
  assert.equal(run.players, 1);
  assert.equal(run.clans, 1, "the clan had its turn");
  assert.equal(run.incomplete, true);
  const { rows } = await db.query(
    "select attempted_at from year_recap_attempt where subject_kind = 'clan' and subject_tag = $1",
    [CLAN],
  );
  assert.equal(rows[0]?.attempted_at.toISOString(), nightAt(5).toISOString());
});

test("retention keeps a recap for good, whatever its age", async () => {
  const { db } = scratch;
  assert.ok(KEPT.year_recap);
  assert.equal(
    TRIMMED.some((e) => e.table === "year_recap"),
    false,
  );
  assert.equal(Object.hasOwn(OWN_TRIMS, "year_recap"), false);
  assert.equal(Object.hasOwn(CHILDREN, "year_recap"), false);
  await db.query(
    "update year_recap set computed_at = now() - interval '3 years'",
  );
  const before = (await db.query("select count(*)::int as n from year_recap"))
    .rows[0].n;
  const trim = await retentionTrim(db, { runHeld: true });
  assert.equal(Object.hasOwn(trim.tables, "year_recap"), false);
  const left = (await db.query("select count(*)::int as n from year_recap"))
    .rows[0].n;
  assert.equal(left, before);
  assert.ok(left >= 2);
});

test("the nightly 06:35Z rule sends the run's payload", () => {
  const template = readFileSync(
    path.join(repoRoot, "infra/template.yaml"),
    "utf8",
  );
  assert.match(
    template,
    /ScheduleExpression: cron\(35 6 \* \* \? \*\)\n\s+Targets:\n\s+- Arn: !GetAtt JobsFunction\.Arn\n\s+Id: year-recap\n\s+Input: '\{"year_recap": true\}'/,
  );
});
