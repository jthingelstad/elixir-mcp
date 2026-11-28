/**
 * What the RSS feed may carry is decided by its own build (rssOptions in
 * home-feed.mjs), from the stored stories (readFeedStories) or from the
 * record (readFeedBuilt, its way back): Home's week is built
 * interactively and with people lines, the feed's is neither. Pinned here
 * with a leader. No fact type is leaders-only since 2026-11-24 (an away
 * became the clan's), so Home and both feed reads carry the clan's facts,
 * an away included, and the feed carries no people line.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { scratchDb } from "../../ingest/test/helpers.mjs";
import {
  readFeedBuilt,
  readFeedStories,
  readHomeFeed,
} from "../src/activity/home-feed.mjs";

const CLAN = "#0CPP";
const MEMBER = "#08U2";
const LEADER = "#02YQ";
let ctx, leader;

const kinds = (week) => week.items.map((it) => it.kind);

before(async () => {
  ctx = await scratchDb("feed_week");
  const db = ctx.db;
  leader = (
    await db.query(
      `insert into account(email_hash,status,kind,timezone)
       values ('feed-week-leader','approved','person','UTC') returning account_id`,
    )
  ).rows[0].account_id;
  await db.query("insert into clan(clan_tag,name) values ($1,'Example Clan')", [
    CLAN,
  ]);
  for (const [tag, name, role] of [
    [MEMBER, "Invented Member", "member"],
    [LEADER, "Invented Leader", "leader"],
  ]) {
    await db.query("insert into player(player_tag,name) values ($1,$2)", [
      tag,
      name,
    ]);
    await db.query(
      `insert into clan_membership(clan_tag,player_tag,role,joined_observed_at)
       values ($1,$2,$3,'2026-11-01T00:00:00Z')`,
      [CLAN, tag, role],
    );
  }
  await db.query(
    `insert into claim(account_id,player_tag,is_primary,relationship,status)
     values ($1,$2,true,'primary','verified')`,
    [leader, LEADER],
  );
  await db.query(
    `insert into account_clan(account_id,clan_tag) values ($1,$2)`,
    [leader, CLAN],
  );
  // Two facts the clan sees, an hour ago.
  for (const [type, detail, visibility] of [
    [
      "award_standing",
      {
        award: "Example award",
        award_id: "example-award",
        season_id: 137,
        place: 1,
        value: 4,
        unit: "donations",
        as_of: new Date().toISOString(),
      },
      "clan",
    ],
    ["member_away", { until: null }, "clan"],
  ])
    await db.query(
      `insert into attested_fact
       (subject_kind,clan_tag,player_tag,fact_type,detail,visibility,
        source,source_ref,attester_account_id,attester_tag,attester_role,
        occurred_at,recorded_at)
       values ('clan',$1,$2,$3,$4,$5,'clan.poapkings.com',$3,$6,$7,'leader',
               now() - interval '1 hour', now() - interval '1 hour')`,
      [CLAN, MEMBER, type, detail, visibility, leader, LEADER],
    );
});
after(async () => ctx?.drop());

test("the feed's week carries the clan's facts, an away included", async () => {
  const now = Date.now();
  const quiet = { wakeStory: null, wakeClan: null, log: () => {} };
  for (const feed of [
    await readFeedStories(ctx.db, leader, { timezone: "UTC", now, ...quiet }),
    await readFeedBuilt(ctx.db, leader, { timezone: "UTC", now }),
  ]) {
    assert.ok(kinds(feed).includes("award_standing"), "the clan's fact");
    assert.ok(kinds(feed).includes("member_away"), "an away is the clan's");
    assert.equal(
      feed.items.some((it) => it.section === "people"),
      false,
      "no people line in the feed",
    );
  }
  // Home serves the same facts.
  const home = await readHomeFeed(ctx.db, leader, {
    timezone: "UTC",
    now,
    ...quiet,
  });
  assert.ok(kinds(home).includes("member_away"));
});
