import { test } from "node:test";
import assert from "node:assert/strict";
import { RACE_MATCHMAKING, admissionValue, admit } from "../src/admission.mjs";
import { fixture } from "./helpers.mjs";

test("all fixture payloads admit", async () => {
  const cases = [
    ["player", "player/profile.json"],
    ["player_battlelog", "player_battlelog/with_boat_and_duel.json"],
    ["player_battlelog", "player_battlelog/with_clanmate_2v2.json"],
    ["player_battlelog", "player_battlelog/with_colosseum_duel.json"],
    ["player_battlelog", "player_battlelog/with_path_of_legend.json"],
    ["player_battlelog", "player_battlelog/empty.json"],
    ["clan", "clan/roster.json"],
    ["currentriverrace", "currentriverrace/war_day.json"],
    ["currentriverrace", "currentriverrace/training.json"],
    ["currentriverrace", "currentriverrace/colosseum.json"],
  ];
  for (const [endpoint, file] of cases) {
    const result = admit(endpoint, await fixture(file));
    assert.deepEqual(
      result,
      { ok: true },
      `${endpoint} ${file}: ${JSON.stringify(result)}`,
    );
  }
});

test("unknown endpoints are rejected, never silently admitted", () => {
  // `leaderboards` was the example here until 0069 made it a real
  // endpoint; the property is about a name the table does not know.
  const result = admit("no_such_endpoint", []);
  assert.equal(result.ok, false);
  assert.match(result.errors[0], /endpoint:unknown/);
});

test("clan member-count mismatch is rejected", async () => {
  const clan = await fixture("clan/roster.json");
  const corrupted = { ...clan, members: clan.members + 1 };
  const result = admit("clan", corrupted);
  assert.equal(result.ok, false);
  assert.ok(result.errors.includes("members:count-mismatch"));
});

test("duplicate roster tags are rejected", async () => {
  const clan = await fixture("clan/roster.json");
  const corrupted = {
    ...clan,
    memberList: [...clan.memberList, clan.memberList[0]],
  };
  corrupted.members = corrupted.memberList.length;
  const result = admit("clan", corrupted);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.endsWith("tag:duplicate")));
});

test("battlelog entry missing battleTime is rejected", async () => {
  const log = await fixture("player_battlelog/with_path_of_legend.json");
  const corrupted = [{ ...log[0] }];
  delete corrupted[0].battleTime;
  const result = admit("player_battlelog", corrupted);
  assert.equal(result.ok, false);
  assert.ok(result.errors.includes("[0].battleTime:missing"));
});

test("a battle time that is not a real instant, or is in the future, is rejected", async () => {
  const log = await fixture("player_battlelog/with_path_of_legend.json");
  const stamp = (date) =>
    date
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d{3}Z$/, ".000Z");
  const withTime = (battleTime) =>
    admit("player_battlelog", [{ ...log[0], battleTime }]);
  // A future time would move the observer's high-water mark past every
  // battle they then play; an impossible one fails the timestamp cast.
  for (const [battleTime, error] of [
    [stamp(new Date(Date.now() + 2 * 3600_000)), "[0].battleTime:future"],
    ["20261301T120000.000Z", "[0].battleTime:invalid"],
    ["20260230T120000.000Z", "[0].battleTime:invalid"],
    ["2026-09-05T12:00:00Z", "[0].battleTime:invalid"],
  ]) {
    const result = withTime(battleTime);
    assert.equal(result.ok, false, battleTime);
    assert.deepEqual(result.errors, [error]);
  }
  // Skew inside the slack, and any past time, are admitted.
  assert.equal(withTime(stamp(new Date(Date.now() + 5 * 60_000))).ok, true);
  assert.equal(withTime(log[0].battleTime).ok, true);
  // The read is the reference, so history replayed later, and a read
  // stamped ahead of this clock, are judged by when they were made.
  const ahead = new Date(Date.now() + 5 * 86_400_000);
  const replayed = (battleTime, fetchedAt) =>
    admit("player_battlelog", [{ ...log[0], battleTime }], null, { fetchedAt });
  assert.equal(
    replayed(stamp(ahead), new Date(ahead.getTime() + 60_000).toISOString()).ok,
    true,
  );
  assert.equal(
    replayed(
      stamp(ahead),
      new Date(ahead.getTime() - 2 * 3600_000).toISOString(),
    ).ok,
    false,
  );
});

test("riverrace periodIndex/sectionIndex cross-check enforced", async () => {
  const rr = await fixture("currentriverrace/war_day.json");
  const corrupted = { ...rr, sectionIndex: rr.sectionIndex + 1 };
  const result = admit("currentriverrace", corrupted);
  assert.equal(result.ok, false);
  assert.ok(result.errors.includes("periodIndex:section-cross-check-failed"));
});

test("a race in matchmaking is its own admission, never a rejection (S137 roll, 2026-10-05)", () => {
  // The whole body the API served for about two minutes after the season
  // roll's 404, before the bracket was drawn (cr-agent-api-docs
  // models/river-race.md).
  const result = admit(
    "currentriverrace",
    { periodIndex: 0, sectionIndex: 0, state: "matchmaking" },
    "#0YUR9",
  );
  assert.deepEqual(result, {
    ok: false,
    state: RACE_MATCHMAKING,
    errors: [],
  });
  assert.equal(admissionValue(result), "matchmaking");
  assert.equal(admissionValue({ ok: true }), "admitted");
  assert.equal(admissionValue({ ok: false, errors: ["x"] }), "rejected");
});

test("matchmaking excuses only a race with no clan", async () => {
  const rr = await fixture("currentriverrace/war_day.json");
  const result = admit("currentriverrace", {
    ...rr,
    state: "matchmaking",
    clans: [],
  });
  assert.deepEqual(result, { ok: false, errors: ["clans:missing"] });
  // A body without its indexes is not the matchmaking shape either.
  assert.equal(
    admit("currentriverrace", { state: "matchmaking" }).state,
    undefined,
  );
  // And matchmaking is a race state only.
  assert.equal(
    admit("clan", { periodIndex: 0, sectionIndex: 0, state: "matchmaking" })
      .state,
    undefined,
  );
});

test("identity binding: a payload about someone else never admits (sol-6 F4)", async () => {
  const { admit } = await import("../src/admission.mjs");
  const player = {
    tag: "#20JJJ2CCRU",
    name: "King Thing",
    battleCount: 5000,
  };
  assert.equal(admit("player", player, "#20JJJ2CCRU").ok, true);
  const wrong = admit("player", player, "#00C298UC");
  assert.equal(wrong.ok, false);
  assert.ok(wrong.errors.some((e) => e.startsWith("identity:mismatch")));

  // Battlelog: every battle must include the observer.
  const battle = (tag) => ({
    battleTime: "20260905T120000.000Z",
    type: "PvP",
    team: [{ tag, cards: [] }],
    opponent: [{ tag: "#00C298UC", cards: [] }],
  });
  const own = admit("player_battlelog", [battle("#20JJJ2CCRU")], "#20JJJ2CCRU");
  assert.equal(own.ok, true);
  const foreign = admit(
    "player_battlelog",
    [battle("#20JJJ2CCRU"), battle("#0JY8UYYG")],
    "#20JJJ2CCRU",
  );
  assert.equal(foreign.ok, false);
  assert.ok(foreign.errors.some((e) => e.includes("observer-missing")));

  // Without an entity key (legacy callers), shape-only admission holds.
  assert.equal(admit("player", player).ok, true);
});
