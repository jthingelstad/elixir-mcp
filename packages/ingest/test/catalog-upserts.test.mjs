/**
 * The arena, badge art and battle-log player upserts leave alone the rows they would
 * not change, so a submit no longer queues behind another that named the
 * same arena or player (2026-10-21, platform review §2: 83 lock waits
 * over a second in a week). What they write is what they wrote before.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { scratchDb } from "./helpers.mjs";
import {
  upsertArenaNames,
  upsertPlayersSeen,
} from "../src/catalog-upserts.mjs";
import { recordBadgeArt } from "../src/snapshots.mjs";
import { projectRivalBadges } from "../src/war.mjs";

let scratch;
let other;
const AT = "2026-10-20T12:00:00Z";

// The statements as they were, to show the wait they made.
const OLD_ARENA = `insert into arena (arena_id, name, observed_at)
  select t.id, t.name, $3::timestamptz from unnest($1::int[], $2::text[]) as t(id, name)
  on conflict (arena_id) do update
    set name = excluded.name, observed_at = excluded.observed_at
  where arena.name is distinct from excluded.name`;
const OLD_PLAYER = `insert into player (player_tag, name)
  select t.tag, t.name from unnest($1::text[], $2::text[]) as t(tag, name)
  on conflict (player_tag) do update set
    last_seen_at = now(),
    name = coalesce(player.name, excluded.name)
  where (player.name is null and excluded.name is not null)
     or player.last_seen_at < now() - interval '1 day'`;
const OLD_BADGE_ART = `insert into badge_art (name, level, icon_url, first_seen_at, observed_at)
  select b.name, b.level, b.icon_url, $2::timestamptz, $2::timestamptz
    from jsonb_to_recordset($1::jsonb) as b(name text, level int, icon_url text)
  on conflict (name, level) do update set
    icon_url = excluded.icon_url, observed_at = excluded.observed_at
  where badge_art.icon_url is distinct from excluded.icon_url
    and badge_art.observed_at < excluded.observed_at`;
const icon = (id) =>
  `https://api-assets.clashroyale.com/playerbadges/512/${id}.png`;
const badge = (name, level, id) => ({
  name,
  level,
  iconUrls: { large: icon(id) },
});

before(async () => {
  scratch = await scratchDb("catalog_upserts");
  other = new pg.Client({ connectionString: scratch.url });
  await other.connect();
  await scratch.db.query(
    `insert into arena (arena_id, name, observed_at) values
       (54000001, 'Goblin Stadium', $1), (54000002, 'Bone Pit', $1)`,
    [AT],
  );
  await scratch.db.query(
    `insert into player (player_tag, name, last_seen_at) values
       ('#000880', 'Seen today', now()),
       ('#09CCYU', null, now()),
       ('#0GLP0L', 'Seen long ago', now() - interval '3 days')`,
  );
});
after(async () => {
  await other?.end();
  await scratch?.drop();
});

/** Run `work` on the second connection while the first holds an open
 *  transaction that has run `holder`; the second gives up after 300 ms. */
async function whileHeld(holder, work) {
  await scratch.db.query("begin");
  try {
    await holder(scratch.db);
    await other.query("set lock_timeout = '300ms'");
    return await work(other).then(
      () => "done",
      (err) => err.code,
    );
  } finally {
    await scratch.db.query("rollback");
    await other.query("reset lock_timeout");
  }
}

test("a known arena under its own name is not locked", async () => {
  const same = new Map([[54000001, "Goblin Stadium"]]);
  // The old statement locked it for the holder's whole transaction.
  assert.equal(
    await whileHeld(
      (db) => db.query(OLD_ARENA, [[54000001], ["Goblin Stadium"], AT]),
      (db) => db.query(OLD_ARENA, [[54000001], ["Goblin Stadium"], AT]),
    ),
    "55P03",
  );
  assert.equal(
    await whileHeld(
      (db) => upsertArenaNames(db, same, AT),
      (db) => upsertArenaNames(db, same, AT),
    ),
    "done",
  );
});

test("an arena's new name and a new arena are still written", async () => {
  await upsertArenaNames(
    scratch.db,
    new Map([
      [54000002, "Bone Pit (renamed)"],
      [54000003, "Barbarian Bowl"],
      [54000001, "Goblin Stadium"],
    ]),
    "2026-10-21T00:00:00Z",
  );
  const { rows } = await scratch.db.query(
    "select arena_id, name, observed_at from arena order by arena_id",
  );
  assert.deepEqual(
    rows.map((r) => [r.arena_id, r.name, r.observed_at.toISOString()]),
    [
      [54000001, "Goblin Stadium", "2026-10-20T12:00:00.000Z"],
      [54000002, "Bone Pit (renamed)", "2026-10-21T00:00:00.000Z"],
      [54000003, "Barbarian Bowl", "2026-10-21T00:00:00.000Z"],
    ],
  );
  await upsertArenaNames(scratch.db, new Map(), AT); // nothing to name
});

test("a player seen today under a name is not locked", async () => {
  const args = [["#000880"], ["Another name"]];
  assert.equal(
    await whileHeld(
      (db) => db.query(OLD_PLAYER, args),
      (db) => db.query(OLD_PLAYER, args),
    ),
    "55P03",
  );
  assert.equal(
    await whileHeld(
      (db) => upsertPlayersSeen(db, ...args),
      (db) => upsertPlayersSeen(db, ...args),
    ),
    "done",
  );
});

test("a first name, a stale sighting and a new tag are still written, as before", async () => {
  const before = (
    await scratch.db.query(
      "select player_tag, name, last_seen_at from player order by player_tag",
    )
  ).rows;
  await upsertPlayersSeen(
    scratch.db,
    ["#000880", "#09CCYU", "#0GLP0L", "#0Q9998"],
    ["Renamed in a log", "First name", "Renamed too", null],
  );
  const after = (
    await scratch.db.query(
      "select player_tag, name, last_seen_at from player order by player_tag",
    )
  ).rows;
  const by = (rows) => Object.fromEntries(rows.map((r) => [r.player_tag, r]));
  const [b, a] = [by(before), by(after)];
  // Seen today with a name: untouched, the battle log's name ignored.
  assert.deepEqual(a["#000880"], b["#000880"]);
  // No name yet: the log's name fills it.
  assert.equal(a["#09CCYU"].name, "First name");
  // Seen three days ago: last_seen_at moves, the known name stays.
  assert.equal(a["#0GLP0L"].name, "Seen long ago");
  assert.ok(a["#0GLP0L"].last_seen_at > b["#0GLP0L"].last_seen_at);
  // A new tag is a row.
  assert.equal(a["#0Q9998"].name, null);
  await upsertPlayersSeen(scratch.db, [], []);
});

test("badge art another submit named is not locked; two orders of the same badges cannot deadlock", async () => {
  await recordBadgeArt(
    scratch.db,
    [badge("Grandmaster", 1, "gm"), badge("Classic", 2, "cl")],
    AT,
  );
  const old = [
    JSON.stringify([{ name: "Classic", level: 2, icon_url: icon("cl") }]),
    AT,
  ];
  // The old statement locked the row it left alone.
  assert.equal(
    await whileHeld(
      (db) => db.query(OLD_BADGE_ART, old),
      (db) => db.query(OLD_BADGE_ART, old),
    ),
    "55P03",
  );
  assert.equal(
    await whileHeld(
      (db) =>
        recordBadgeArt(
          db,
          [badge("Grandmaster", 1, "gm"), badge("Classic", 2, "cl")],
          "2026-10-21T00:00:00Z",
        ),
      (db) =>
        recordBadgeArt(
          db,
          [badge("Classic", 2, "cl"), badge("Grandmaster", 1, "gm")],
          "2026-10-21T00:00:00Z",
        ),
    ),
    "done",
  );
});

test("new badge art is written in key order, and a replaced icon only by a newer read", async () => {
  await recordBadgeArt(
    scratch.db,
    [badge("Zap", 3, "z3"), badge("Zap", 1, "z1"), badge("Arrows", 1, "a1")],
    AT,
  );
  const written = async () =>
    (
      await scratch.db.query(
        "select name, level, icon_url from badge_art where name in ('Zap', 'Arrows') order by ctid",
      )
    ).rows.map((r) => [r.name, r.level, r.icon_url]);
  assert.deepEqual(await written(), [
    ["Arrows", 1, icon("a1")],
    ["Zap", 1, icon("z1")],
    ["Zap", 3, icon("z3")],
  ]);
  // An older read never replaces the icon; a newer one does.
  await recordBadgeArt(
    scratch.db,
    [badge("Arrows", 1, "older")],
    "2026-10-19T00:00:00Z",
  );
  assert.equal((await written())[0][2], icon("a1"));
  await recordBadgeArt(
    scratch.db,
    [badge("Arrows", 1, "newer")],
    "2026-10-22T00:00:00Z",
  );
  assert.ok((await written()).some((r) => r[2] === icon("newer")));
});

test("players and arenas are written in key order, whatever the payload's", async () => {
  await upsertPlayersSeen(
    scratch.db,
    ["#0082JGY", "#000YR99", "#002C298"],
    [null, null, null],
  );
  const players = await scratch.db.query(
    `select player_tag from player
      where player_tag in ('#0082JGY', '#000YR99', '#002C298') order by ctid`,
  );
  assert.deepEqual(
    players.rows.map((r) => r.player_tag),
    ["#000YR99", "#002C298", "#0082JGY"],
  );
  await upsertArenaNames(
    scratch.db,
    new Map([
      [54000099, "Later"],
      [54000098, "Earlier"],
    ]),
    AT,
  );
  const arenas = await scratch.db.query(
    "select arena_id from arena where arena_id >= 54000098 order by ctid",
  );
  assert.deepEqual(
    arenas.rows.map((r) => r.arena_id),
    [54000098, 54000099],
  );
});

test("a rival's badge: unchanged is not locked, twice in one log keeps the newest", async () => {
  const rivals = [
    { tag: "#009GY0Q", name: "Example Rival", badgeId: 16000002 },
    { tag: "#009L8QQ", name: "Example Other", badgeId: 16000009 },
    { tag: "#009GY0Q", name: "Example Rival", badgeId: 16000001 },
    null,
  ];
  assert.equal(await projectRivalBadges(scratch.db, rivals), 2);
  const { rows } = await scratch.db.query(
    "select clan_tag, badge_id from clan where clan_tag in ('#009GY0Q', '#009L8QQ') order by ctid",
  );
  assert.deepEqual(
    rows.map((r) => [r.clan_tag, r.badge_id]),
    [
      ["#009GY0Q", 16000002],
      ["#009L8QQ", 16000009],
    ],
  );
  assert.equal(
    await whileHeld(
      (db) => projectRivalBadges(db, rivals),
      (db) => projectRivalBadges(db, [...rivals].reverse().slice(1, 3)),
    ),
    "done",
  );
  // A payload without a badge never erases one.
  await projectRivalBadges(scratch.db, [{ tag: "#009L8QQ", badgeId: null }]);
  const kept = await scratch.db.query(
    "select badge_id from clan where clan_tag = '#009L8QQ'",
  );
  assert.equal(kept.rows[0].badge_id, 16000009);
});
