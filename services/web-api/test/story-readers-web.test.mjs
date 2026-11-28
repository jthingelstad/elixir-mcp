/**
 * The web doors of the readers that moved off the stored weeks (stage 8,
 * 2026-11-28; docs/notes/2026-11-28-timeline-story-readers.md), on and off
 * by TimelineStoryHome: the RSS feed's probe validator, its 304 with no
 * read and its five-minute edge copy; the New pill's probe; the bell's
 * week; your own refresh's `feed_current`. Off answers as before. On a
 * scratch database (golden rule 9); invented tags.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { scratchDb } from "../../../packages/ingest/test/helpers.mjs";
import {
  storySpan,
  writeSubjectStories,
} from "@elixir-mcp/tools/activity/story-store";
import { countHomeNew } from "@elixir-mcp/tools/activity/home-feed";
import { createSession } from "@elixir-mcp/auth";
import { makeHandler } from "../src/handler.mjs";

const P = "#0UCRV89";
const MIN = 60_000;
const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();

let scratch, direct, stored, me;

before(async () => {
  scratch = await scratchDb("story_readers_web");
  const base = {
    databaseUrl: scratch.url,
    secret: "test",
    clan: async () => ({ statusCode: 404, body: "{}" }),
    storyBuild: "on",
    storyClans: "on",
  };
  direct = makeHandler({ ...base, storyHome: "on" });
  stored = makeHandler({ ...base, storyHome: "off" });
  const db = scratch.db;
  const hash = "story-readers-web";
  const id = (
    await db.query(
      `insert into account (email_hash, status, timezone)
       values ($1, 'approved', 'UTC') returning account_id`,
      [hash],
    )
  ).rows[0].account_id;
  const { token } = await createSession(db, {
    secret: "test",
    accountId: id,
    emailHash: hash,
  });
  me = { id, token };
  await db.query(`insert into player (player_tag, name) values ($1, 'Ash')`, [
    P,
  ]);
  await db.query(
    `insert into recording (subject_type, subject_tag, requested_by, origin)
     values ('player', $1, $2, 'claim')`,
    [P, id],
  );
  await db.query(
    `insert into claim (account_id, player_tag, is_primary, relationship,
       status, verified_at, notify)
     values ($1, $2, true, 'primary', 'verified', now(), true)`,
    [id, P],
  );
  for (const [i, played] of [DAY, DAY - 5 * MIN].entries()) {
    const bid = `story-readers-web-${i}`;
    await db.query(
      `insert into battle (battle_id, battle_time, type, type_class, created_at)
       values ($1, $2, 'PvP', 'pvp', $3)`,
      [bid, iso(Date.now() - played), iso(Date.now() - played + MIN)],
    );
    await db.query(
      `insert into battle_participant (battle_id, player_tag, battle_time,
         side, type, type_class, crowns, trophy_change, outcome)
       values ($1, $2, $3, 0, 'PvP', 'pvp', 3, 30, 'win')`,
      [bid, P, iso(Date.now() - played)],
    );
  }
  await writeSubjectStories(db, "player", P, storySpan(Date.now()));
});
after(async () => scratch.drop());

const call = (door, path, { method = "GET", query, headers = {} } = {}) =>
  door({
    path,
    method,
    headers: {
      cookie: `__Host-elixir_session=${me.token}`,
      "x-elixir-client": "web",
      "cloudfront-viewer-address": "8.8.4.4:443",
      ...headers,
    },
    queryStringParameters: query,
  });

/** console.info's lines of ours over `fn`, by `at`. */
async function lines(fn) {
  const kept = console.info;
  const seen = [];
  console.info = (s) => {
    try {
      seen.push(JSON.parse(String(s)));
    } catch {
      // Not a line of ours.
    }
  };
  try {
    const out = await fn();
    return { out, of: (at) => seen.filter((l) => l.at === at) };
  } finally {
    console.info = kept;
  }
}

test("RSS: the probe's validator, a 304 with no read, a five-minute edge copy", async () => {
  const made = await call(direct, "/api/me/rss", { method: "POST" });
  assert.equal(made.statusCode, 200, made.body);
  const token = JSON.parse(made.body).url.split("/").at(-1);
  const rss = (door, headers = {}) =>
    door({
      path: `/api/rss/${token}`,
      pathParam: token,
      method: "GET",
      headers: { "cloudfront-viewer-address": "8.8.4.4:443", ...headers },
    });
  const first = await lines(() => rss(direct));
  assert.equal(first.out.statusCode, 200, first.out.body);
  assert.match(first.out.headers.etag, /^"s1-[A-Za-z0-9_-]{27}"$/);
  assert.equal(
    first.out.headers["cache-control"],
    "public, max-age=300, s-maxage=300",
  );
  assert.ok(first.out.body.includes("<item>"));
  const [read] = first.of("rss_story_read");
  assert.equal(read.door, "rss");
  assert.equal(read.players_stored, 1);
  assert.equal(JSON.stringify(read).includes(token), false, "no token");

  // The same validator, nothing written since: a 304, and no read.
  const held = await lines(() =>
    rss(direct, { "if-none-match": first.out.headers.etag }),
  );
  assert.equal(held.out.statusCode, 304);
  assert.equal(held.out.body, "");
  assert.equal(held.out.headers.etag, first.out.headers.etag);
  assert.equal(held.of("rss_story_read").length, 0);

  // A write moves the validator: the whole feed again.
  await new Promise((r) => setTimeout(r, 5));
  await writeSubjectStories(scratch.db, "player", P, storySpan(Date.now()));
  const moved = await rss(direct, { "if-none-match": first.out.headers.etag });
  assert.equal(moved.statusCode, 200);
  assert.notEqual(moved.headers.etag, first.out.headers.etag);

  // Off: the stored week's body validator and the edge's hour, as before.
  const off = await rss(stored);
  assert.equal(off.statusCode, 200);
  assert.doesNotMatch(off.headers.etag, /s1-/);
  assert.equal(
    off.headers["cache-control"],
    "public, max-age=300, s-maxage=3600",
  );
  await scratch.db.query(`delete from rate_limit where bucket like 'rss#%'`);
});

test("the New pill: a probe of the markers, a count only when one moved", async () => {
  const now = Date.now();
  const quiet = await lines(() =>
    // A mark past every write (the route takes one up to a minute ahead).
    call(direct, "/api/me/home/feed/new", {
      query: { since: iso(now + 1_000) },
    }),
  );
  assert.equal(quiet.out.statusCode, 200, quiet.out.body);
  assert.deepEqual(JSON.parse(quiet.out.body), { new: 0, built_at: null });
  assert.equal(quiet.of("feed_new_story_read")[0].moved, 0);
  const since = iso(now - 2 * DAY);
  const moved = await lines(() =>
    call(direct, "/api/me/home/feed/new", { query: { since } }),
  );
  const body = JSON.parse(moved.out.body);
  assert.ok(body.new > 0);
  assert.equal(typeof body.built_at, "string");
  assert.equal(moved.of("feed_new_story_read")[0].moved, 1);
  // Off: the stored week's count (the row the RSS read off built), as
  // before.
  const off = await lines(() =>
    call(stored, "/api/me/home/feed/new", { query: { since } }),
  );
  const row = await countHomeNew(scratch.db, me.id, Date.parse(since));
  assert.deepEqual(JSON.parse(off.out.body), {
    new: row.fresh,
    built_at: row.builtAt.toISOString(),
  });
  assert.equal(off.of("feed_new_story_read").length, 0);
});

test("the bell reads its week from stories on, and stores one off", async () => {
  const on = await lines(() => call(direct, "/api/me/bell"));
  assert.equal(on.out.statusCode, 200, on.out.body);
  assert.equal(on.of("bell_story_read")[0].door, "bell");
  const { rows } = await scratch.db.query(
    `select 1 from bell_week where account_id = $1`,
    [me.id],
  );
  assert.equal(rows.length, 0);
  const off = await lines(() => call(stored, "/api/me/bell"));
  assert.equal(off.out.statusCode, 200);
  assert.equal(off.of("bell_story_read").length, 0);
  assert.deepEqual(
    JSON.parse(off.out.body).reactions,
    JSON.parse(on.out.body).reactions,
  );
});
