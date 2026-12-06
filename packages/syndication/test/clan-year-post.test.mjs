/**
 * A leader shares the clan's year (2026-12-06): the chat line under the
 * game's rules, and the post to the clan's Discord on a scratch database
 * with a fake outbox. Pinned: 200 characters or fewer, nothing the chat
 * filter blanks, no link, the close always kept; no channel, no post; one
 * post, a repeat within the hour refused (two at once post once), another
 * after it; the message a valid clan_activity one with the webhook still
 * sealed, the clan's name made literal and the one masked link the
 * shared year's. Every tag and name here is invented.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { validateTimelineDiscordMessage } from "@elixir-mcp/contracts";
import { CHAT_MAX, chatWarnings } from "@elixir-mcp/clan-engine";
import {
  REPOST_AFTER_MS,
  clanYearChatLine,
  clanYearDiscordContent,
  clanYearDiscordState,
  postClanYearToDiscord,
} from "../src/clan-year-post.mjs";
import { scratchDb } from "../../ingest/test/helpers.mjs";

const CLAN = "#0GQ2YRV";
const QUIET = "#0GQ2YRP"; // no Discord channel
const CHANNEL = "6f1d3c2a-4b5e-4f60-8a71-92b3c4d5e6f8";
const SEALED = { v: 1, iv: "aaaa", tag: "bbbb", ct: "cccc" };
const URL = "https://elixir.poapkings.com/share/abcdefghijklmnopqrstuvwx";
const T = Date.parse("2026-12-20T18:00:00Z");
const FACTS = {
  war: { weeks: 42, first_places: 40 },
  members_now: 50,
  growth: { donations_per_week: { to: 3200 } },
  lines: [{ player_tag: "#0VJ8LU", rung: "all_year", group: "all_year" }],
};
const RECAP = {
  id: "yr_clan_0GQ2YRV_2026",
  kind: "year_recap",
  year: 2026,
  subject_kind: "clan",
  subject_tag: CLAN,
  subjects: [{ kind: "clan", tag: CLAN, name: "Invented *Crowns* @everyone" }],
  recap: FACTS,
  players: [{ tag: "#0VJ8LU", name: "Invented Regular" }],
};

let scratch;
before(async () => {
  scratch = await scratchDb("clan_year_post");
  const { db } = scratch;
  for (const tag of [CLAN, QUIET])
    await db.query(
      "insert into clan(clan_tag,name,first_seen_at) values ($1,'Invented',now())",
      [tag],
    );
  await db.query(
    `insert into clan_activity_discord
            (clan_tag, channel_id, webhook_sealed, webhook_fp, webhook_display,
             enabled, categories, set_by)
     values ($1, $2, $3, 'abcdef0123456789', 'discord.com/api/webhooks/…',
             true, '{}', '#0LEADER')`,
    [CLAN, CHANNEL, SEALED],
  );
});
after(async () => scratch?.drop());

test("the chat line: under 200, nothing the filter blanks, no link, the close kept", () => {
  const line = clanYearChatLine({
    name: "Invented Crowns",
    clanTag: CLAN,
    year: 2026,
    facts: FACTS,
  });
  assert.equal(
    line,
    "Invented Crowns 2026: first place in 40 of 42 war weeks, 50 members, 3,200 cards donated a week. Your own year is waiting in Elixir.",
  );
  assert.deepEqual(chatWarnings(line), []);
  // A name the filter would blank is rewritten; no link ever goes in.
  const hostile = clanYearChatLine({
    name: "Ab-Cd & Ef +1",
    clanTag: CLAN,
    year: 2026,
    facts: { war: { weeks: 4, first_places: 4 } },
  });
  assert.equal(
    hostile,
    "Ab Cd and Ef 1 2026: first place in all 4 war weeks. Your own year is waiting in Elixir.",
  );
  assert.deepEqual(chatWarnings(hostile), []);
  // The longest name the game allows and every fact: facts give way, the
  // close stays, and it fits.
  const long = clanYearChatLine({
    name: "W".repeat(200),
    clanTag: CLAN,
    year: 2026,
    facts: FACTS,
  });
  assert.ok(long.length <= CHAT_MAX, `${long.length}`);
  assert.match(long, /Your own year is waiting in Elixir\.$/);
  assert.doesNotMatch(long + line + hostile, /https?:|www\./);
  // No facts at all still reads.
  assert.equal(
    clanYearChatLine({ name: "", clanTag: CLAN, year: 2026, facts: {} }),
    `${CLAN} 2026. Your own year is waiting in Elixir.`,
  );
});

test("the Discord words: the name made literal, headline facts, one unpreviewed link", () => {
  const content = clanYearDiscordContent({
    name: "Invented *Crowns* @everyone",
    clanTag: CLAN,
    year: 2026,
    facts: FACTS,
    url: URL,
  });
  assert.match(
    content,
    /^\*\*Invented \\\*Crowns\\\* \\@everyone’s 2026\*\* in Elixir/,
  );
  assert.match(content, /40 of 42 war weeks in first place · 50 members now/);
  assert.ok(content.endsWith(`[Open in Elixir](<${URL}>)`));
  assert.equal(content.match(/https?:\/\//g).length, 1);
  assert.doesNotMatch(content, /Invented Regular|#0VJ8LU/);
});

test("no channel, no button and no post; a channel, one post, a repeat refused", async () => {
  const { db } = scratch;
  const sent = [];
  const outbox = async (lane, message, opts) =>
    sent.push({ lane, message, opts });
  let minted = 0;
  const shareUrl = async () => {
    minted += 1;
    return URL;
  };

  const quiet = await clanYearDiscordState(db, QUIET, 2026, { now: T });
  assert.deepEqual(quiet, {
    connected: false,
    available: false,
    posted_at: null,
    again_at: null,
  });
  const none = await postClanYearToDiscord(db, {
    clanTag: QUIET,
    year: 2026,
    recap: RECAP,
    shareUrl,
    outbox,
    now: T,
  });
  assert.equal(none.error, "not_connected");
  assert.equal(sent.length, 0);
  assert.equal(minted, 0);

  assert.equal(
    (await clanYearDiscordState(db, CLAN, 2026, { now: T })).available,
    true,
  );
  // Two leaders at once: one post.
  const other = new pg.Client({ connectionString: scratch.url });
  let a;
  let b;
  try {
    await other.connect();
    [a, b] = await Promise.all(
      [scratch.db, other].map((c) =>
        postClanYearToDiscord(c, {
          clanTag: CLAN,
          year: 2026,
          recap: RECAP,
          shareUrl,
          outbox,
          now: T,
        }),
      ),
    );
  } finally {
    await other.end();
  }
  const ok = [a, b].filter((r) => r.status === 200);
  const refused = [a, b].filter((r) => r.error === "too_soon");
  assert.equal(ok.length, 1);
  assert.equal(refused.length, 1);
  assert.equal(refused[0].status, 429);
  assert.equal(
    refused[0].again_at,
    new Date(T + REPOST_AFTER_MS).toISOString(),
  );
  assert.equal(sent.length, 1);
  const [{ lane, message, opts }] = sent;
  assert.equal(lane, "timeline-discord");
  assert.equal(opts.once, true);
  assert.equal(message.kind, "clan_activity");
  assert.equal(message.account_id, CHANNEL);
  assert.deepEqual(message.webhook, SEALED, "still sealed");
  assert.deepEqual(validateTimelineDiscordMessage(message).ok, true);
  assert.ok(message.posts[0].content.includes(URL));

  const state = await clanYearDiscordState(db, CLAN, 2026, {
    now: T + 60_000,
  });
  assert.equal(state.available, false);
  assert.equal(state.posted_at, new Date(T).toISOString());

  // After the hour, a leader may post again: a new message.
  const later = await postClanYearToDiscord(db, {
    clanTag: CLAN,
    year: 2026,
    recap: RECAP,
    shareUrl,
    outbox,
    now: T + REPOST_AFTER_MS,
  });
  assert.equal(later.status, 200);
  assert.equal(sent.length, 2);
  assert.notEqual(sent[1].message.posts[0].key, sent[0].message.posts[0].key);
  // No recap, nothing.
  const gone = await postClanYearToDiscord(db, {
    clanTag: CLAN,
    year: 2026,
    recap: null,
    shareUrl,
    outbox,
    now: T + 3 * REPOST_AFTER_MS,
  });
  assert.equal(gone.status, 404);
  assert.equal(sent.length, 2);
});
