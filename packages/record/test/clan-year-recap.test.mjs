/**
 * A clan's year recap (@elixir-mcp/record/clan-year-recap) on a scratch
 * database: a full clan of 50 invented members, a thin clan below the war
 * floor, a clan with only a few months of history, a member who left,
 * deterministic ties, and the ladder's guarantee that every current
 * member gets exactly one line. Every tag here is invented.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  CLAN_FLOORS,
  LADDER,
  clanRecapFacts,
  computeClanRecap,
  donatedInStays,
  memberLine,
  yourPartInClan,
} from "../src/clan-year-recap.mjs";
import { readYearRecap, storeYearRecaps } from "../src/year-recap.mjs";
import { scratchDb } from "../../ingest/test/helpers.mjs";

const BIG = "#0GQ2YRL"; // 50 members, a whole year of war
const THIN = "#0GQ2YRP"; // three closed war weeks: below the floor
const YOUNG = "#0GQ2YRU"; // followed since October, no full roster
const LEAVER = "#0VJ8LQ"; // left BIG in June
const DAY = 86_400_000;
const WEEK = 7 * DAY;
const NOW = Date.parse("2026-12-06T12:00:00Z");
const A = "0289PYLQGRJCUV";
/** Fifty invented member tags, made here rather than listed. */
const member = (i) => `#0Y${A[Math.floor(i / 14)]}${A[i % 14]}Q`;
const MEMBERS = Array.from({ length: 50 }, (_, i) => member(i));
const iso = (ms) => new Date(ms).toISOString();
const dayOf = (ms) => iso(ms).slice(0, 10);

let scratch;

async function weeks(
  db,
  clan,
  { first, count, rank = () => 1, colosseumEvery = 4 },
) {
  for (let i = 0; i < count; i += 1) {
    const closed = Date.parse(first) + i * WEEK;
    const season = 140 + Math.floor(i / 4);
    const section = i % 4;
    await db.query(
      `insert into war_week(clan_tag,season_id,section_index,is_colosseum,started_observed_at,closed_at)
       values ($1,$2,$3,$4,$5,$6)`,
      [
        clan,
        season,
        section,
        section === colosseumEvery - 1,
        iso(closed - WEEK + DAY),
        iso(closed),
      ],
    );
    await db.query(
      `insert into war_week_clan(clan_tag,season_id,section_index,participant_clan_tag,rank,clan_score,trophy_change)
       values ($1,$2,$3,$1,$4,$5,40)`,
      [clan, season, section, rank(i), 140 + 40 * i],
    );
  }
}

before(async () => {
  scratch = await scratchDb("clan_year_recap");
  const { db } = scratch;
  const made = "2026-01-01T00:00:00Z";
  const {
    rows: [{ account_id }],
  } = await db.query(
    "insert into account(email_hash,status,created_at,timezone) values ('clan-recap-a','approved',$1,'UTC') returning account_id",
    [made],
  );
  for (const [tag, name, all] of [
    [BIG, "Invented Big Clan", true],
    [THIN, "Invented Thin Clan", true],
    [YOUNG, "Invented Young Clan", false],
  ]) {
    await db.query(
      "insert into clan(clan_tag,name,first_seen_at,roster_recorded_all) values ($1,$2,$3,$4)",
      [tag, name, made, all],
    );
    await db.query(
      "insert into account_clan(account_id,clan_tag,scope) values ($1,$2,'activity')",
      [account_id, tag],
    );
  }
  for (const [i, tag] of [...MEMBERS, LEAVER].entries())
    await db.query("insert into player(player_tag,name) values ($1,$2)", [
      tag,
      `Invented ${String(i).padStart(2, "0")}`,
    ]);

  // BIG: 40 closed weeks from February 16, all won but the sixth.
  await weeks(db, BIG, {
    first: "2026-02-16T10:00:00Z",
    count: 40,
    rank: (i) => (i === 5 ? 2 : 1),
  });
  await weeks(db, THIN, { first: "2026-10-05T10:00:00Z", count: 3 });
  await weeks(db, YOUNG, { first: "2026-10-05T10:00:00Z", count: 5 });

  // BIG's daily readings: 29 members filling to 50 by July 1, the clan
  // score climbing past 100,000, trophies to join raised in June.
  const start = Date.parse("2026-02-16T00:00:00Z");
  const end = Date.parse("2026-12-01T00:00:00Z");
  for (let t = start, k = 0; t < end; t += DAY, k += 1) {
    const d = dayOf(t);
    await db.query(
      `insert into clan_snapshot_daily(clan_tag,day,observed_at,clan_score,members,required_trophies,donations_per_week)
       values ($1,$2,$3,$4,$5,$6,$7)`,
      [
        BIG,
        d,
        iso(t + 12 * 3_600_000),
        60_000 + k * 160,
        Math.min(50, 29 + Math.floor(k / 6)),
        d >= "2026-06-10" ? 7000 : 5000,
        2000 + k * 10,
      ],
    );
  }
  for (let k = 0; k < 20; k += 1)
    await db.query(
      `insert into clan_snapshot_daily(clan_tag,day,observed_at,clan_score,members)
       values ($1,$2,$3,30000,20)`,
      [
        YOUNG,
        dayOf(Date.parse("2026-11-01") + k * DAY),
        iso(Date.parse("2026-11-01") + k * DAY),
      ],
    );

  // Members. m9 onward: first seen May 1 by the baseline.
  const join = (tag, at, baseline, role = "member") =>
    db.query(
      "insert into clan_membership(clan_tag,player_tag,joined_observed_at,baseline,role) values ($1,$2,$3,$4,$5)",
      [BIG, tag, at, baseline, role],
    );
  await join(MEMBERS[0], "2026-01-10T00:00:00Z", true);
  await join(MEMBERS[1], "2026-01-10T00:00:00Z", true);
  await join(MEMBERS[2], "2026-01-10T00:00:00Z", true);
  await join(MEMBERS[3], "2026-01-10T00:00:00Z", true);
  await join(MEMBERS[4], "2026-01-10T00:00:00Z", true);
  await join(MEMBERS[5], "2026-03-01T00:00:00Z", true, "elder");
  await join(MEMBERS[6], "2026-02-16T08:00:00Z", true);
  await join(MEMBERS[7], "2026-10-20T00:00:00Z", false);
  await join(MEMBERS[8], "2026-11-30T00:00:00Z", false);
  for (const tag of MEMBERS.slice(9))
    await join(tag, "2026-05-01T00:00:00Z", true);
  await db.query(
    "insert into clan_membership(clan_tag,player_tag,joined_observed_at,left_observed_at,baseline) values ($1,$2,$3,$4,true)",
    [BIG, LEAVER, "2026-01-10T00:00:00Z", "2026-06-01T00:00:00Z"],
  );

  // Profile reads in the clan: m0 crosses 14,000; m1 climbs 1,500; m4
  // donates 1,500. Everyone else reads flat.
  const read = (tag, date, trophies, best, donations) =>
    db.query(
      `insert into player_snapshot_daily(player_tag,snapshot_date,clan_tag,trophies,best_trophies,total_donations)
       values ($1,$2,$3,$4,$5,$6)`,
      [tag, date, BIG, trophies, best, donations],
    );
  for (const [i, tag] of MEMBERS.entries()) {
    const climb = i === 1 ? 1500 : 0;
    const best = i === 0 ? [13_800, 14_100] : [9000, 9000];
    const give = i === 4 ? 1500 : 100;
    await read(tag, "2026-06-01", 8000, best[0], 5000);
    await read(tag, "2026-11-01", 8000 + climb, best[1], 5000 + give);
  }

  // War decks: m2 in every week; m3 four a week but one week missed.
  const { rows: bigWeeks } = await db.query(
    "select season_id, section_index from war_week where clan_tag = $1 order by closed_at",
    [BIG],
  );
  for (const [k, w] of bigWeeks.entries()) {
    await db.query(
      "insert into war_participation(clan_tag,season_id,section_index,player_tag,decks_used) values ($1,$2,$3,$4,4)",
      [BIG, w.season_id, w.section_index, MEMBERS[2]],
    );
    await db.query(
      "insert into war_participation(clan_tag,season_id,section_index,player_tag,decks_used) values ($1,$2,$3,$4,$5)",
      [BIG, w.season_id, w.section_index, MEMBERS[3], k === 0 ? 0 : 4],
    );
  }

  // m5's promotion in May.
  await db.query(
    `insert into clan_event(clan_tag,event_type,timing,window_start,window_end,occurred_at,player_tag,role_before,role_after)
     values ($1,'role_changed','exact',$2,$2,$2,$3,'member','elder')`,
    [BIG, "2026-05-12T00:00:00Z", MEMBERS[5]],
  );

  // War battles: twelve members, two decks each, tied card counts.
  for (const [hash, label, ids] of [
    [
      "deck-w1",
      "Hog Rider cycle",
      [
        26000010, 26000011, 26000012, 26000013, 26000014, 26000015, 26000016,
        26000017,
      ],
    ],
    [
      "deck-w2",
      "Golem beatdown",
      [
        26000020, 26000021, 26000022, 26000023, 26000024, 26000025, 26000026,
        26000027,
      ],
    ],
  ])
    await db.query(
      "insert into deck(deck_hash,card_ids,card_count,first_seen_at,last_seen_at,archetype_label) values ($1,$2,8,$3,$3,$4)",
      [hash, ids, made, label],
    );
  let n = 0;
  for (const tag of MEMBERS.slice(10, 22))
    for (const hash of ["deck-w1", "deck-w2"]) {
      const at = iso(Date.parse("2026-07-02T12:00:00Z") + (n += 1) * 60_000);
      const id = `war-${n}`;
      await db.query(
        "insert into battle(battle_id,battle_time,type,type_class) values ($1,$2,'riverRacePvP','pvp')",
        [id, at],
      );
      await db.query(
        "insert into battle_participant(battle_id,player_tag,side,battle_time,type,type_class,deck_hash,clan_tag) values ($1,$2,0,$3,'riverRacePvP','pvp',$4,$5)",
        [id, tag, at, hash, BIG],
      );
    }

  // Awards: one to a member, one to the player who left.
  for (const [tag, ref] of [
    [MEMBERS[0], "award:141:war_champ:a"],
    [LEAVER, "award:141:war_champ:b"],
  ])
    await db.query(
      `insert into attested_fact(subject_kind,clan_tag,player_tag,fact_type,detail,visibility,source,source_ref,occurred_at)
       values ('clan',$1,$2,'award_granted',$3,'clan','elixir-clan',$4,'2026-04-07T10:00:00Z')`,
      [
        BIG,
        tag,
        JSON.stringify({ award: "War Champ", season_id: 141, place: 1 }),
        ref,
      ],
    );
});

after(async () => scratch?.drop());

test("a full clan: war, growth, the year strip, roster, war cards, awards", async () => {
  const f = await computeClanRecap(scratch.db, BIG, 2026, NOW);
  assert.equal(f.clan_tag, BIG);
  assert.equal(f.war.weeks, 40);
  assert.equal(f.war.first_places, 39);
  assert.equal(f.war.colosseum_weeks, 10);
  assert.equal(f.war.strip.length, 40);
  assert.deepEqual(f.war.trophies, { from: 140, to: 140 + 40 * 39 + 40 });
  assert.equal(f.war.since, "2026-02-10");
  assert.equal(f.growth.members.from, 29);
  assert.equal(f.growth.members.to, 50);
  assert.ok(f.growth.members.full_from < "2026-07-01");
  assert.ok(f.growth.score.best >= 100_000);
  assert.deepEqual(
    f.growth.required_trophies.changes.map((c) => [c.from, c.to]),
    [[5000, 7000]],
  );
  assert.ok(f.months.length >= 9);
  const kinds = new Set(
    f.months.flatMap((m) => m.milestones.map((x) => x.kind)),
  );
  for (const k of [
    "first_war_week",
    "full",
    "score_passed",
    "trophies_to_join",
    "colosseum_won",
  ])
    assert.ok(kinds.has(k), k);
  assert.equal(f.members_now, 50);
  assert.equal(f.roster.moved_on, 1);
  assert.deepEqual(
    f.roster.joined.players.sort(),
    [MEMBERS[7], MEMBERS[8]].sort(),
  );
  assert.deepEqual(f.roster.promotions, [
    { player_tag: MEMBERS[5], role: "elder", month: "2026-05" },
  ]);
  assert.equal(f.war_cards.members, 12);
  assert.equal(f.war_cards.of, 50);
  // Tied counts: the cards in card id order, the labels A to Z.
  assert.deepEqual(
    f.war_cards.cards.map((c) => c.card_id),
    [
      26000010, 26000011, 26000012, 26000013, 26000014, 26000015, 26000016,
      26000017,
    ],
  );
  assert.deepEqual(
    f.war_cards.archetypes.map((a) => a.label),
    ["Golem beatdown", "Hog Rider cycle"],
  );
  assert.deepEqual(f.awards, [
    {
      player_tag: MEMBERS[0],
      award: "War Champ",
      season_id: 141,
      place: 1,
      day: "2026-04-07",
    },
  ]);
  // Nobody who left is named anywhere.
  assert.ok(!JSON.stringify(f).includes(LEAVER));
});

test("a line for every current member, each on its own rung", async () => {
  const f = await computeClanRecap(scratch.db, BIG, 2026, NOW);
  assert.equal(f.lines.length, 50);
  assert.deepEqual(
    f.lines.map((l) => l.player_tag),
    [...MEMBERS].sort(),
  );
  const rung = (i) => f.lines.find((l) => l.player_tag === MEMBERS[i]);
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => rung(i).rung),
    [
      "trophy_milestone",
      "climb",
      "every_war_week",
      "war_decks",
      "donated",
      "promoted",
      "all_year",
      "joined",
      "welcome",
      "since",
    ],
  );
  assert.equal(rung(1).value, 1500);
  assert.equal(rung(3).value, 156);
  assert.equal(rung(7).month, "2026-10");
  assert.equal(rung(9).day, "2026-05-01");
  for (const l of f.lines)
    assert.equal(l.group, Object.fromEntries(LADDER)[l.rung]);
});

test("the same record gives the same facts", async () => {
  const a = await computeClanRecap(scratch.db, BIG, 2026, NOW);
  const b = await computeClanRecap(scratch.db, BIG, 2026, NOW);
  assert.deepEqual(a, b);
});

test("a thin clan is below the floor; a young clan keeps only what clears", async () => {
  assert.equal(await computeClanRecap(scratch.db, THIN, 2026, NOW), null);
  const y = await computeClanRecap(scratch.db, YOUNG, 2026, NOW);
  assert.equal(y.war.weeks, 5);
  assert.ok(y.war.since >= "2026-09-28");
  assert.equal(y.growth, undefined, `under ${CLAN_FLOORS.growth_days} days`);
  assert.equal(y.lines, undefined, "no full roster, no lines");
  assert.equal(y.roster, undefined);
  assert.equal(y.war_cards, undefined);
  assert.equal(y.months, undefined, "under three milestones");
});

test("the nightly run stores followed clans with the players, once", async () => {
  const startedAt = new Date(NOW);
  const run = await storeYearRecaps(scratch.db, { year: 2026, startedAt });
  assert.equal(run.clans, 3);
  assert.equal(run.clan_recaps, 2);
  assert.equal(run.written, 2);
  const row = await readYearRecap(scratch.db, {
    kind: "clan",
    tag: BIG,
    year: 2026,
  });
  assert.equal(row.facts.war.weeks, 40);
  const again = await storeYearRecaps(scratch.db, {
    year: 2026,
    startedAt: new Date(NOW + DAY),
  });
  assert.equal(again.clans, 3);
  assert.equal(again.written, 0);
  const byHand = await storeYearRecaps(scratch.db, {
    year: 2026,
    clanTag: THIN,
  });
  assert.deepEqual([byHand.clans, byHand.clan_recaps], [1, 0]);
});

test("your part: a current member's own year in the clan; none for one who left", async () => {
  const part = await yourPartInClan(scratch.db, {
    clanTag: BIG,
    playerTag: MEMBERS[2],
    year: 2026,
    nowMs: NOW,
  });
  assert.equal(part.war_weeks, 40);
  assert.equal(part.war_decks, 160);
  assert.equal(part.donated, 100);
  assert.ok(part.weeks_in_clan >= 47);
  assert.equal(
    await yourPartInClan(scratch.db, {
      clanTag: BIG,
      playerTag: LEAVER,
      year: 2026,
      nowMs: NOW,
    }),
    null,
  );
});

test("the ladder: every current member gets exactly one line, whatever the record", () => {
  let seed = 7;
  const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  const weeksIn = Array.from({ length: 30 }, (_, i) => ({
    key: `150:${i}`,
    closed_at: iso(Date.parse("2026-03-02T10:00:00Z") + i * WEEK),
  }));
  for (let round = 0; round < 200; round += 1) {
    const joined = pick([
      null,
      "2026-01-01T00:00:00Z",
      "2026-10-30T00:00:00Z",
      "2026-12-01T00:00:00Z",
    ]);
    const m = {
      player_tag: member(round % 50),
      joined_observed_at: joined,
      baseline: pick([true, false]),
      role: pick(["member", "elder"]),
      reads: pick([
        [],
        [
          {
            trophies: pick([null, 5000]),
            best_trophies: pick([null, 13_000]),
            total_donations: pick([null, 10]),
            snapshot_date: "2026-05-01",
          },
        ],
        [
          {
            trophies: 5000,
            best_trophies: 13_000,
            total_donations: 10,
            snapshot_date: "2026-05-01",
          },
          {
            trophies: pick([5100, 7000]),
            best_trophies: pick([13_500, 14_200]),
            total_donations: pick([20, 3000]),
            snapshot_date: "2026-09-01",
          },
        ],
      ]),
      war: new Map(
        weeksIn.filter(() => rand() > 0.3).map((w) => [w.key, pick([0, 1, 4])]),
      ),
      roles: pick([
        [],
        [{ role_before: "member", role_after: "elder", at: "2026-06-01" }],
        [{ role_before: "elder", role_after: "member", at: "2026-06-01" }],
      ]),
      gap: pick([true, false]),
    };
    const line = memberLine(m, {
      fromMs: Date.parse("2026-01-01T00:00:00Z"),
      from: "2026-01-01T00:00:00.000Z",
      nowMs: NOW,
      weeks: weeksIn,
      firstReadMs: pick([null, Date.parse("2026-01-01T23:59:59Z")]),
    });
    assert.equal(line.player_tag, m.player_tag);
    assert.ok(
      LADDER.some(([r]) => r === line.rung),
      line.rung,
    );
  }
  // And a clan's lines are one per member, never more, never fewer.
  const members = MEMBERS.map((t) => ({
    player_tag: t,
    joined_observed_at: "2026-02-01T00:00:00Z",
    baseline: true,
    role: "member",
  }));
  const facts = clanRecapFacts({
    year: 2026,
    nowMs: NOW,
    clan: {
      clan_tag: BIG,
      roster_recorded_all: true,
      first_seen_at: "2026-01-01",
    },
    weeks: weeksIn.map((w) => ({
      ...w,
      season_id: 150,
      section_index: Number(w.key.split(":")[1]),
      rank: 1,
    })),
    members,
  });
  assert.equal(facts.lines.length, 50);
  assert.equal(new Set(facts.lines.map((l) => l.player_tag)).size, 50);
});

test("donations count only within a stay: a member who left and came back", async () => {
  // Two stays in YOUNG for the player who left BIG: February to May 1,
  // then from August 1. In between they gave 3,800 cards in another clan
  // (no readings here).
  const { db } = scratch;
  const tag = LEAVER;
  await db.query(
    `insert into clan_membership(clan_tag,player_tag,joined_observed_at,left_observed_at,baseline)
     values ($1,$2,'2026-02-01T00:00:00Z','2026-05-01T09:00:00Z',false),
            ($1,$2,'2026-08-01T00:00:00Z',null,false)`,
    [YOUNG, tag],
  );
  for (const [date, given] of [
    ["2026-03-01", 1000],
    ["2026-04-30", 1200],
    ["2026-08-02", 5000],
    ["2026-11-01", 5300],
  ])
    await db.query(
      `insert into player_snapshot_daily(player_tag,snapshot_date,clan_tag,total_donations)
       values ($1,$2,$3,$4)`,
      [tag, date, YOUNG, given],
    );
  const part = await yourPartInClan(db, {
    clanTag: YOUNG,
    playerTag: tag,
    year: 2026,
    nowMs: NOW,
  });
  assert.equal(part.donated, 500, "200 in the first stay, 300 in the second");

  const reads = [
    { snapshot_date: "2026-03-01", total_donations: 1000 },
    { snapshot_date: "2026-04-30", total_donations: 1200 },
    { snapshot_date: "2026-08-02", total_donations: 5000 },
    { snapshot_date: "2026-11-01", total_donations: 5300 },
  ];
  const stays = [
    { joined_observed_at: "2026-08-01T00:00:00Z", left_observed_at: null },
    {
      joined_observed_at: "2026-02-01T00:00:00Z",
      left_observed_at: "2026-05-01T09:00:00Z",
    },
  ];
  assert.equal(donatedInStays(reads, stays), 500);
  assert.equal(donatedInStays(reads, undefined), 4300, "one stay: as before");
  // One reading a stay: nothing established, nothing claimed.
  assert.equal(donatedInStays([reads[1], reads[2]], stays), null);
  // A day a stay ended and the next began is ambiguous and dropped.
  assert.equal(
    donatedInStays(
      [
        { snapshot_date: "2026-04-01", total_donations: 10 },
        { snapshot_date: "2026-05-01", total_donations: 900 },
        { snapshot_date: "2026-06-01", total_donations: 950 },
      ],
      [
        {
          joined_observed_at: "2026-01-01",
          left_observed_at: "2026-05-01T09:00:00Z",
        },
        { joined_observed_at: "2026-05-01T18:00:00Z", left_observed_at: null },
      ],
    ),
    null,
  );
  // The ladder line: 3,800 across the gap would have cleared 1,000.
  const line = memberLine(
    {
      player_tag: tag,
      joined_observed_at: "2026-08-01T00:00:00Z",
      baseline: false,
      reads,
      stays,
      gap: true,
    },
    {
      fromMs: Date.parse("2026-01-01T00:00:00Z"),
      from: "2026-01-01T00:00:00.000Z",
      nowMs: NOW,
      weeks: [],
      firstReadMs: null,
    },
  );
  assert.notEqual(line.rung, "donated");
});
