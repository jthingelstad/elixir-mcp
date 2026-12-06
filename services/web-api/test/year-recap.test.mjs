/** GET /api/player/year (0323): the stored year recap, signed in only,
 *  404 when there is none, with the unofficiality notice. */
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { createSession } from "@elixir-mcp/auth";
import { DISCLAIMER } from "@elixir-mcp/contracts";
import { scratchDb } from "../../../packages/ingest/test/helpers.mjs";
import {
  postFixture,
  AUTHOR_TAG,
  READER_TAG,
  STRANGER_TAG,
} from "../../../packages/posts/test/fixture.mjs";
import { makeHandler } from "../src/handler.mjs";

let ctx, handler, token;
const FACTS = { recorded_days: 40, activity: { battles: 80 } };

const call = (query, cookie = `__Host-elixir_session=${token}`) =>
  handler({
    method: "GET",
    path: "/api/player/year",
    queryStringParameters: query,
    headers: cookie ? { cookie } : {},
  });

before(async () => {
  ctx = await scratchDb("year_recap_route");
  const people = await postFixture(ctx.db, "year-recap");
  ({ token } = await createSession(ctx.db, {
    secret: "test",
    accountId: people.reader,
    emailHash: "year-recap-reader",
  }));
  handler = makeHandler({ databaseUrl: ctx.url, secret: "test" });
  await ctx.db.query(
    "insert into year_recap(subject_kind,subject_tag,year,version,facts) values ('player',$1,2026,1,$2)",
    [AUTHOR_TAG, FACTS],
  );
});
after(async () => ctx?.drop());

test("signed out is refused", async () => {
  const r = await call({ tag: AUTHOR_TAG }, null);
  assert.equal(r.statusCode, 401);
});

test("a bad tag or year is a 400", async () => {
  assert.equal((await call({ tag: "not a tag" })).statusCode, 400);
  assert.equal((await call({ tag: AUTHOR_TAG, year: "2025" })).statusCode, 400);
  assert.equal(
    (await call({ tag: AUTHOR_TAG, year: "twenty" })).statusCode,
    400,
  );
});

test("no recap is a 404", async () => {
  const r = await call({ tag: STRANGER_TAG });
  assert.equal(r.statusCode, 404, r.body);
  assert.equal(JSON.parse(r.body).error, "not_found");
});

test("the stored row, with the notice", async () => {
  const r = await call({
    tag: AUTHOR_TAG.slice(1).toLowerCase(),
    year: "2026",
  });
  assert.equal(r.statusCode, 200, r.body);
  const body = JSON.parse(r.body);
  assert.equal(body.player_tag, AUTHOR_TAG);
  assert.equal(body.year, 2026);
  assert.equal(body.version, 1);
  assert.equal(body.frozen_at, null);
  assert.equal(typeof body.computed_at, "string");
  assert.deepEqual(body.facts, FACTS);
  assert.equal(body.disclaimer, DISCLAIMER);
});

test("a row of a version this build does not know is not served", async () => {
  await ctx.db.query(
    "update year_recap set version = 2 where subject_tag = $1",
    [AUTHOR_TAG],
  );
  assert.equal((await call({ tag: AUTHOR_TAG })).statusCode, 404);
});

// ---------------------------------------------------- GET /api/clan/year

const CLAN = "#0GQ2YRL"; // invented
const GONE = "#0VJ8LQ"; // invented: left after the night's run
const CLAN_FACTS = {
  year: 2026,
  clan_tag: CLAN,
  war: { weeks: 6, first_places: 6, colosseum_weeks: 1, since: "2026-10-05" },
  lines: [
    {
      player_tag: AUTHOR_TAG,
      rung: "since",
      group: "since",
      day: "2026-05-01",
    },
    { player_tag: READER_TAG, rung: "all_year", group: "all_year" },
    { player_tag: GONE, rung: "since", group: "since", day: "2026-05-01" },
  ],
  roster: {
    joined: { count: 1, players: [GONE] },
    promotions: [],
    moved_on: 2,
  },
};

const clanCall = (query, who = token) =>
  handler({
    method: "GET",
    path: "/api/clan/year",
    queryStringParameters: query,
    headers: who ? { cookie: `__Host-elixir_session=${who}` } : {},
  });

// An exact key: the handler answers it before Clan's `GET /api/clan/**`
// family would (Clan has no /api/year, so it would be Clan's 404).
test("the clan's year: signed in, current members only, your part for a member", async () => {
  const { db } = ctx;
  await db.query(
    "insert into clan(clan_tag,name) values ($1,'Invented Clan') on conflict do nothing",
    [CLAN],
  );
  await db.query("insert into player(player_tag,name) values ($1,'Gone')", [
    GONE,
  ]);
  for (const [tag, left] of [
    [AUTHOR_TAG, null],
    [READER_TAG, null],
    [GONE, "2026-12-05T00:00:00Z"],
  ])
    await db.query(
      "insert into clan_membership(clan_tag,player_tag,joined_observed_at,left_observed_at,baseline) values ($1,$2,'2026-05-01T00:00:00Z',$3,true)",
      [CLAN, tag, left],
    );
  await db.query(
    "insert into year_recap(subject_kind,subject_tag,year,version,facts) values ('clan',$1,2026,1,$2)",
    [CLAN, CLAN_FACTS],
  );
  assert.equal((await clanCall({ tag: CLAN }, null)).statusCode, 401);
  assert.equal((await clanCall({ tag: "nope!" })).statusCode, 400);
  assert.equal((await clanCall({ tag: "#0GQ2YRP" })).statusCode, 404);
  const r = await clanCall({ tag: CLAN.slice(1), year: "2026" });
  assert.equal(r.statusCode, 200, r.body);
  const body = JSON.parse(r.body);
  assert.equal(body.clan_tag, CLAN);
  assert.equal(body.name, "Invented Clan");
  assert.deepEqual(
    body.facts.lines.map((l) => l.player_tag).sort(),
    [AUTHOR_TAG, READER_TAG].sort(),
  );
  assert.deepEqual(body.facts.roster.joined, { count: 0, players: [] });
  assert.ok(!r.body.includes(GONE), "who left is never named");
  assert.equal(body.your_part.player_tag, READER_TAG);
  assert.equal(body.disclaimer, DISCLAIMER);
  // A reader with no player in the clan gets the clan's year, not a part.
  const { token: outsider } = await createSession(ctx.db, {
    secret: "test",
    accountId: (
      await ctx.db.query(
        "select account_id from account where email_hash = 'year-recap-fan'",
      )
    ).rows[0].account_id,
    emailHash: "year-recap-fan",
  });
  const o = await clanCall({ tag: CLAN }, outsider);
  assert.equal(o.statusCode, 200, o.body);
  assert.equal(JSON.parse(o.body).your_part, undefined);
});
