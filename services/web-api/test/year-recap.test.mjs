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
