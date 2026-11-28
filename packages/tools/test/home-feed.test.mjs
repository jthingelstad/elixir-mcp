/**
 * Home's week (home-feed.mjs readHomeFeed): a sitting keeps its sparkline
 * and its evidence, posts about battles are read live over the week, the
 * server-only fields (a sitting's sparkline, its deck, an item's evidence
 * source) survive the store and are never served, and one build of an
 * account's cached row runs at a time (buildOnce, Home's clan card). On a
 * scratch database (golden rule 9).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { scratchDb } from "../../ingest/test/helpers.mjs";
import {
  readTimelineEvidence,
  restoredItem,
  sessionDeck,
  sessionSpark,
  storedItem,
} from "../src/activity/entries.mjs";
import { buildOnce, readHomeFeed } from "../src/activity/home-feed.mjs";

const T = Date.parse("2026-09-20T12:00:00Z");
const H = 3_600_000;
const at = (ms) => new Date(ms).toISOString();
const PLAYER = "#0L98VL0Y";

let ctx;
let db;
let owner;
let postId;

const read = (now) =>
  readHomeFeed(db, owner, {
    timezone: "UTC",
    now,
    wakeStory: null,
    wakeClan: null,
    log: () => {},
  });

before(async () => {
  ctx = await scratchDb("home_timeline");
  db = ctx.db;
  await db.query(`insert into player (player_tag, name) values ($1, 'me')`, [
    PLAYER,
  ]);
  for (const [i, outcome] of ["win", "loss"].entries()) {
    const id = `home-feed-${i}`;
    const t = T - 2 * H + i * 120_000;
    await db.query(
      `insert into battle (battle_id, battle_time, type, type_class, created_at)
       values ($1, $2, 'PvP', 'pvp', $3)`,
      [id, at(t), at(t + 60_000)],
    );
    await db.query(
      `insert into battle_participant (battle_id, player_tag, battle_time, side,
         type, type_class, crowns, trophy_change, outcome)
       values ($1, $2, $3, 0, 'PvP', 'pvp', $4, $5, $6)`,
      [id, PLAYER, at(t), i ? 0 : 3, i ? -30 : 30, outcome],
    );
  }
  owner = (
    await db.query(
      `insert into account (email_hash, status, timezone)
       values ('home-feed-owner', 'approved', 'UTC') returning account_id`,
    )
  ).rows[0].account_id;
  await db.query(
    `insert into claim (account_id, player_tag, status, is_primary, relationship, notify)
     values ($1, $2, 'verified', true, 'primary', true)`,
    [owner, PLAYER],
  );
  postId = (
    await db.query(
      `insert into account_post (item_id, player_tag, battle_id, account_id,
                                 body, created_at)
       values ('tl_00000000000000f00d01', $1, 'home-feed-0', $2, 'first words', $3)
       returning post_id::text`,
      [PLAYER, owner, at(T - H)],
    )
  ).rows[0].post_id;
});

after(async () => ctx?.drop());
test("the server-only fields survive the store and are never served", () => {
  const spark = Symbol.for("not the builder's");
  const it = { id: "x", kind: "battle_session", [spark]: 1 };
  assert.deepEqual(restoredItem(JSON.parse(JSON.stringify(storedItem(it)))), {
    id: "x",
    kind: "battle_session",
  });
});

test("a sitting's deck row survives the store under its symbol, never served", () => {
  const deck = {
    label: "Invented cycle",
    cards: [{ id: 26000000, name: "Knight", form: "base", elixir_cost: 3 }],
  };
  const restored = restoredItem(
    JSON.parse(
      JSON.stringify({ id: "y", kind: "battle_session", _deck: deck }),
    ),
  );
  assert.deepEqual(sessionDeck(restored), deck);
  assert.deepEqual(JSON.parse(JSON.stringify(restored)), {
    id: "y",
    kind: "battle_session",
  });
  // Stored again, it is the same row: a week stored before the deck was
  // kept has no _deck and restores with none.
  assert.deepEqual(storedItem(restored)._deck, deck);
  assert.equal(sessionDeck(restoredItem({ id: "z" })), null);
});

test("a read serves the sitting with its sparkline and evidence, never its server-only fields", async () => {
  const week = await read(T);
  const session = week.items.find((it) => it.kind === "battle_session");
  assert.ok(session, "the sitting is in the week");
  assert.ok(sessionSpark(session)?.length === 2, "with its sparkline");
  assert.ok(week.items.some((it) => it.kind === "battle_highlight"));
  assert.ok(!("_spark" in JSON.parse(JSON.stringify(session))));
  assert.ok(!("_evidence_source" in JSON.parse(JSON.stringify(session))));
  const evidence = await readTimelineEvidence(db, session, {});
  assert.equal(evidence.error, undefined, JSON.stringify(evidence));
});

test("posts about battles are read live over the week", async () => {
  await db.query(
    `update account_post set body = 'better words', revision = 2,
            updated_at = $2 where post_id = $1::bigint`,
    [postId, at(T + 120_000)],
  );
  const week = await read(T + 180_000);
  const highlights = week.items.filter((it) => it.kind === "battle_highlight");
  assert.equal(highlights.length, 1, "one copy of the post");
  assert.equal(highlights[0].facts.words, "better words");
  assert.equal(highlights[0].revision, 2);
});

test("two builds of one account's row never run at once", async () => {
  const other = new pg.Client({ connectionString: ctx.url });
  await other.connect();
  try {
    let builds = 0;
    let release;
    let building;
    const gate = new Promise((r) => (release = r));
    const started = new Promise((r) => (building = r));
    const first = buildOnce(db, "home_clan_card", owner, {
      build: async () => {
        builds += 1;
        building();
        await gate;
        return "built";
      },
      reuse: async () => null,
    });
    // The first holds the lock once its build has begun: no timer, which
    // under a loaded run let the second ask first (2026-11-13).
    await started;
    // Release only once the second has been refused the lock: its try is
    // in flight when buildOnce returns, and a release before Postgres
    // answers it would hand it a free lock.
    let refused;
    const askedOnce = new Promise((r) => (refused = r));
    let asks = 0;
    const watched = {
      query: async (...args) => {
        const result = await other.query(...args);
        if (++asks === 1) refused(result.rows[0]?.ok);
        return result;
      },
    };
    const second = buildOnce(watched, "home_clan_card", owner, {
      build: async () => {
        builds += 1;
        return "built twice";
      },
      reuse: async () => {
        const probe = await db.query(
          "select pg_try_advisory_xact_lock(hashtext($1),hashtext($2)) as ok",
          ["home_clan_card", owner],
        );
        assert.equal(
          probe.rows[0].ok,
          false,
          "the waiter owns the lock while rechecking",
        );
        return "reused";
      },
    });
    assert.equal(await askedOnce, false, "the first holds the lock");
    assert.equal(builds, 1, "the second waits for the first");
    release();
    assert.equal(await first, "built");
    assert.equal(await second, "reused");
    assert.equal(builds, 1);
    // Another row of the same account is not held by it.
    assert.equal(
      await buildOnce(other, "another_row", owner, {
        build: async () => "own",
        reuse: async () => null,
      }),
      "own",
    );
    // With nothing running, it builds at once.
    assert.equal(
      await buildOnce(other, "home_clan_card", owner, {
        build: async () => "built",
        reuse: async () => null,
      }),
      "built",
    );
  } finally {
    await other.end();
  }
});

test("a slow cache builder keeps its lock past the waiter's deadline", async () => {
  const other = new pg.Client({ connectionString: ctx.url });
  await other.connect();
  const key = ["home_clan_card", owner];
  const lock = "select pg_try_advisory_lock(hashtext($1),hashtext($2)) as ok";
  try {
    assert.equal((await other.query(lock, key)).rows[0].ok, true);
    const options = {
      waitMs: 0,
      reuse: async () => null,
      build: () => assert.fail("a waiter built without the lock"),
    };
    await assert.rejects(buildOnce(db, ...key, options), {
      code: "cache_build_busy",
    });
    assert.equal(
      await buildOnce(db, ...key, {
        ...options,
        reuse: async () => "valid row",
      }),
      "valid row",
    );
    await other.query(
      "select pg_advisory_unlock(hashtext($1),hashtext($2))",
      key,
    );
    // The previous builder stored nothing. The replacement owns the lock
    // throughout its callback and releases it even if that callback fails.
    await assert.rejects(
      buildOnce(db, ...key, {
        ...options,
        build: async () => {
          assert.equal((await other.query(lock, key)).rows[0].ok, false);
          throw new Error("build failed");
        },
      }),
      /build failed/,
    );
    assert.equal((await other.query(lock, key)).rows[0].ok, true);
  } finally {
    await other.end();
  }
});
