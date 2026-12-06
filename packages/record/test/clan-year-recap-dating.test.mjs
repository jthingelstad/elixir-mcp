/**
 * Two fixes to the clan's year (2026-12-06), on a scratch database:
 *
 *  - a war week counts by when it closed, else when it was seen finished,
 *    else started, as the player's recap dates it: weeks older than the
 *    log the API served when `closed_at` arrived (0105) have none, and
 *    were dropped, so a clan's weeks and its member's disagreed;
 *  - the clan "filled up" on the first day of a week of daily readings at
 *    50, never on one stray reading.
 *
 * Every tag here is invented.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  CLAN_FULL,
  FULL_RUN_DAYS,
  computeClanRecap,
  fullFrom,
  weekAt,
  yourPartInClan,
} from "../src/clan-year-recap.mjs";
import { computePlayerRecaps } from "../src/year-recap.mjs";
import { scratchDb } from "../../ingest/test/helpers.mjs";

const CLAN = "#0GQ2YRQ";
const REGULAR = "#0VJ8LU"; // played every war week of the year
const DAY = 86_400_000;
const WEEK = 7 * DAY;
const NOW = Date.parse("2026-12-06T12:00:00Z");
const iso = (ms) => new Date(ms).toISOString();
const dayOf = (ms) => iso(ms).slice(0, 10);
/** Twelve weeks from March; the first eight before mid-July have no
 *  closed_at (half seen finished, half only seen started). */
const WEEKS = 12;
const FIRST = Date.parse("2026-03-02T10:00:00Z");

let scratch;

before(async () => {
  scratch = await scratchDb("clan_year_recap_dating");
  const { db } = scratch;
  const made = "2026-01-01T00:00:00Z";
  await db.query(
    "insert into clan(clan_tag,name,first_seen_at,roster_recorded_all) values ($1,'Invented Dated Clan',$2,true)",
    [CLAN, made],
  );
  await db.query("insert into player(player_tag,name) values ($1,$2)", [
    REGULAR,
    "Invented Regular",
  ]);
  await db.query(
    "insert into clan_membership(clan_tag,player_tag,joined_observed_at,baseline,role) values ($1,$2,$3,true,'member')",
    [CLAN, REGULAR, "2026-01-10T00:00:00Z"],
  );
  for (let i = 0; i < WEEKS; i += 1) {
    const closed = FIRST + i * WEEK;
    const season = 140 + Math.floor(i / 4);
    const section = i % 4;
    const old = i < 8;
    await db.query(
      `insert into war_week(clan_tag,season_id,section_index,is_colosseum,
                            started_observed_at,finished_observed_at,closed_at)
       values ($1,$2,$3,$4,$5,$6,$7)`,
      [
        CLAN,
        season,
        section,
        section === 3,
        iso(closed - WEEK + DAY),
        old && i % 2 === 1 ? null : iso(closed - 3_600_000),
        old ? null : iso(closed),
      ],
    );
    await db.query(
      `insert into war_week_clan(clan_tag,season_id,section_index,participant_clan_tag,rank,clan_score,trophy_change)
       values ($1,$2,$3,$1,1,$4,40)`,
      [CLAN, season, section, 1000 + 40 * i],
    );
    await db.query(
      "insert into war_participation(clan_tag,season_id,section_index,player_tag,decks_used) values ($1,$2,$3,$4,4)",
      [CLAN, season, section, REGULAR],
    );
  }
  // The week being raced now: started, no finish, no close, no rank, a
  // score from the live poll and decks already played. Never counted.
  await db.query(
    `insert into war_week(clan_tag,season_id,section_index,is_colosseum,started_observed_at)
     values ($1,150,0,false,$2)`,
    [CLAN, iso(NOW - 2 * DAY)],
  );
  await db.query(
    `insert into war_week_clan(clan_tag,season_id,section_index,participant_clan_tag,clan_score)
     values ($1,150,0,$1,9000)`,
    [CLAN],
  );
  await db.query(
    "insert into war_participation(clan_tag,season_id,section_index,player_tag,decks_used) values ($1,150,0,$2,8)",
    [CLAN, REGULAR],
  );
  // Enough war battles over enough days for the member's own recap.
  for (let k = 0; k < 60; k += 1) {
    const at = iso(Date.parse("2026-03-03T12:00:00Z") + k * DAY);
    const id = `dated-war-${k}`;
    await db.query(
      "insert into battle(battle_id,battle_time,type,type_class) values ($1,$2,'riverRacePvP','pvp')",
      [id, at],
    );
    await db.query(
      "insert into battle_participant(battle_id,player_tag,side,battle_time,type,type_class,clan_tag) values ($1,$2,0,$3,'riverRacePvP','pvp',$4)",
      [id, REGULAR, at, CLAN],
    );
  }
  // Daily readings: 40 members, one stray day at 50 in April, then full
  // for good from September 1.
  const start = Date.parse("2026-03-01T00:00:00Z");
  const end = Date.parse("2026-12-01T00:00:00Z");
  for (let t = start; t < end; t += DAY) {
    const d = dayOf(t);
    const members = d === "2026-04-15" || d >= "2026-09-01" ? 50 : 40;
    await db.query(
      `insert into clan_snapshot_daily(clan_tag,day,observed_at,clan_score,members)
       values ($1,$2,$3,50000,$4)`,
      [CLAN, d, iso(t + 12 * 3_600_000), members],
    );
  }
});

after(async () => scratch?.drop());

test("a week with no closed_at counts by when it was seen finished, else started", async () => {
  assert.equal(
    weekAt({ closed_at: null, finished_observed_at: "2026-03-02T09:00:00Z" }),
    "2026-03-02T09:00:00Z",
  );
  assert.equal(
    weekAt({
      closed_at: null,
      finished_observed_at: null,
      started_observed_at: "2026-02-24T10:00:00Z",
    }),
    "2026-02-24T10:00:00Z",
  );
  const facts = await computeClanRecap(scratch.db, CLAN, 2026, NOW);
  assert.equal(
    facts.war.weeks,
    WEEKS,
    "every week that is over, closed_at or not; never the one being raced",
  );
  assert.equal(facts.war.since, "2026-02-24");
  const part = await yourPartInClan(scratch.db, {
    clanTag: CLAN,
    playerTag: REGULAR,
    year: 2026,
    nowMs: NOW,
  });
  assert.equal(part.war_weeks, WEEKS);
  // The member's own recap dates its weeks the same way.
  const mine = (await computePlayerRecaps(scratch.db, [REGULAR], 2026)).get(
    REGULAR,
  );
  assert.equal(mine.modes.clan_wars.weeks.played, facts.war.weeks);
  assert.equal(mine.modes.clan_wars.weeks.played, part.war_weeks);
});

test("full: the first day of a week of readings at 50, never one stray day", async () => {
  const facts = await computeClanRecap(scratch.db, CLAN, 2026, NOW);
  assert.equal(facts.growth.members.full_from, "2026-09-01");
  const full = facts.months.flatMap((m) =>
    (m.milestones ?? []).filter((x) => x.kind === "full"),
  );
  assert.equal(full.length, 1);
  assert.equal(full[0].value, CLAN_FULL);
  assert.ok(
    facts.months
      .find((m) => m.month === "2026-09")
      .milestones.some((x) => x.kind === "full"),
  );
  assert.ok(
    !(facts.months.find((m) => m.month === "2026-04")?.milestones ?? []).some(
      (x) => x.kind === "full",
    ),
  );
});

test("fullFrom: a spike, a run broken by a gap, and a run short of a week", () => {
  const at = (from, counts) =>
    counts.map((members, i) => ({
      day: dayOf(Date.parse(from) + i * DAY),
      members,
    }));
  assert.equal(fullFrom(at("2026-04-01", [40, 50, 40, 40])), null);
  const six = Array(FULL_RUN_DAYS - 1).fill(50);
  assert.equal(fullFrom(at("2026-04-01", [...six, 49, ...six])), null);
  // A missing day breaks the run.
  const gap = [
    ...at("2026-05-01", six),
    ...at("2026-05-08", [50]), // the 7th is missing
  ];
  assert.equal(fullFrom(gap), null);
  assert.equal(
    fullFrom(at("2026-06-01", [40, 50, ...Array(FULL_RUN_DAYS).fill(50)])),
    "2026-06-02",
  );
});
