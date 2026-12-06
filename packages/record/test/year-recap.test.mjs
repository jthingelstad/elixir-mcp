import assert from "node:assert/strict";
import test from "node:test";
import { SESSION_GAP_MS, sessionsOf, startsSession } from "../src/sessions.mjs";
import {
  RECAP_MIN_BATTLES,
  RECAP_MIN_DAYS,
  playerRecapFacts,
} from "../src/year-recap.mjs";

const DAY = 86_400_000;
const at = (s) => Date.parse(s);
const iso = (ms) => new Date(ms).toISOString();

/** `perDay` battles of `type` a day, ten minutes apart from 18:00Z, on
 *  `days` days from `start` every `step` days. */
function play({
  start,
  days,
  perDay = 2,
  step = 1,
  type = "PvP",
  deck = "d1",
  event_tag = null,
}) {
  const out = [];
  for (let d = 0; d < days; d += 1)
    for (let i = 0; i < perDay; i += 1)
      out.push({
        battle_time: iso(
          at(start) + d * step * DAY + 18 * 3_600_000 + i * 600_000,
        ),
        type,
        deck_hash: deck,
        event_tag,
      });
  return out;
}

const snap = (date, extra = {}) => ({
  snapshot_date: date,
  trophies: 7000,
  best_trophies: 7500,
  wins: 1000,
  three_crown_wins: 400,
  collection_level: 50,
  total_donations: 5000,
  ...extra,
});

const decks = new Map([
  [
    "d1",
    {
      card_ids: [
        26000000, 26000001, 26000002, 26000003, 26000004, 26000005, 26000006,
        26000007,
      ],
      archetype_label: "Hog Rider cycle",
    },
  ],
  [
    "w1",
    {
      card_ids: [
        26000000, 26000010, 26000011, 26000012, 26000013, 26000014, 26000015,
        26000016,
      ],
      archetype_label: null,
    },
  ],
]);

test("one session rule: a gap of thirty minutes or more starts a new one", () => {
  assert.equal(SESSION_GAP_MS, 30 * 60_000);
  assert.equal(startsSession(null, 0), true);
  assert.equal(startsSession(0, SESSION_GAP_MS - 1), false);
  assert.equal(startsSession(0, SESSION_GAP_MS), true);
  const t0 = at("2026-03-02T18:00:00Z");
  const s = sessionsOf([
    t0 + 29 * 60_000,
    t0,
    t0 + 59 * 60_000,
    t0 + 2 * 3_600_000,
  ]);
  // 0 and 29 min together; 59 min is exactly 30 after 29: a new session.
  assert.deepEqual(
    s.map((x) => x.battles),
    [2, 1, 1],
  );
  assert.equal(s[0].startMs, t0);
});

test("a full year: every section, facts only", () => {
  const battles = [
    ...play({ start: "2026-01-05", days: 150, perDay: 2, step: 2 }),
    ...play({
      start: "2026-01-06",
      days: 15,
      perDay: 1,
      step: 7,
      type: "riverRacePvP",
      deck: "w1",
    }),
    {
      battle_time: "2026-02-03T12:00:00.000Z",
      type: "riverRaceDuel",
      deck_hash: null,
      event_tag: null,
      round_decks: ["w1", "w1"],
    },
    {
      battle_time: "2026-11-03T12:00:00.000Z",
      type: "riverRaceDuelColosseum",
      deck_hash: null,
      event_tag: null,
      round_decks: ["w1", "w1", "w1"],
    },
    ...play({
      start: "2026-04-02",
      days: 4,
      perDay: 3,
      step: 2,
      type: "trail",
      deck: null,
      event_tag: "ev1",
    }),
    // Last year's battles never count.
    ...play({ start: "2025-12-01", days: 10, perDay: 5 }),
  ];
  const snapshots = [
    snap("2026-01-05"),
    snap("2026-06-01", { trophies: 7600, best_trophies: 7700 }),
    snap("2026-12-01", {
      trophies: 8100,
      best_trophies: 8200,
      wins: 1250,
      three_crown_wins: 480,
      collection_level: 62,
      total_donations: 6400,
    }),
  ];
  const events = [
    {
      event_type: "card_leveled",
      at: "2026-03-01T00:00:00Z",
      card_id: 26000001,
    },
    {
      event_type: "card_leveled",
      at: "2026-04-01T00:00:00Z",
      card_id: 26000001,
    },
    {
      event_type: "card_leveled",
      at: "2026-05-01T00:00:00Z",
      card_id: 26000002,
    },
    {
      event_type: "best_trophies_band",
      at: "2026-07-01T00:00:00Z",
      step: 8000,
    },
    {
      event_type: "arena_changed",
      at: "2026-07-02T00:00:00Z",
      arena_from: 54000020,
      arena_to: 54000021,
      arena_to_name: "Arena 21",
    },
    {
      event_type: "badge_earned",
      at: "2026-08-01T00:00:00Z",
      badge_name: "Classic12Wins",
      level: 1,
    },
    {
      event_type: "badge_earned",
      at: "2026-08-02T00:00:00Z",
      badge_name: "MasteryHogRider",
      level: 3,
    },
  ];
  const facts = playerRecapFacts({
    year: 2026,
    battles,
    snapshots,
    events,
    badges: [
      { name: "Classic12Wins", level: 1, max_level: 8, progress: 3 },
      { name: "MasteryHogRider", level: 5 },
    ],
    polSeasons: [
      { season_month: "2026-03", league: 5, trophies: 0, rank: null },
      { season_month: "2026-05", league: 7, trophies: 1800, rank: 4000 },
      { season_month: "2025-12", league: 7, trophies: 2500, rank: 10 },
    ],
    progress: [
      {
        mode: "2v2League",
        first_day: "2026-02-01",
        first_trophies: 100,
        max_trophies: 900,
        best_trophies: 900,
      },
      {
        mode: "unknownMode",
        first_day: "2026-02-01",
        first_trophies: 0,
        max_trophies: 9,
        best_trophies: 9,
      },
    ],
    warWeeks: { weeks: 15, decks_used: 60, first_week: "2026-01-12T10:00:00Z" },
    decks,
    titles: new Map([["ev1", "Mirror Draft"]]),
  });

  assert.equal(facts.activity.battles, 300 + 15 + 2 + 12);
  assert.equal(facts.since.battles, "2026-01-05T18:00:00.000Z");
  assert.equal(facts.since.reads, "2026-01-05");
  assert.deepEqual(facts.activity.wins, {
    count: 250,
    from: 1000,
    to: 1250,
    since: "2026-01-05",
  });
  assert.equal(facts.activity.three_crown_wins.count, 80);
  assert.ok(facts.activity.days_played >= 150);
  assert.ok(facts.activity.sessions >= facts.activity.days_played);
  assert.equal(facts.activity.biggest_session.battles, 3);

  assert.deepEqual(facts.modes.played.slice(0, 3), [
    { mode: "ladder", name: "Trophy Road", battles: 300 },
    { mode: "war", name: "Clan Wars", battles: 17 },
    { mode: "event", name: "Mirror Draft", battles: 12 },
  ]);
  const tr = facts.modes.trophy_road;
  assert.equal(tr.start_trophies, 7000);
  assert.equal(tr.end_trophies, 8100);
  assert.equal(tr.best_trophies, 8200);
  assert.equal(tr.best_trophies_start, 7500);
  assert.deepEqual(tr.bands, [8000]);
  assert.deepEqual(tr.arenas, [
    { arena_id: 54000021, name: "Arena 21", at: "2026-07-02T00:00:00.000Z" },
  ]);
  // A duel is one battle, as every battle count in Elixir reads it.
  assert.deepEqual(facts.modes.clan_wars, {
    battles: 17,
    since: "2026-01-06T18:00:00.000Z",
    duels: 2,
    colosseum_duels: 1,
    weeks: { played: 15, decks_used: 60, since: "2026-01-12T10:00:00.000Z" },
  });
  // The rated season, and never last year's.
  assert.deepEqual(
    facts.modes.path_of_legends.seasons.map((s) => s.season_month),
    ["2026-03", "2026-05"],
  );
  assert.equal(
    facts.modes.path_of_legends.best_league_name,
    "Ultimate Champion",
  );
  assert.deepEqual(facts.modes.side_modes, [
    {
      mode: "2v2League",
      name: "2v2 League",
      best_trophies: 900,
      seasons: 1,
      since: "2026-02-01",
    },
  ]);

  assert.deepEqual(facts.badges.case, [
    { name: "Classic12Wins", level: 1, max_level: 8, progress: 3 },
  ]);
  assert.deepEqual(
    facts.badges.new.badges.map((b) => b.name),
    ["Classic12Wins"],
  );
  assert.deepEqual(facts.badges.mastery, {
    count: 1,
    top: [{ name: "MasteryHogRider", level: 5 }],
  });

  assert.equal(facts.cards.deck.archetype_label, "Hog Rider cycle");
  assert.equal(facts.cards.deck.battles, 300);
  assert.equal(facts.cards.deck.mode_name, "Trophy Road");
  // Cards count games: once a battle, and once each round of a duel
  // (300 Trophy Road + 15 war battles + 5 duel rounds).
  assert.deepEqual(facts.cards.most_played[0], {
    card_id: 26000000,
    games: 320,
  });
  assert.deepEqual(facts.cards.most_played[1], {
    card_id: 26000001,
    games: 300,
  });
  assert.deepEqual(facts.cards.leveled, {
    count: 2,
    since: "2026-03-01T00:00:00.000Z",
  });
  assert.deepEqual(facts.cards.collection_level, {
    from: 50,
    to: 62,
    since: "2026-01-05",
  });
  assert.deepEqual(facts.giving, {
    donated: 1400,
    from: 5000,
    to: 6400,
    since: "2026-01-05",
  });

  // Facts only: no opponent, no time of day, no deck switching, no account.
  const text = JSON.stringify(facts);
  for (const banned of ["opponent", "hour", "switch", "account", "win_rate"])
    assert.equal(text.includes(banned), false, banned);
});

test("a record that starts in October says so, and small sections fall away", () => {
  const facts = playerRecapFacts({
    year: 2026,
    battles: play({ start: "2026-10-12", days: 40, perDay: 2 }),
    snapshots: [
      snap("2026-10-12"),
      snap("2026-11-20", { total_donations: 5040 }),
    ],
    decks,
  });
  assert.equal(facts.since.battles, "2026-10-12T18:00:00.000Z");
  assert.equal(facts.since.reads, "2026-10-12");
  assert.equal(facts.recorded_days, 40);
  assert.equal(facts.modes.trophy_road.since, "2026-10-12T18:00:00.000Z");
  // Below the giving floor (40 donated), no giving fact; no war, no badges.
  assert.equal(facts.giving, undefined);
  assert.equal(facts.modes.clan_wars, undefined);
  assert.equal(facts.badges, undefined);
});

test("below the floor, no recap", () => {
  // Enough days, too few battles.
  assert.equal(
    playerRecapFacts({
      year: 2026,
      battles: play({
        start: "2026-01-05",
        days: RECAP_MIN_BATTLES - 1,
        perDay: 1,
      }),
    }),
    null,
  );
  // Enough battles, too few days.
  assert.equal(
    playerRecapFacts({
      year: 2026,
      battles: play({
        start: "2026-01-05",
        days: RECAP_MIN_DAYS - 1,
        perDay: 5,
      }),
    }),
    null,
  );
  // Profile reads count as recorded days.
  const facts = playerRecapFacts({
    year: 2026,
    battles: play({ start: "2026-01-05", days: 9, perDay: 6 }),
    snapshots: Array.from({ length: 25 }, (_, i) =>
      snap(iso(at("2026-02-01") + i * DAY).slice(0, 10)),
    ),
  });
  assert.equal(facts.recorded_days, 34);
  // Fewer than ten days played: no day, session or week facts.
  assert.equal(facts.activity.days_played, undefined);
});

test("a session splits at exactly thirty minutes", () => {
  const t0 = at("2026-05-04T18:00:00Z");
  const battles = [];
  // 60 days with one battle at 18:00; on day 0 three more, at +29, +58
  // (29 after the last: same session) and +88 min (30 after: a new one).
  for (let d = 0; d < 60; d += 1)
    battles.push({
      battle_time: iso(t0 + d * DAY),
      type: "PvP",
      deck_hash: "d1",
    });
  for (const m of [29, 58, 88])
    battles.push({
      battle_time: iso(t0 + m * 60_000),
      type: "PvP",
      deck_hash: "d1",
    });
  const facts = playerRecapFacts({ year: 2026, battles, decks });
  assert.equal(facts.activity.sessions, 61);
  assert.deepEqual(facts.activity.biggest_session, {
    battles: 3,
    started_at: iso(t0),
  });
});

test("a reading counts by when it was observed, never by its game day's date", () => {
  // Snapshot rows are keyed by game day (10:00Z to 10:00Z), so the row of
  // 2026-12-31 can hold a read of 2027-01-01 06:00Z, and the row of
  // 2025-12-31 one of 2026-01-01 06:00Z.
  const battles = play({ start: "2026-02-01", days: 40, perDay: 2 });
  const read = (date, from, to, extra) => ({
    ...snap(date, extra),
    read_from: from,
    read_to: to ?? from,
  });
  const facts = playerRecapFacts({
    year: 2026,
    battles,
    snapshots: [
      // Wholly in 2025: never read.
      read("2025-12-30", "2025-12-30T20:00:00Z", null, { wins: 1 }),
      // Its profile was read in 2025, its roster numbers in 2026: part
      // of it is last year's, so it is not this year's first reading.
      read("2025-12-31", "2025-12-31T23:00:00Z", "2026-01-01T02:00:00Z", {
        wins: 2,
      }),
      // The 2025-12-31 game day, observed on the year's first morning.
      read("2025-12-31", "2026-01-01T06:00:00Z", null, { wins: 900 }),
      read("2026-06-01", "2026-06-01T12:00:00Z", null, { wins: 1000 }),
      read("2026-12-30", "2026-12-31T08:00:00Z", null, { wins: 1200 }),
      // The 2026-12-31 game day, observed on 2027's first morning.
      read("2026-12-31", "2027-01-01T06:00:00Z", null, { wins: 5000 }),
      // No stamps at all: its game day runs into 2027, so it may be 2027's.
      snap("2026-12-31", { wins: 6000 }),
    ],
  });
  assert.deepEqual(facts.activity.wins, {
    count: 300,
    from: 900,
    to: 1200,
    since: "2026-01-01",
  });
  assert.equal(facts.since.reads, "2026-01-01");
  // An unstamped row wholly inside the year still counts, by its game day.
  const old = playerRecapFacts({
    year: 2026,
    battles,
    snapshots: [
      snap("2026-03-01", { wins: 10 }),
      snap("2026-12-30", { wins: 20 }),
    ],
  });
  assert.equal(old.activity.wins.count, 10);
  assert.equal(old.activity.wins.since, "2026-03-01");
});
