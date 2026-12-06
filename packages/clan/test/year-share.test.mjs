/**
 * A leader shares the clan's year (2026-12-06), over the real handler:
 * the chat line and the Discord state are a Leader's and Co-Leader's
 * read, the post their act (after the role check every leader mutation
 * takes); an elder or a member gets neither, and a refusal from the post
 * comes back as it was given. Synthetic names only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "@elixir-mcp/clan/handler.mjs";
import {
  cookieHeader,
  createTestAccount,
  fakeRecord,
  player,
  req,
  rosterBody,
  signIn,
} from "./fakes.mjs";

const TAG = "#0QC8RCGY";
const BASE = "/api/clans/0QC8RCGY/year";

function harness(role, { answer = null } = {}) {
  const calls = [];
  const record = fakeRecord({
    players: [player({ clan_role: role })],
    roster: rosterBody([
      { player_tag: "#098R2R0PUL", name: "Ada", role, trophies: 9000 },
    ]),
  });
  const handler = createHandler({
    record,
    ...createTestAccount(),
    yearShare: {
      async view(tag) {
        calls.push(["view", tag]);
        return {
          year: 2026,
          chat_line: "Example Clan 2026. Your own year is waiting in Elixir.",
          discord: { connected: true, available: true, posted_at: null },
        };
      },
      async post(tag) {
        calls.push(["post", tag]);
        return answer ?? { status: 200, posted_at: "2026-12-20T12:00:00.000Z" };
      },
    },
    appUrl: "https://elixir.test/clan",
    elixirUrl: "https://elixir.test",
    log: { info() {}, warn() {}, error() {} },
  });
  return { handler, calls };
}

async function as(h) {
  const cookies = cookieHeader((await signIn(h)).sessionCookie);
  return async (method, path) => {
    const r = await h.handler(req(method, `${BASE}${path}`, { cookies }));
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
}

test("a leader and a co-leader read the chat line and post the year", async () => {
  for (const role of ["leader", "coLeader"]) {
    const h = harness(role);
    const call = await as(h);
    const view = await call("GET", "/share");
    assert.equal(view.status, 200, role);
    assert.match(view.body.chat_line, /Your own year is waiting in Elixir/);
    assert.equal(view.body.discord.available, true);
    const posted = await call("POST", "/discord");
    assert.equal(posted.status, 200, JSON.stringify(posted.body));
    assert.equal(posted.body.posted_at, "2026-12-20T12:00:00.000Z");
    assert.deepEqual(h.calls, [
      ["view", TAG],
      ["post", TAG],
    ]);
  }
});

test("an elder or a member neither reads the line nor posts", async () => {
  for (const role of ["elder", "member"]) {
    const h = harness(role);
    const call = await as(h);
    const view = await call("GET", "/share");
    assert.equal(view.status, 403, role);
    assert.equal(view.body.error, "leaders_only");
    const post = await call("POST", "/discord");
    assert.equal(post.status, 403, role);
    assert.equal(post.body.error, "leaders_only");
    assert.deepEqual(h.calls, []);
  }
});

test("a repeat within the window comes back refused, as the post said", async () => {
  const h = harness("leader", {
    answer: {
      status: 429,
      error: "too_soon",
      message: "The clan's year went to Discord within the hour.",
      again_at: "2026-12-20T13:00:00.000Z",
    },
  });
  const call = await as(h);
  const r = await call("POST", "/discord");
  assert.equal(r.status, 429);
  assert.equal(r.body.error, "too_soon");
  assert.equal(r.body.again_at, "2026-12-20T13:00:00.000Z");
});
