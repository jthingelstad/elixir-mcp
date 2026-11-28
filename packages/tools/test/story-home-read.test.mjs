/**
 * Home read directly from the stored stories (2026-11-28;
 * docs/notes/2026-11-28-timeline-story-home-read.md,
 * docs/notes/2026-11-28-timeline-stored-weeks-removed.md): the read
 * telling what a build from the record at that instant tells, the build
 * from the record on a failure and on the statement budget, the probes'
 * budget serving rows as written and waking them, and news:
 * a player built, a clan served as written and woken. On a scratch
 * database (golden rule 9). Invented tags throughout
 * (docs/invented-tags.json).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { scratchDb } from "../../ingest/test/helpers.mjs";
import {
  storySpan,
  writeSubjectStories,
} from "../src/activity/story-store.mjs";
import { readHomeFeed, readHomeStories } from "../src/activity/home-feed.mjs";
import { finishedHash } from "./story-compare.mjs";

const K1 = "#0UCRV20"; // followed at comprehensive scope, written
const K2 = "#0UCRV22"; // followed at activity scope, written
const K3 = "#0UCRV28"; // followed, never written
const RUN = "#0UCRV29"; // K1: five wins in a row yesterday
const P = "#0UCRV2P"; // a followed player, recorded and written
const MIN = 60_000;
const H = 60 * MIN;
const DAY = 24 * H;
const NOW = Date.now();
const TZ = "America/Chicago";
const iso = (ms) => new Date(ms).toISOString();

let ctx;
let db;
let reader;
let seq = 0;

async function battle(player, clan, playedMs, learnedMs) {
  seq += 1;
  const id = `story-home-read-${seq}`;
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

/** A log spy: the parsed lines, by `at`. */
function spy() {
  const lines = [];
  const log = (s) => lines.push(JSON.parse(s));
  log.lines = lines;
  log.of = (at) => lines.filter((l) => l.at === at);
  return log;
}

/** console.error captured over `fn`. */
async function errors(fn) {
  const kept = console.error;
  const seen = [];
  console.error = (s) => seen.push(String(s));
  try {
    return { out: await fn(), seen };
  } finally {
    console.error = kept;
  }
}

/** A connection on which the read's bounded transaction fails, `code`:
 *  the read itself fails, and the build from the record (no seams, no
 *  transaction) answers. */
const noStories = (code = "08006") => ({
  query: (text, ...args) =>
    text === "begin"
      ? Promise.reject(Object.assign(new Error("boom"), { code }))
      : db.query(text, ...args),
});

before(async () => {
  ctx = await scratchDb("story_home_read");
  db = ctx.db;
  await db.query(
    `insert into clan (clan_tag, name)
     values ($1, 'Grove'), ($2, 'Thicket'), ($3, 'Glade')`,
    [K1, K2, K3],
  );
  await db.query(
    `insert into player (player_tag, name) values ($1, 'run'), ($2, 'Ash')`,
    [RUN, P],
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
  reader = await account("story-home-read-reader");
  const owner = await account("story-home-read-owner");
  await db.query(
    `insert into recording (subject_type, subject_tag, requested_by, origin)
     values ('player', $1, $2, 'claim')`,
    [P, owner],
  );
  await db.query(
    `insert into claim (account_id, player_tag, relationship, notify)
     values ($1, $2, 'friend', true)`,
    [reader, P],
  );
  await db.query(
    `insert into account_clan (account_id, clan_tag, scope, notify)
     values ($1, $2, 'comprehensive', true), ($1, $3, 'activity', true),
            ($1, $4, 'comprehensive', true)`,
    [reader, K1, K2, K3],
  );
  const run = NOW - DAY - 3 * H;
  for (let i = 0; i < 5; i += 1)
    await battle(RUN, K1, run + i * 4 * MIN, NOW - DAY);
  await battle(P, null, NOW - DAY, NOW - DAY + MIN);
  await battle(P, null, NOW - DAY + 5 * MIN, NOW - DAY + 6 * MIN);
  const now = Date.now();
  for (const tag of [K1, K2])
    await writeSubjectStories(db, "clan", tag, storySpan(now, "clan"));
  await writeSubjectStories(db, "player", P, storySpan(now));
});

after(async () => {
  await ctx?.drop();
});

test("a read from the stories tells the week a build from the record tells", async () => {
  const now = Date.now();
  const log = spy();
  const direct = await readHomeFeed(db, reader, {
    timezone: TZ,
    now,
    log,
  });
  assert.equal(direct.built, undefined);
  assert.equal(direct.toMs, now);
  // The same instant built from the record (every story read refused).
  const { out: week } = await errors(() =>
    readHomeFeed(noStories(), reader, { timezone: TZ, now, log: () => {} }),
  );
  assert.equal(week.built, true);
  assert.ok(direct.items.length > 0);
  assert.deepEqual(told(direct.items), told(week.items));
  assert.deepEqual(direct.more, week.more);
  const [line] = log.of("home_story_read");
  assert.equal(log.of("home_story_read").length, 1);
  assert.equal(line.door, "feed");
  assert.equal(line.players_stored, 1);
  assert.deepEqual(line.players_as_written, {});
  assert.deepEqual(line.players_built, {});
  assert.equal(line.clans_stored, 2);
  assert.deepEqual(line.clans_as_written, {});
  // The clan never written is built, as the lane builds it.
  assert.deepEqual(line.clans_built, { unwritten: 1 });
  assert.equal(line.wakes, 0);
  assert.equal(line.items, direct.items.length);
  for (const k of ["read_ms", "build_ms", "total_ms"])
    assert.equal(typeof line[k], "number", k);
  // Counts and ms only: never a tag, a name or the account.
  const text = JSON.stringify(line);
  assert.doesNotMatch(text, /#|Ash|Grove|Thicket|Glade|run"/);
  assert.ok(!Object.values(line).includes(reader));
});

test("a read that fails builds the week from the record and logs its class", async () => {
  const now = Date.now();
  const log = spy();
  const direct = await readHomeFeed(db, reader, {
    timezone: TZ,
    now,
    log: () => {},
  });
  const { out, seen } = await errors(() =>
    readHomeFeed(noStories(), reader, {
      timezone: TZ,
      now,
      door: "feed_more",
      log,
    }),
  );
  assert.equal(out.built, true);
  assert.deepEqual(told(out.items), told(direct.items));
  assert.deepEqual(out.more, direct.more);
  const failed = seen.map((s) => JSON.parse(s));
  assert.deepEqual(failed, [
    { at: "home_story_read_failed", door: "feed_more", error: "08006" },
  ]);
  assert.equal(log.of("home_story_read").length, 0);
});

test("every statement of a read is bounded; past it, the week is built", async () => {
  // A wrapper that sleeps past the budget once, in the live layer's
  // transaction (the read's second): the statement is cancelled (57014).
  const slow = () => {
    let begins = 0;
    let armed = false;
    let sleepNext = false;
    return {
      async query(text, ...args) {
        if (text === "begin" && ++begins === 2) armed = true;
        if (sleepNext) {
          sleepNext = false;
          await db.query("select pg_sleep(0.5)");
        }
        const out = await db.query(text, ...args);
        if (armed && /set_config\('statement_timeout'/.test(text)) {
          armed = false;
          sleepNext = true;
        }
        return out;
      },
    };
  };
  await assert.rejects(
    readHomeStories(slow(), reader, {
      timezone: TZ,
      now: Date.now(),
      statementMs: 100,
      log: () => {},
    }),
    (err) => err.code === "57014",
  );
  // The connection is left out of any transaction, at its own timeout.
  const {
    rows: [t],
  } = await db.query(
    `select transaction_timestamp() <> statement_timestamp() as open,
            current_setting('statement_timeout') as was`,
  );
  assert.equal(t.open, false);
  assert.equal(t.was, "0");
  const { out, seen } = await errors(() =>
    readHomeFeed(slow(), reader, {
      timezone: TZ,
      now: Date.now(),
      statementMs: 100,
      log: () => {},
    }),
  );
  assert.equal(out.built, true);
  assert.deepEqual(
    seen.map((s) => JSON.parse(s)),
    [{ at: "home_story_read_failed", door: "feed", error: "57014" }],
  );
});

test("past the probes' budget, rows are served as written and woken", async () => {
  const now = Date.now();
  const log = spy();
  const players = [];
  const clans = [];
  const base = await readHomeStories(db, reader, {
    timezone: TZ,
    now,
    log: () => {},
  });
  const got = await readHomeStories(db, reader, {
    timezone: TZ,
    now,
    probesMs: 0,
    wakeStory: async (tag) => players.push(tag),
    wakeClan: async (tag) => clans.push(tag),
    log,
  });
  assert.deepEqual(told(got.items), told(base.items));
  const [line] = log.of("home_story_read");
  assert.equal(line.players_stored, 0);
  assert.deepEqual(line.players_as_written, { budget: 1 });
  assert.equal(line.clans_stored, 0);
  assert.deepEqual(line.clans_as_written, { budget: 2 });
  assert.deepEqual(line.clans_built, { unwritten: 1 });
  assert.deepEqual(line.wakes, { sent: 3, failed: 0, cut: 0 });
  assert.deepEqual(players, [P]);
  assert.deepEqual(clans.sort(), [K1, K2].sort());
  // A wake that fails is a count, never the read's failure.
  const failed = spy();
  const again = await readHomeStories(db, reader, {
    timezone: TZ,
    now,
    probesMs: 0,
    wakeStory: async () => {
      throw new Error("outbox");
    },
    wakeClan: async () => {},
    log: failed,
  });
  assert.deepEqual(told(again.items), told(base.items));
  assert.deepEqual(failed.of("home_story_read")[0].wakes, {
    sent: 2,
    failed: 1,
    cut: 0,
  });
});

test("news: a player is built, a clan is served as written and woken", async () => {
  const mine = (items, tag) =>
    items.filter((it) => it.subject_tag === tag).length;
  const before = await readHomeStories(db, reader, {
    timezone: TZ,
    now: Date.now(),
    log: () => {},
  });
  // Learned after both writes: a new sitting of P's, and a battle of a
  // K1 member.
  const now = Date.now();
  await battle(P, null, now - 2 * MIN, now);
  await battle(RUN, K1, now - 3 * MIN, now);
  const log = spy();
  const clans = [];
  const players = [];
  const got = await readHomeStories(db, reader, {
    timezone: TZ,
    now: now + 1,
    wakeStory: async (tag) => players.push(tag),
    wakeClan: async (tag) => clans.push(tag),
    log,
  });
  const [line] = log.of("home_story_read");
  assert.deepEqual(line.players_built, { news: 1 });
  assert.equal(line.players_stored, 0);
  assert.deepEqual(line.clans_as_written, { news: 1 });
  assert.equal(line.clans_stored, 1);
  assert.deepEqual(line.clans_built, { unwritten: 1 });
  assert.deepEqual(line.wakes, { sent: 1, failed: 0, cut: 0 });
  assert.deepEqual(clans, [K1]);
  assert.deepEqual(players, [], "a built player needs no wake");
  // The friend's battle learned a minute ago is on Home at once.
  assert.equal(mine(got.items, P), mine(before.items, P) + 1);
  // The clan's rows as written: what it told before the battle.
  assert.deepEqual(
    told(got.items.filter((it) => it.subject_tag === K1)),
    told(before.items.filter((it) => it.subject_tag === K1)),
  );
});
