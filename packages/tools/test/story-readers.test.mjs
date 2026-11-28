/**
 * The readers that moved off the stored weeks (stage 8, 2026-11-28;
 * docs/notes/2026-11-28-timeline-story-readers.md): the bell's week, the
 * activity mail's (and the pushes') read of it, the New pill's probe and
 * count, the RSS feed's validator and week, and the shared seam builder a
 * cheer's check and Clan's Feed use. For each: on tells what the old path
 * tells on the same record, off is the old path, a failure falls back and
 * logs one `*_story_read_failed` line, and the budgets hold. On a scratch
 * database (golden rule 9). Invented tags throughout
 * (docs/invented-tags.json).
 */
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { scratchDb } from "../../ingest/test/helpers.mjs";
import {
  finishedHash,
  storySpan,
  writeSubjectStories,
} from "../src/activity/story-store.mjs";
import {
  FEED_PROBE_BUCKET_MS,
  HOME_WEEK_MS,
  countHomeStoriesNew,
  feedNewsAt,
  feedProbeTag,
  liveItem,
  readBellWeek,
  readFeedStories,
  readHomeStories,
} from "../src/activity/home-feed.mjs";
import { readAwayActivity } from "../src/activity/bell.mjs";
import {
  buildFromStories,
  setStoryReads,
  storyReadsOn,
} from "../src/activity/story-reads.mjs";
import { buildTimeline, subjectsFor } from "../src/activity/entries.mjs";

const K1 = "#0UCRV80"; // a followed clan, written
const K2 = "#0UCRV82"; // a followed clan, never written
const RUN = "#0UCRV88"; // K1's member: a run of wins yesterday
const P = "#0UCRV89"; // the owner's own verified player, followed, written
const Q = "#0UCRV8P"; // a followed player, recorded, never written
const CHEERER = "#0UCRV8Y"; // the cheering account's own player
const MIN = 60_000;
const H = 60 * MIN;
const DAY = 24 * H;
const NOW = Date.now();
const TZ = "America/Chicago";
const iso = (ms) => new Date(ms).toISOString();
const on = { storyHome: "on", storyBuild: "on", storyClans: "on" };

let ctx;
let db;
let owner;
let cheerer;
let seq = 0;

async function battle(player, clan, playedMs, learnedMs) {
  seq += 1;
  const id = `story-readers-${seq}`;
  await db.query(
    `insert into battle (battle_id, battle_time, type, type_class, created_at)
     values ($1, $2, 'PvP', 'pvp', $3)`,
    [id, iso(playedMs), iso(learnedMs)],
  );
  await db.query(
    `insert into battle_participant (battle_id, player_tag, battle_time, side,
       type, type_class, crowns, trophy_change, outcome, clan_tag)
     values ($1, $2, $3, 0, 'PvP', 'pvp', 3, 30, 'win', $4)`,
    [id, player, iso(playedMs), clan],
  );
}

const told = (items) =>
  items.map((it) => [it.id, it.revision, finishedHash(it)]);

function spy() {
  const lines = [];
  const log = (s) => lines.push(JSON.parse(s));
  log.of = (at) => lines.filter((l) => l.at === at);
  return log;
}

/** console.error and console.info captured over `fn`. */
async function captured(fn) {
  const kept = { error: console.error, info: console.info };
  const seen = { error: [], info: [] };
  console.error = (s) => seen.error.push(JSON.parse(String(s)));
  console.info = (s) => {
    try {
      seen.info.push(JSON.parse(String(s)));
    } catch {
      // Not a line of ours.
    }
  };
  try {
    return { out: await fn(), seen };
  } finally {
    console.error = kept.error;
    console.info = kept.info;
  }
}

/** The db with its statements counted, and the stories' read made to
 *  fail when `failStories` is set: its statement budget is the one thing
 *  only the stories' path asks for (a seam's own read failure is caught
 *  inside buildTimeline, which builds the players then). */
function counted(failStories = false) {
  const wrap = {
    n: 0,
    sql: [],
    query(text, params) {
      wrap.n += 1;
      wrap.sql.push(String(text));
      if (failStories && /set_config\('statement_timeout'/.test(String(text))) {
        const err = new Error("boom");
        err.code = "57014";
        return Promise.reject(err);
      }
      return db.query(text, params);
    },
  };
  return wrap;
}

before(async () => {
  ctx = await scratchDb("story_readers");
  db = ctx.db;
  await db.query(
    `insert into clan (clan_tag, name) values ($1, 'Grove'), ($2, 'Glade')`,
    [K1, K2],
  );
  await db.query(
    `insert into player (player_tag, name)
     values ($1, 'run'), ($2, 'Ash'), ($3, 'Elm'), ($4, 'Oak')`,
    [RUN, P, Q, CHEERER],
  );
  await db.query(
    `insert into clan_membership (clan_tag, player_tag, role, joined_observed_at)
     values ($1, $2, 'member', $3)`,
    [K1, RUN, iso(NOW - 60 * DAY)],
  );
  const account = async (hash) =>
    (
      await db.query(
        `insert into account (email_hash, status, timezone)
         values ($1, 'approved', $2) returning account_id`,
        [hash, TZ],
      )
    ).rows[0].account_id;
  owner = await account("story-readers-owner");
  cheerer = await account("story-readers-cheerer");
  for (const tag of [P, Q])
    await db.query(
      `insert into recording (subject_type, subject_tag, requested_by, origin)
       values ('player', $1, $2, 'claim')`,
      [tag, owner],
    );
  await db.query(
    `insert into claim (account_id, player_tag, is_primary, relationship,
       status, verified_at, notify)
     values ($1, $2, true, 'primary', 'verified', now(), true)`,
    [owner, P],
  );
  await db.query(
    `insert into claim (account_id, player_tag, relationship, notify)
     values ($1, $2, 'friend', true)`,
    [owner, Q],
  );
  await db.query(
    `insert into claim (account_id, player_tag, is_primary, relationship,
       status, verified_at, notify)
     values ($1, $2, true, 'primary', 'verified', now(), true)`,
    [cheerer, CHEERER],
  );
  await db.query(
    `insert into account_clan (account_id, clan_tag, scope, notify)
     values ($1, $2, 'comprehensive', true), ($1, $3, 'comprehensive', true)`,
    [owner, K1, K2],
  );
  const run = NOW - DAY - 3 * H;
  for (let i = 0; i < 5; i += 1)
    await battle(RUN, K1, run + i * 4 * MIN, NOW - DAY);
  await battle(P, null, NOW - DAY, NOW - DAY + MIN);
  await battle(P, null, NOW - DAY + 5 * MIN, NOW - DAY + 6 * MIN);
  await battle(Q, null, NOW - 2 * DAY, NOW - 2 * DAY + MIN);
  const now = Date.now();
  await writeSubjectStories(db, "clan", K1, storySpan(now, "clan"));
  await writeSubjectStories(db, "player", P, storySpan(now));
});

afterEach(() => setStoryReads());

after(async () => {
  await ctx?.drop();
});

const own = () => [{ tag: P, name: "Ash" }];

test("the Lambda's switch: off unless all three say on", () => {
  setStoryReads();
  assert.equal(storyReadsOn(), false);
  setStoryReads({ ...on, storyClans: "shadow" });
  assert.equal(storyReadsOn(), false);
  setStoryReads(on);
  assert.equal(storyReadsOn(), true);
});

test("the bell from stories tells the bell's own build", async () => {
  const now = Date.now();
  const log = spy();
  const direct = await readBellWeek(db, owner, {
    own: own(),
    now,
    story: { on: true, log, wakeStory: null, wakeClan: null },
  });
  assert.equal(direct.direct, true);
  const { rows } = await db.query(
    `select 1 from bell_week where account_id = $1`,
    [owner],
  );
  assert.equal(rows.length, 0, "a read from stories stores no bell week");
  // Off at the same instant: no row, so it builds and stores.
  const week = await readBellWeek(db, owner, { own: own(), now });
  assert.equal(week.direct, undefined);
  assert.ok(direct.items.length > 0);
  assert.deepEqual(told(direct.items), told(week.items));
  const lines = log.of("bell_story_read");
  assert.equal(lines.length, 1);
  assert.equal(lines[0].door, "bell");
  assert.equal(lines[0].players_stored, 1);
  assert.deepEqual(lines[0].players_built, {});
  assert.equal(JSON.stringify(lines).includes(P), false, "no tag logged");
});

test("the bell off is the stored week, exactly, whatever the Lambda says", async () => {
  setStoryReads(on);
  const now = Date.now();
  const a = await readBellWeek(db, owner, {
    own: own(),
    now,
    story: { on: false },
  });
  const b = await readBellWeek(db, owner, {
    own: own(),
    now,
    story: { on: false },
  });
  assert.equal(a.direct, undefined);
  assert.equal(b.stored, true, "the second read serves the stored row");
  assert.deepEqual(told(a.items), told(b.items));
});

test("a failed bell read logs one line and serves the stored week", async () => {
  const now = Date.now();
  const { out, seen } = await captured(() =>
    readBellWeek(counted(true), owner, {
      own: own(),
      now,
      story: { on: true, door: "bell", wakeStory: null },
    }),
  );
  assert.equal(out.direct, undefined);
  assert.ok(out.items.length > 0);
  const failed = seen.error.filter((l) => l.at === "bell_story_read_failed");
  assert.deepEqual(failed, [
    { at: "bell_story_read_failed", door: "bell", error: "57014" },
  ]);
});

test("the activity mail's read is the same with the stories on and off", async () => {
  const items = await readBellWeek(db, owner, {
    own: own(),
    now: Date.now(),
  });
  const id = items.items[0].id;
  await db.query(
    `insert into timeline_cheer (account_id, item_id, cheer)
     values ($1, $2, 'grind')`,
    [cheerer, id],
  );
  const since = new Date(Date.now() - H);
  setStoryReads();
  const off = await readAwayActivity(db, owner, { since, maxAgeMs: 0 });
  setStoryReads({ ...on, wakeStory: null, wakeClan: null });
  const { out: direct, seen } = await captured(() =>
    readAwayActivity(db, owner, { since, maxAgeMs: 0 }),
  );
  assert.ok(off.cheers.length > 0);
  assert.deepEqual(direct, off);
  const [line] = seen.info.filter((l) => l.at === "bell_story_read");
  assert.equal(line.door, "away");
});

test("the New pill: nothing moved is one marker statement and 0", async () => {
  const log = spy();
  const wrap = counted();
  const out = await countHomeStoriesNew(wrap, owner, Date.now(), {
    timezone: TZ,
    log,
  });
  assert.equal(out.fresh, 0);
  assert.equal(out.builtAt, null);
  // The subjects' two reads, then the one marker statement.
  assert.equal(
    wrap.sql.filter((q) => /timeline_story_subject/.test(q)).length,
    1,
  );
  assert.equal(wrap.sql.filter((q) => /timeline_story\b/.test(q)).length, 0);
  const [line] = log.of("feed_new_story_read");
  assert.equal(line.moved, 0);
  assert.equal(line.fresh, 0);
});

test("the New pill counts what the feed shows newer than the mark", async () => {
  const now = Date.now();
  const since = now - 2 * DAY - H;
  const feed = await readHomeStories(db, owner, {
    timezone: TZ,
    now,
    log: () => {},
  });
  const expected = new Set(
    feed.items
      .filter(
        (it) =>
          !liveItem(it) &&
          it.section !== "people" &&
          feedNewsAt(it) > since &&
          // Only subjects whose stories were written: P and K1.
          [P, K1].includes(it.subject_tag ?? it.clan_tag ?? null),
      )
      .map((it) => it.id),
  );
  const log = spy();
  const out = await countHomeStoriesNew(db, owner, since, {
    timezone: TZ,
    now,
    log,
  });
  assert.ok(out.builtAt instanceof Date);
  const [line] = log.of("feed_new_story_read");
  assert.equal(line.moved, 2);
  assert.ok(out.fresh > 0);
  assert.ok(
    out.fresh <= feed.items.filter((it) => !liveItem(it)).length,
    "never more than the feed holds",
  );
  if (expected.size) assert.equal(out.fresh, expected.size);
});

test("the New pill misses a battle until its write, then counts it", async () => {
  const mark = Date.now();
  const before = await countHomeStoriesNew(db, owner, mark, {
    timezone: TZ,
    log: () => {},
  });
  assert.equal(before.fresh, 0);
  await battle(P, null, mark + 1, mark + 2);
  const unwritten = await countHomeStoriesNew(db, owner, mark, {
    timezone: TZ,
    now: mark + 3,
    log: () => {},
  });
  assert.equal(unwritten.fresh, 0, "not counted before its write");
  await new Promise((r) => setTimeout(r, 5));
  await writeSubjectStories(db, "player", P, storySpan(Date.now()));
  const written = await countHomeStoriesNew(db, owner, mark, {
    timezone: TZ,
    log: () => {},
  });
  assert.equal(written.fresh, 1, "counted once written");
});

test("RSS from stories: the feed's own build, and the validator", async () => {
  const now = Date.now();
  const subjects = await subjectsFor(db, owner);
  const log = spy();
  const direct = await readFeedStories(db, owner, {
    timezone: TZ,
    now,
    subjects,
    wakeStory: null,
    wakeClan: null,
    log,
  });
  // The build readFeedWeek falls back to: the feed's options, no seams.
  const built = await buildTimeline(db, subjects, {
    fromMs: now - HOME_WEEK_MS,
    toMs: now,
    timezone: TZ,
    accountId: owner,
    accountLines: false,
    lateCounts: false,
  });
  assert.ok(direct.items.length > 0);
  assert.deepEqual(told(direct.items), told(built.timeline));
  assert.equal(
    direct.items.some((it) => it.section === "people"),
    false,
  );
  const [line] = log.of("rss_story_read");
  assert.equal(line.door, "rss");
  assert.equal(line.players_stored, 1);
  // The validator: the same with nothing written, new after a write, new
  // each hour, and never a tag in it.
  const a = await feedProbeTag(db, subjects, { now });
  const b = await feedProbeTag(db, subjects, { now });
  assert.equal(a, b);
  assert.equal(a.includes(P.slice(1)), false);
  assert.notEqual(
    a,
    await feedProbeTag(db, subjects, { now: now + FEED_PROBE_BUCKET_MS }),
  );
  assert.notEqual(a, await feedProbeTag(db, subjects, { now, posts: true }));
  await new Promise((r) => setTimeout(r, 5));
  await writeSubjectStories(db, "player", P, storySpan(Date.now()));
  assert.notEqual(a, await feedProbeTag(db, subjects, { now }));
});

test("buildFromStories: on tells what off builds; a failure is off", async () => {
  const now = Date.now();
  const subjects = (await subjectsFor(db, owner)).filter(
    (s) => s.kind !== "clan" || s.tag === K1,
  );
  const options = {
    fromMs: now - 7 * DAY,
    toMs: now,
    accountId: owner,
    interactive: true,
    accountLines: false,
    lateCounts: false,
  };
  const log = spy();
  const direct = await buildFromStories({
    db,
    build: buildTimeline,
    subjects,
    options,
    name: "cheer",
    players: ["budget"],
    clans: ["budget", "news"],
    probesMs: 500,
    on: true,
    log,
  });
  const off = await buildFromStories({
    db,
    build: buildTimeline,
    subjects,
    options,
    name: "cheer",
    on: false,
    log,
  });
  assert.deepEqual(told(direct.timeline), told(off.timeline));
  const lines = log.of("cheer_story_read");
  assert.equal(lines.length, 1, "off logs no story line");
  assert.equal(lines[0].clans_stored, 1);
  const { out, seen } = await captured(() =>
    buildFromStories({
      db: counted(true),
      build: buildTimeline,
      subjects,
      options,
      name: "clan_feed",
      on: true,
      log,
    }),
  );
  assert.deepEqual(told(out.timeline), told(off.timeline));
  assert.deepEqual(
    seen.error.filter((l) => l.at === "clan_feed_story_read_failed"),
    [{ at: "clan_feed_story_read_failed", door: "clan_feed", error: "57014" }],
  );
});

test("the probes' budget: a bell read past it serves rows as written", async () => {
  // Make P's rows behind: a battle learned after the write.
  await battle(P, null, Date.now() - MIN, Date.now());
  const log = spy();
  const woke = [];
  const out = await readBellWeek(db, owner, {
    own: own(),
    now: Date.now() + 1,
    story: {
      on: true,
      probesMs: 0,
      storyNow: Date.now() + 1,
      wakeStory: async (tag) => woke.push(tag),
      log,
    },
  });
  assert.equal(out.direct, true);
  const [line] = log.of("bell_story_read");
  assert.deepEqual(line.players_as_written, { budget: 1 });
  assert.deepEqual(woke, [P]);
  // The activity mail builds a player with news instead (asWritten []).
  const log2 = spy();
  await readBellWeek(db, owner, {
    own: own(),
    now: Date.now() + 1,
    story: {
      on: true,
      door: "away",
      asWritten: [],
      probesMs: null,
      storyNow: Date.now() + 1,
      wakeStory: null,
      log: log2,
    },
  });
  assert.deepEqual(log2.of("bell_story_read")[0].players_built, { news: 1 });
  // The bell itself, within its budget, serves news as written too: it
  // never builds a player on open, and wakes the write instead.
  const log3 = spy();
  const woke3 = [];
  await readBellWeek(db, owner, {
    own: own(),
    now: Date.now() + 1,
    story: {
      on: true,
      storyNow: Date.now() + 1,
      wakeStory: async (tag) => woke3.push(tag),
      log: log3,
    },
  });
  const bell = log3.of("bell_story_read")[0];
  assert.deepEqual(bell.players_as_written, { news: 1 });
  assert.deepEqual(bell.players_built, {});
  assert.deepEqual(woke3, [P]);
});

test("Discord and the digest keep building from the record (no seams)", async () => {
  // Their windows run from a pointer (the last post) or end in the past,
  // and stored rows are told over 35 days (a clan's over 8): near a
  // window's start the mix can differ from a build (stage 4's `window`
  // and `said_gate` causes), so their output would move. They take no
  // seam, so the switch cannot change what they send.
  const { readFile } = await import("node:fs/promises");
  const root = new URL("../../../", import.meta.url);
  for (const file of [
    "packages/syndication/src/sync.mjs",
    "packages/syndication/src/clan-sync.mjs",
    "packages/syndication/src/story-facts.mjs",
    "services/jobs/src/email/build-digest.mjs",
    "services/jobs/src/email/digest.mjs",
  ]) {
    const text = await readFile(new URL(file, root), "utf8");
    assert.doesNotMatch(text, /storedPlayers|storedClans|story-reads/, file);
  }
});
