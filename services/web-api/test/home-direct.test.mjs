/**
 * Home's feed read from the stored stories (2026-11-28;
 * docs/notes/2026-11-28-timeline-story-home-read.md,
 * docs/notes/2026-11-28-timeline-stored-weeks-removed.md), through
 * the web door: every page reads the week ending now, More reads on from
 * its keyed place, so an item that arrives between pages neither repeats
 * one nor skips one, and an evidence read finds its item by id. On a
 * scratch database (golden rule 9); invented tags.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { scratchDb } from "../../../packages/ingest/test/helpers.mjs";
import { shownAt } from "@elixir-mcp/tools/activity/entries";
import { createSession } from "@elixir-mcp/auth";
import { makeHandler } from "../src/handler.mjs";

let scratch, direct;
const data = (r) => JSON.parse(r.body);

before(async () => {
  scratch = await scratchDb("home_direct");
  direct = makeHandler({
    databaseUrl: scratch.url,
    secret: "test",
    clan: async () => ({ statusCode: 404, body: "{}" }),
  });
});
after(async () => scratch.drop());

async function person(hash) {
  const id = (
    await scratch.db.query(
      "insert into account(email_hash,status) values ($1,'approved') returning account_id",
      [hash],
    )
  ).rows[0].account_id;
  const { token } = await createSession(scratch.db, {
    secret: "test",
    accountId: id,
    emailHash: hash,
  });
  return { id, token };
}

const iso = (ms) => new Date(ms).toISOString();
async function fact(tag, ref, atMs) {
  await scratch.db.query(
    `insert into attested_fact
       (subject_kind,player_tag,fact_type,detail,visibility,source,source_ref,occurred_at,recorded_at)
     values ('player',$1,'personal_record','{"game":"drop","score":10}','player',
             'drop.poapkings.com',$2,$3,$3)`,
    [tag, ref, iso(atMs)],
  );
}

test("Home pages by keyed place in the week ending now", async () => {
  const { id, token } = await person("home-direct-pages");
  const now = Date.now();
  const tags = Array.from(
    { length: 35 },
    (_, i) => `#0${"0289PYLQGRJCUV"[i % 14]}${"PYLQ"[Math.floor(i / 14)]}V2R`,
  );
  assert.equal(new Set(tags).size, 35);
  for (const [i, tag] of tags.entries()) {
    await scratch.db.query(
      `insert into player(player_tag,name) values ($1,$2)`,
      [tag, `Paged ${i}`],
    );
    await scratch.db.query(
      `insert into claim(account_id,player_tag,relationship,is_primary)
       values ($1,$2,'friend',false)`,
      [id, tag],
    );
    await fact(tag, `home-direct-${i}`, now - (i + 5) * 60_000);
  }
  const feed = (door, query) =>
    door({
      path: "/api/me/home/feed",
      method: "GET",
      headers: {
        cookie: `__Host-elixir_session=${token}`,
        "x-elixir-client": "web",
        "cloudfront-viewer-address": "8.8.4.4:443",
      },
      queryStringParameters: query,
    });
  const info = console.info;
  const lines = [];
  console.info = (s) => lines.push(String(s));
  let one, two;
  try {
    const first = await feed(direct, {});
    assert.equal(first.statusCode, 200, first.body);
    one = data(first);
    assert.equal(one.timeline.length, 30);
    assert.equal(one.total, 35);
    assert.equal(one.counts.everyone, 35);
    assert.equal(typeof one.next, "string");
    // A newer item lands between the pages: it is above the place the
    // first page ended, so More neither repeats nor skips one.
    await fact(tags[0], "home-direct-late", now - 60_000);
    const more = await feed(direct, { cursor: one.next });
    assert.equal(more.statusCode, 200, more.body);
    two = data(more);
  } finally {
    console.info = info;
  }
  assert.equal(two.timeline.length, 5);
  assert.equal(two.next, null);
  const items = [...one.timeline, ...two.timeline];
  assert.equal(new Set(items.map((it) => it.id)).size, 35);
  const at = items.map((it) => shownAt(it));
  assert.deepEqual(at, [...at].sort().reverse(), "newest first across pages");
  // The read is the week ending now, so More's window moved with it.
  assert.ok(Date.parse(two.window.to) >= Date.parse(one.window.to));
  const reads = lines
    .filter((s) => s.includes('"home_story_read"'))
    .map((s) => JSON.parse(s));
  assert.deepEqual(
    reads.map((l) => l.door),
    ["feed", "feed_more"],
  );
  for (const l of reads) assert.doesNotMatch(JSON.stringify(l), /#|Paged/);
  // The panel's line says the read was direct.
  assert.ok(
    lines.some(
      (s) => s.includes('"home_panel"') && s.includes('"direct":true'),
    ),
  );
});
