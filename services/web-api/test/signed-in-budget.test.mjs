import { verificationBudget } from "./verification-budget.mjs";
/**
 * What the player page, Stats, Find, the bell, the search sheet, the
 * battle page, a shared post, Settings, the timeline and its feed, and
 * Clan's pages past its landing cost the database (2026-11-13), over a synthetic record
 * (`signed-in-seed.mjs`): King Thing signed in, a clan among others,
 * months of battles and day rows, 55 follows. Every read
 * each page makes on load goes through the web API's own handler, one at
 * a time in page order, held to a statement count; every statement's
 * plan is held to never scanning a large table whole, never reading more
 * than a quarter of one, and the named index where a fix depends on it.
 * Counts, plan shapes and a shared-buffer ceiling, never milliseconds.
 *
 * The fixes these pin also have to answer exactly what the statements
 * they replaced answered: each is run again here in its old form against
 * the same record, and the rows must match.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { seedSignedIn } from "./signed-in-seed.mjs";
import { makeHandler } from "../src/handler.mjs";
import { createClanRequest } from "../src/clan.mjs";
import { makeDatabase } from "@elixir-mcp/http/database";
import { buildTimeline, subjectsFor } from "@elixir-mcp/tools/activity/entries";
import { makeRegistry } from "@elixir-mcp/tools";
import { makeRecordReader } from "@elixir-mcp/tools/invoker";
import { memberParticipation } from "@elixir-mcp/tools/tools/clans";
import {
  storySpan,
  writeSubjectStories,
} from "../../../packages/tools/src/activity/story-store.mjs";
import {
  LARGE,
  captureStatements,
  plans,
  releaseStatements,
  request,
} from "./statement-budget.mjs";

/** Read by range like the large tables, though smaller. */
const BOUNDED = [...LARGE, "battle_participant_round"];

let seed, handler, database;
const sizes = {};
/** Every statement every request below made, for the results check. */
const ran = [];

before(async () => {
  seed = await seedSignedIn("signed_in_budget", { weeks: 26, clans: 8 });
  captureStatements();
  database = makeDatabase({ connectionString: seed.scratch.url });
  handler = makeHandler({
    database,
    secret: "test",
    clan: createClanRequest({ origin: "https://elixir.poapkings.com" }),
  });
  for (const t of BOUNDED)
    sizes[t] = (
      await seed.db.query(`select count(*)::int as n from ${t}`)
    ).rows[0].n;
});
after(async () => {
  releaseStatements();
  await database?.close();
  await seed?.scratch.drop();
});

/** Every subject the reader follows written as stories, as the lane
 *  leaves them; `clearStories` takes them away again, so each read
 *  after it builds from the record. */
async function writeStories() {
  for (const s of await subjectsFor(seed.db, seed.accountId))
    await writeSubjectStories(
      seed.db,
      s.kind,
      s.tag,
      storySpan(Date.now(), s.kind),
    );
}
const clearStories = async () => {
  // Start the next case with empty indexes too. An open snapshot can keep
  // deleted fixture rows in the index and charge their reads to that case.
  await seed.db.query("truncate timeline_story, timeline_story_subject");
};

const tool = (name, args) => ({
  method: "POST",
  body: { tool: name, args },
});

/**
 * One read: its status, its statement count against the budget, every
 * plan bounded, and the plans' shared buffers under the ceiling. Answers
 * the plans for the read's own checks.
 */
async function read(label, path, opts, { statements, buffers }) {
  const r = await request(handler, seed.cookie, path, opts);
  ran.push(...r.seen);
  assert.equal(r.status, 200, `${label}: ${JSON.stringify(r.body)}`);
  assert.ok(
    r.seen.length <= statements + verificationBudget(r.body),
    `${label}: ${r.seen.length} statements, budget ${statements}`,
  );
  const planned = await plans(seed.db, r.seen);
  for (const p of planned)
    for (const s of p.scans) {
      if (!BOUNDED.includes(s.table)) continue;
      assert.notEqual(
        s.node,
        "Seq Scan",
        `${label}: a whole-table scan of ${s.table}: ${p.text}`,
      );
      assert.ok(
        s.read <= sizes[s.table] / 4,
        `${label}: ${s.read} of ${sizes[s.table]} ${s.table} rows read (${s.index}): ${p.text}`,
      );
    }
  const total = planned.reduce((a, p) => a + p.buffers, 0);
  assert.ok(
    total <= buffers,
    `${label}: ${total} shared buffers, ceiling ${buffers}; ${JSON.stringify(planned)}`,
  );
  return { ...r, planned };
}

/** The scans of `table` in the statement whose text matches `re`. */
const scansOf = (planned, re, table) => {
  const p = planned.find((x) => re.test(x.full));
  assert.ok(p, `no statement matching ${re}`);
  return p.scans.filter((s) => s.table === table);
};

/**
 * The statements each read may make, and the shared buffers its plans
 * may touch on this record, as of this change: ceilings to come down,
 * never to rise without a reason in a pull request.
 */
const PLAYER_PAGE = {
  // +1: the page's profile images, one statement (2026-11-14).
  // +1: the verified owner's passport in one row, one statement (#1015).
  // +2: the accounts claiming the player, and its verification as a
  // people item, one statement each (account pages, 2026-11-15).
  // +1: the @handles of the accounts behind the follow lists' verified
  // players, one statement (account handles, 2026-11-15).
  // +3: the player's clan role changes and war weeks, one statement each, and a promotion's story id (13.10.0, 2026-11-17).
  // Recent play stories read changes and same-season progress together, then sampled decks and card levels.
  // +1: week_form (15.3.0), the weekly run's stored readings (0311), one
  // primary-key read of player_week_form; stored so no read counts weeks.
  // +2: the Timeline's own fields (annotateFeed, 2026-11-23): the
  // catalog's cards a Mastery moment names, one keyed read, and the badge
  // art a badge moment draws, one; the items' profile images ride the
  // page's own avatar read before, and now theirs.
  // +3 (the stored weeks removed, 2026-11-28): the page's timeline is
  // read from the player's stories first, a probe of
  // timeline_story_subject under its statement timeout (begin,
  // set_config, the probe, commit); nothing is written here, so the page
  // builds as before.
  "/api/player": { statements: 46, buffers: 6000 },
  // 1500 to 900 (2026-11-14): 664 here, as on the battle page.
  // +1: the player's clan news reads (13.10.0, 2026-11-17).
  "/api/me/cheers": { statements: 27, buffers: 900 },
  // The player's posts, those about battles with their battles (0292:
  // what /api/player read as highlights until then, inside its 6000).
  // 916 cold here, nearly all the battle posts' decks.
  "/api/me/posts": { statements: 12, buffers: 1500 },
  // +1: whether the clan has a year recap, for its year tab (2026-12-06).
  "/api/clan/me": { statements: 16, buffers: 300 },
  // +1: one batch of current member relationships, independent of row count.
  "/api/me/follow-plan": { statements: 10, buffers: 500 },
  // +1: who verified the player, for linked follows (2026-11-15).
  "/api/me/follow-cost": { statements: 5, buffers: 250 },
  players_summary: { statements: 28, buffers: 3500 },
  players_profile: { statements: 12, buffers: 60 },
};

/** The player page on load, then its Record tab, as the page asks. */
async function playerPage(tag) {
  const out = {};
  out.player = await read(
    "/api/player",
    "/api/player",
    { query: { tag } },
    PLAYER_PAGE["/api/player"],
  );
  out.cheers = await read(
    "/api/me/cheers",
    "/api/me/cheers",
    { query: { player: tag } },
    PLAYER_PAGE["/api/me/cheers"],
  );
  out.posts = await read(
    "/api/me/posts",
    "/api/me/posts",
    { query: { player: tag } },
    PLAYER_PAGE["/api/me/posts"],
  );
  out.clans = await read(
    "/api/clan/me",
    "/api/clan/me",
    {},
    PLAYER_PAGE["/api/clan/me"],
  );
  out.plan = await read(
    "/api/me/follow-plan",
    "/api/me/follow-plan",
    { query: { clan_tag: seed.clanTag } },
    PLAYER_PAGE["/api/me/follow-plan"],
  );
  out.cost = await read(
    "/api/me/follow-cost",
    "/api/me/follow-cost",
    {},
    PLAYER_PAGE["/api/me/follow-cost"],
  );
  out.summary = await read(
    "players_summary",
    "/api/me/tool",
    tool("players_summary", { player_tag: tag }),
    PLAYER_PAGE.players_summary,
  );
  out.profile = await read(
    "players_profile",
    "/api/me/tool",
    tool("players_profile", { player_tag: tag }),
    PLAYER_PAGE.players_profile,
  );
  return out;
}

test("your own player page stays in its budgets, and reads each battle post's row by key", async () => {
  const page = await playerPage(seed.leaderTag);
  // Each battle post's participant row by its primary key, never off the
  // player's whole history once per post.
  const scans = scansOf(
    page.posts.planned,
    /from account_post p[\s\S]+?join account au/,
    "battle_participant",
  );
  assert.ok(scans.length > 0, "the battle posts' read was planned");
  for (const s of scans)
    assert.equal(s.index, "battle_participant_pkey", JSON.stringify(s));
  // Your players' names by key, never a walk along player_pkey.
  for (const s of scansOf(page.clans.planned, /from claim c/, "player"))
    assert.ok(s.read <= 100, `player rows read for your claims: ${s.read}`);
  // Asked again, warm: the same budgets.
  await playerPage(seed.leaderTag);
});

test("a clanmate's and a stranger's player pages stay in their budgets", async () => {
  const mate = seed.follows[0];
  const { rows } = await seed.db.query(
    `select player_tag from clan_membership
      where clan_tag <> $1 and left_observed_at is null
        and player_tag <> all($2::text[])
      order by player_tag limit 1`,
    [seed.clanTag, seed.follows],
  );
  await playerPage(mate);
  await playerPage(rows[0].player_tag);
});

/** Stats' query shapes, tab by tab. A recent and a preceding fortnight
 * replace calendar seasons in this performance fixture: a current season
 * grows from one to five fixture weeks as the real month passes. Season
 * resolution is covered by the tools' functional tests and browser journeys;
 * here the same indexed range must process the same volume every day. */
const STATS = (t) => [
  ["players_summary", { player_tag: t }, 29, 3500],
  // The season list, from the first recorded battle: a long window, read
  // battle by battle, never by hashing the battle table.
  ["battles_performance", { player_tag: t, from: "LONG" }, 18, 14000],
  ["battles_performance", { player_tag: t, from: "RECENT" }, 18, 1200],
  [
    "battles_performance",
    { player_tag: t, from: "RECENT", mode: "ladder" },
    18,
    1000,
  ],
  ["elixir_coverage", { player_tag: t }, 16, 200],
  [
    "battles_query",
    { player_tag: t, from: "RECENT", verbosity: "compact" },
    21,
    900,
  ],
  [
    "battles_performance",
    { player_tag: t, from: "RECENT", mode: "ladder", group_by: "week" },
    18,
    500,
  ],
  ["battles_decks", { player_tag: t, from: "RECENT", mode: "ladder" }, 22, 800],
  ["battles_decks", { player_tag: t, from: "PRIOR", mode: "ladder" }, 22, 1800],
  [
    "battles_cards",
    { player_tag: t, from: "RECENT", mode: "ladder", perspective: "mine" },
    15,
    1300,
  ],
  [
    "battles_cards",
    {
      player_tag: t,
      from: "RECENT",
      mode: "ladder",
      perspective: "opponent",
    },
    15,
    1500,
  ],
  [
    "battles_cards",
    { player_tag: t, from: "RECENT", mode: "war", perspective: "mine" },
    15,
    1300,
  ],
  [
    "battles_opponents",
    { player_tag: t, from: "RECENT", mode: "ladder" },
    15,
    1300,
  ],
  ["war_current", { clan_tag: "#J2RGCRVG", verbosity: "compact" }, 19, 650],
  ["war_history", { clan_tag: "#J2RGCRVG", player_tag: t, seasons: 4 }, 18, 80],
];

test("Stats' fixed-volume reads stay in their budgets and read the record by range", async () => {
  const day = 86_400_000;
  const window = (prior = false) => {
    const to = seed.gameNow - (prior ? 14 * day : 0);
    return {
      from: new Date(to - 14 * day).toISOString(),
      to: new Date(to).toISOString(),
    };
  };
  const scoped = (
    await seed.db.query(
      `select count(*)::int as battles,
      count(*) filter (where type = 'PvP')::int as pvp
    from battle_participant where player_tag = $1 and battle_time >= $2 and battle_time < $3`,
      [seed.leaderTag, window().from, window().to],
    )
  ).rows[0];
  assert.deepEqual(scoped, { battles: 68, pvp: 50 });
  const long = new Date(seed.gameNow - 400 * day).toISOString();
  for (const [name, args, statements, buffers] of STATS(seed.leaderTag)) {
    const { from, ...rest } = args;
    const a =
      from === "LONG"
        ? { ...rest, from: long, to: new Date(seed.gameNow).toISOString() }
        : from === "RECENT" || from === "PRIOR"
          ? { ...rest, ...window(from === "PRIOR") }
          : args;
    const label = `${name} ${JSON.stringify(a)}`;
    const r = await read(label, "/api/me/stats", tool(name, a), {
      statements,
      buffers,
    });
    if (args.from === "LONG")
      for (const s of scansOf(
        r.planned,
        /with sample as materialized/,
        "battle",
      ))
        assert.ok(
          ["battle_pkey", "battle_timeline_cover"].includes(s.index),
          `${label}: battle read by ${s.index}`,
        );
    if (name === "elixir_coverage")
      assert.deepEqual(
        scansOf(r.planned, /as appearances/, "battle"),
        [],
        "coverage's count never touches battle",
      );
  }
});

/**
 * Find, the bell and the search sheet (2026-11-13), as each asks on
 * load: Home's needs and the bell first (the shell's), then Find's tabs
 * (Suggested, From your battles, Your clan with its follow plan), the
 * slots and the clans, and the search sheet's reads (a player's tag, a
 * clan's tag, a name).
 */
const FIND = {
  "/api/me/home/needs": { statements: 12, buffers: 300 },
  "/api/me/follow-slots": { statements: 6, buffers: 700 },
  // +1 each: the rows' profile images, one statement a list (2026-11-14).
  // +300 buffers: the players your friends played friendly battles with
  // (2026-11-27) read each followed friend's last 30 days on its own
  // cover range and keep the friendlies (no index on type; about 420
  // buffers for the 55 follows here).
  "/api/me/people/suggested": { statements: 11, buffers: 900 },
  "/api/me/people/battles": { statements: 9, buffers: 1300 },
  // Each member contributes at most 30 keyed battle verifications for deck comparisons.
  "/api/me/people/clan": { statements: 12, buffers: 5600 },
  // +1: one batch of current member relationships, independent of row count.
  "/api/me/follow-plan": { statements: 10, buffers: 500 },
  "/api/me/clans": { statements: 6, buffers: 300 },
  "/api/me/home/clan": { statements: 9, buffers: 300 },
};

test("the bell stays in its budgets, built and stored, and never counts late captures", async () => {
  // Built: no stories written for anyone the reader follows, so the
  // bell's read builds its week from the record.
  await clearStories();
  const built = await read(
    "/api/me/bell (built)",
    "/api/me/bell",
    {},
    {
      // 35 since #1015: one read of the account's new Stamps.
      // +3: the player's clan role changes and war weeks, one statement each, and a promotion's story id (13.10.0, 2026-11-17).
      // +2: each own player's battles learned this week but played
      // before it, told at their played time (2026-11-23), one statement
      // a player off battle_created_at; the walk of the week's learned
      // battles is most of the +300 buffers. +50: an observed week's
      // battles since a day before it, learned in it or not, so a
      // sitting it selected is told whole (Codex on #1223).
      // +6 (the stored weeks removed, 2026-11-28): bell_week's select and
      // upsert are gone, and the stories' probe under its statement
      // timeout (a transaction, a savepoint, the timeline_story_subject
      // read, three set_configs and two open-transaction checks) finds
      // nothing written and the week is built under the same timeout.
      statements: 46,
      buffers: 1450,
    },
  );
  // The late count read every battle the record learned in the week,
  // anyone's; the bell serves items, never an entry's late_captures. (It
  // reads the player's own late captures as battles, by the player's key.)
  assert.ok(
    !built.seen.some((s) =>
      /b\.battle_time < b\.created_at - interval '1 day'/.test(s.text),
    ),
    "the bell read the late-capture count",
  );
  // Stored: every subject written, so the bell cuts its week from the
  // rows and builds nothing.
  await writeStories();
  try {
    await read(
      "/api/me/bell (stored)",
      "/api/me/bell",
      {},
      {
        // 14 over bell_week's one row until the stored weeks went
        // (2026-11-28); now the stories' probe and read under their
        // timeout (11), and the live posts and clan facts over the week
        // (two reads of each, six statements, as the built week makes).
        // 447 buffers measured: the stored rows and the live reads.
        statements: 29,
        buffers: 500,
      },
    );
  } finally {
    await clearStories();
  }
});

test("Find's tabs stay in their budgets and read each battle's other side by key", async () => {
  const r = {};
  for (const [key, opts] of [
    ["/api/me/home/needs", {}],
    ["/api/me/people/suggested", {}],
    ["/api/me/people/battles", {}],
    ["/api/me/people/clan", {}],
    ["/api/me/follow-plan", { query: { clan_tag: seed.clanTag } }],
    ["/api/me/follow-slots", {}],
    ["/api/me/clans", {}],
    ["/api/me/home/clan", {}],
  ])
    r[key] = await read(key, key, opts, FIND[key]);
  for (const key of ["/api/me/people/suggested", "/api/me/people/battles"])
    for (const s of scansOf(
      r[key].planned,
      /cross join lateral \(\s*select o\.player_tag, o\.side, o\.clan_tag/,
      "battle_participant",
    ))
      assert.ok(
        [
          "battle_participant_pkey",
          "battle_participant_player_time_cover",
        ].includes(s.index),
        `${key}: battle_participant read by ${s.index}`,
      );
});

test("the search sheet's reads stay in their budgets", async () => {
  const stranger = (
    await seed.db.query(
      `select player_tag from clan_membership
        where clan_tag <> $1 and left_observed_at is null
        order by player_tag limit 1`,
      [seed.clanTag],
    )
  ).rows[0].player_tag;
  // A player's tag: the summary answers it.
  await read(
    "search: players_summary",
    "/api/me/tool",
    tool("players_summary", { player_tag: stranger }),
    { statements: 28, buffers: 1300 },
  );
  // A clan's tag: no player, so the roster.
  await read(
    "search: clans_roster",
    "/api/me/tool",
    tool("clans_roster", { clan_tag: seed.clanTag }),
    { statements: 14, buffers: 1400 },
  );
  // A name, few matches and nearly every player matching: the clan and
  // trophies are read for the rows shown only. The name itself is a
  // substring, so `player` is read whole by name (a trigram index is the
  // lead's call, after sizing the table in production).
  for (const query of ["King", "Invented"]) {
    const r = await request(
      handler,
      seed.cookie,
      "/api/me/tool",
      tool("players_search", { query, limit: 8 }),
    );
    ran.push(...r.seen);
    assert.equal(r.status, 200);
    assert.ok(
      r.seen.length <= 7 + verificationBudget(r.body),
      // +1 batch for member-only current connection labels.
      `players_search: ${r.seen.length}`,
    );
    const planned = await plans(seed.db, r.seen);
    const p = planned.find((x) => /with mine as materialized/.test(x.full));
    assert.ok(p, "players_search ran");
    assert.ok(p.buffers <= 400, `players_search ${query}: ${p.buffers}`);
    for (const s of p.scans)
      if (s.table === "player_snapshot_daily" || s.table === "clan_membership")
        assert.ok(s.loops <= 8, `${s.table} probed ${s.loops} times`);
  }
});

/** players_search as it was before 2026-11-13: every match probed. */
const OLD_SEARCH = `with hits as (
   select p.player_tag, p.name, nn.nickname,
          case
            when nn.nickname ilike $2 then 'nickname'
            when exists (select 1 from claim c
                         where c.account_id = $1 and c.player_tag = p.player_tag)
              then 'claim'
            when exists (select 1 from claim c
                         join clan_membership cm on cm.player_tag = c.player_tag
                           and cm.left_observed_at is null
                         join clan_membership cm2 on cm2.clan_tag = cm.clan_tag
                           and cm2.left_observed_at is null
                         where c.account_id = $1 and cm2.player_tag = p.player_tag)
              or exists (select 1 from account_clan ac
                         join clan_membership cm3 on cm3.clan_tag = ac.clan_tag
                           and cm3.left_observed_at is null
                         where ac.account_id = $1 and cm3.player_tag = p.player_tag)
              then 'clanmate'
            else 'corpus'
          end as source
   from player p
   left join player_nickname nn on nn.account_id = $1
     and nn.player_tag = p.player_tag
   where p.name ilike $2 or nn.nickname ilike $2)
 select h.player_tag, h.name, h.nickname, h.source,
        cl.clan_tag, cl.name as clan_name, tr.trophies,
        count(*) over ()::int as total_matches
 from hits h
 left join lateral (
   select cm.clan_tag, c.name from clan_membership cm
   left join clan c on c.clan_tag = cm.clan_tag
   where cm.player_tag = h.player_tag and cm.left_observed_at is null
   limit 1) cl on true
 left join lateral (
   select s.trophies from player_snapshot_daily s
   where s.player_tag = h.player_tag
   order by s.snapshot_date desc, s.snapshot_kind desc
   limit 1) tr on true
 order by case h.source when 'nickname' then -1 when 'claim' then 0 when 'clanmate' then 1 else 2 end,
          (lower(h.name) = lower($4)) desc,
          h.name
 limit $3`;

test("players_search answers what it answered before", async () => {
  // A nickname of the reader's, so every source is in the record.
  const nicked = seed.follows[1];
  await seed.db.query(
    `insert into player_nickname (account_id, player_tag, nickname)
     values ($1, $2, 'Kingfisher') on conflict do nothing`,
    [seed.accountId, nicked],
  );
  const now = ran.find((s) => /with mine as materialized/.test(s.text));
  assert.ok(now, "players_search ran above");
  const key = (r) => [
    r.source === "nickname" ? -1 : ({ claim: 0, clanmate: 1 }[r.source] ?? 2),
    r.name,
  ];
  for (const q of ["King", "Invented", "Kingfisher", "zzz"]) {
    const args = (limit) => [seed.accountId, `%${q}%`, limit, q];
    // Every match: the same rows, as sets.
    const [all, allOld] = [
      (await seed.db.query(now.text, args(100_000))).rows,
      (await seed.db.query(OLD_SEARCH, args(100_000))).rows,
    ];
    const set = (rows) => rows.map((x) => JSON.stringify(x)).sort();
    assert.deepEqual(set(all), set(allOld), `${q}: every match`);
    // The first eight: the same order, row for row where the old order
    // was settled, and the same ranks where it tied.
    const [top, topOld] = [
      (await seed.db.query(now.text, args(8))).rows,
      (await seed.db.query(OLD_SEARCH, args(8))).rows,
    ];
    assert.deepEqual(top.map(key), topOld.map(key), `${q}: the ranking`);
    assert.deepEqual(top, all.slice(0, 8), `${q}: a prefix of every match`);
    if (q === "Kingfisher") assert.equal(top[0]?.source, "nickname");
  }
  await seed.db.query(
    "delete from player_nickname where account_id = $1 and player_tag = $2",
    [seed.accountId, nicked],
  );
});

test("the bell's, cheers' and Home's items are the ones a build with late counts makes", async () => {
  const now = Date.now();
  const subjects = [
    { kind: "player", tag: seed.leaderTag, relationship: "primary" },
    ...seed.follows
      .slice(0, 6)
      .map((tag) => ({ kind: "player", tag, relationship: "friend" })),
  ];
  // The bell's own player, cheers' few, and Home's week: every subject
  // the account follows, in its time zone (buildHomeWeek, 2026-11-13).
  const home = await subjectsFor(seed.db, seed.accountId);
  for (const [subs, timezone] of [
    [subjects.slice(0, 1), "UTC"],
    [subjects, "UTC"],
    [home, "America/Chicago"],
  ]) {
    const build = (lateCounts) =>
      buildTimeline(seed.db, subs, {
        fromMs: now - 7 * 86_400_000,
        toMs: now,
        timezone,
        accountId: seed.accountId,
        interactive: true,
        accountLines: false,
        lateCounts,
      });
    const [full, lean] = [await build(true), await build(false)];
    assert.ok(full.timeline.length > 0, "the week has items");
    assert.deepEqual(lean.timeline, full.timeline);
    // The entries differ only in the count left out.
    for (const [i, e] of full.entries.entries()) {
      const l = lean.entries[i];
      if (e.battles) {
        assert.equal(l.battles.late_captures, null);
        assert.deepEqual(
          { ...l, battles: { ...l.battles, late_captures: 0 } },
          { ...e, battles: { ...e.battles, late_captures: 0 } },
        );
      }
    }
  }
});

/** Each read in order, each in its budget; answers the reads by label. */
async function inOrder(reads) {
  const out = {};
  for (const [label, path, opts, budget] of reads) {
    out[label] = await read(label, path, opts, budget);
  }
  return out;
}

/** The leader's latest battle the public page can name (not a war row). */
const latestBattle = async () =>
  (
    await seed.db.query(
      `select battle_id from battle_participant
        where player_tag = $1 and battle_id not like '%-w%'
        order by battle_time desc limit 1`,
      [seed.leaderTag],
    )
  ).rows[0].battle_id;

/**
 * The battle page and a shared post (2026-11-13): the shell's /api/me,
 * the battle itself, then the viewer's posts about it, cheers and follow
 * cost;
 * a post reads its battle as the battle page does.
 */
const BATTLE = {
  "/api/me": { statements: 12, buffers: 900 },
  // The formerly anonymous read now checks one approved-person session.
  // Its game-record budget stays 21 statements, with the same buffer ceiling.
  "/api/me/battles": { statements: 22, buffers: 500 },
  "/api/me/posts": { statements: 6, buffers: 80 },
  // +1: the player's clan news reads (13.10.0, 2026-11-17).
  "/api/me/cheers": { statements: 27, buffers: 900 },
  // +1: who verified the player, for linked follows (2026-11-15).
  "/api/me/follow-cost": { statements: 6, buffers: 250 },
  // +1: the page's profile images, one statement (2026-11-14).
  "/api/public/shared-items": { statements: 23, buffers: 500 },
};

test("the battle page and a shared post stay in their budgets, and /api/me reads each claim's player by key", async () => {
  const battle = await latestBattle();
  const page = await inOrder([
    ["/api/me", "/api/me", {}, BATTLE["/api/me"]],
    [
      "/api/me/battles",
      `/api/me/battles/${battle}`,
      {},
      BATTLE["/api/me/battles"],
    ],
    [
      "/api/me/posts",
      "/api/me/posts",
      { query: { battle } },
      BATTLE["/api/me/posts"],
    ],
    [
      "/api/me/cheers",
      "/api/me/cheers",
      { query: { battle } },
      BATTLE["/api/me/cheers"],
    ],
    [
      "/api/me/follow-cost",
      "/api/me/follow-cost",
      { query: { player_tag: seed.leaderTag } },
      BATTLE["/api/me/follow-cost"],
    ],
  ]);
  const battleRead = page["/api/me/battles"];
  const sessionStatements = battleRead.seen.filter((s) =>
    s.text.trimStart().startsWith("update session s"),
  );
  assert.equal(
    sessionStatements.length,
    1,
    "one session gate before the battle read",
  );
  assert.ok(
    battleRead.seen.length - sessionStatements.length <= 21,
    "the game-record query ceiling is unchanged",
  );
  for (const s of scansOf(
    page["/api/me"].planned,
    /cross join lateral \(\s*select p\.name, p\.last_known_clan_tag from player p/,
    "player",
  ))
    assert.equal(s.index, "player_pkey", `/api/me: player read by ${s.index}`);

  // A post: the owner's words on a battle the page can name. Issue the
  // capability through the real authenticated source read, not a fixture
  // token in the retired account_post.share_id column.
  const {
    rows: [post],
  } = await seed.db.query(
    `insert into account_post (item_id, player_tag, battle_id, account_id, body)
     values ('tl_' || substr(md5(random()::text), 1, 20), $1, $2, $3, 'What a finish')
     returning post_id::text, item_id`,
    [seed.leaderTag, battle, seed.accountId],
  );
  try {
    const issued = await request(handler, seed.cookie, "/api/me/item-shares", {
      method: "POST",
      body: { source: "post", post_id: post.post_id, item_id: post.item_id },
    });
    assert.equal(issued.status, 200, JSON.stringify(issued.body));
    assert.match(issued.body.id, /^[a-z2-7]{24}$/);
    const shared = await inOrder([
      [
        "/api/public/shared-items",
        `/api/public/shared-items/${issued.body.id}`,
        {},
        BATTLE["/api/public/shared-items"],
      ],
      ["/api/me (post)", "/api/me", {}, BATTLE["/api/me"]],
    ]);
    assert.equal(shared["/api/public/shared-items"].body.item.id, post.item_id);
    assert.equal(
      shared["/api/public/shared-items"].body.item.post.text,
      "What a finish",
    );
  } finally {
    await seed.db.query("delete from account_post where post_id = $1", [
      post.post_id,
    ]);
  }
});

/**
 * Settings' reads on load, page by page: Account, Email, Clans, Sessions,
 * Activity, Requests, Connections, the RSS and Discord feeds,
 * Players, Follows, the first answer and Seen's battle. Feedback's count
 * is left out: its statement is sent with more values than it names, so
 * it cannot be explained as it ran (its reads are an account's own rows).
 */
const SETTINGS = [
  ["/api/me/usage", 6, 50],
  ["/api/me/email", 6, 50],
  ["/api/me/email/sends", 3, 50],
  ["/api/me/clans", 6, 250],
  ["/api/me/sessions", 3, 50],
  ["/api/me/activity", 4, 50],
  ["/api/me/requests", 3, 50],
  ["/api/me/connections", 4, 50],
  ["/api/me/rss", 3, 50],
  ["/api/me/timeline/discord", 3, 50],
  ["/api/me/verify", 4, 250],
  ["/api/me/follow-slots", 6, 700],
  ["/api/me/first-answer", 8, 200],
];

test("Settings' reads stay in their budgets, and Players reads each claim's player by key", async () => {
  const r = await inOrder(
    SETTINGS.map(([path, statements, buffers]) => [
      path,
      path,
      {},
      { statements, buffers },
    ]),
  );
  for (const s of scansOf(
    r["/api/me/verify"].planned,
    /cross join lateral \(\s*select p\.name from player p\s+where p\.player_tag = c\.player_tag limit 1\) p/,
    "player",
  ))
    assert.equal(s.index, "player_pkey", `verify: player read by ${s.index}`);
  await inOrder([
    [
      "Seen: battles_query",
      // Seen reads through Stats' door, as the page does (useToolRead):
      // one statement more than the bridge alone, its claim check.
      "/api/me/stats",
      tool("battles_query", {
        player_tag: seed.leaderTag,
        limit: 1,
        verbosity: "compact",
      }),
      { statements: 21, buffers: 150 },
    ],
  ]);
});

/** What a timeline of the reader's 56 players may make, whatever their
 *  number: none of its reads is per player. +2 (13.10.0, 2026-11-17):
 *  the players' clan role changes and war weeks, one batched statement
 *  each. */
const TIMELINE_STATEMENTS = 32;

/** A poll of the RSS feed over written stories (2026-11-28; over Home's
 *  stored week from 2026-11-22, 11 statements): the token, the hour's
 *  cap, the reader's follows, the stories' probe and rows under their
 *  timeout, and the live reads over them, plus one news probe a written
 *  subject (story-store.mjs readStories, inside its 1.5 s probes budget):
 *  the one read here that grows with the follows. */
const RSS_STORED_STATEMENTS = 21;
/** The N new pill's probe over written stories with nothing moved since
 *  (2026-11-28; four over home_feed's row before): the session, the
 *  follows and the subjects' written_at under the stories' timeout, and
 *  the one live-post count. Measured: 10, under 50 shared buffers, no
 *  game record table. A subject that moved reads its rows as well. */
const NEW_STATEMENTS = 10;
const storedSubjects = async () =>
  (await subjectsFor(seed.db, seed.accountId)).length;

/** The batched walk of an observed week's learned battles for the late
 *  captures among them (told at their played time since 2026-11-23):
 *  every player's at once, the one statement that tests a battle's
 *  lateness. */
const LATE_ONCE = /with learned as materialized \(/;
const LATE_ANY = /b\.battle_time < b\.created_at - interval '1 day'/;

test("the timeline page walks the week's late captures once, and the feed only when it builds", async () => {
  const { timeline } = await inOrder([
    [
      "timeline",
      "/api/me/timeline",
      {},
      // Every followed player's reads once for all of them (2026-11-13:
      // 411 statements, about seven a player, before).
      { statements: TIMELINE_STATEMENTS, buffers: 42000 },
    ],
  ]);
  const late = timeline.seen.filter((s) => LATE_ANY.test(s.text));
  assert.equal(late.length, 1, "one walk of the week's late captures");
  assert.match(late[0].text, LATE_ONCE);
  const p = timeline.planned.find((x) => LATE_ONCE.test(x.full));
  assert.ok(p.buffers <= 600, `late walk: ${p.buffers} buffers`);

  // The RSS feed: items only, so no late count; its build walks the
  // week's late captures once, as the page does, and a stored poll never.
  const link = await request(handler, seed.cookie, "/api/me/rss", {
    method: "POST",
  });
  assert.equal(link.status, 200, JSON.stringify(link.body));
  const token = link.body.url.split("/").pop();
  // With no stories written the poll builds the week, as Home's first
  // read does (Home's own built budget, below); once every subject is
  // written a poll is the stories' rows and the live reads over them,
  // never a build.
  await clearStories();
  const built = await inOrder([
    [
      "rss",
      `/api/rss/${token}`,
      {},
      { statements: TIMELINE_STATEMENTS + 8, buffers: 42000 },
    ],
  ]);
  await writeStories();
  let stored;
  try {
    stored = await inOrder([
      [
        "rss (stored)",
        `/api/rss/${token}`,
        {},
        {
          statements: RSS_STORED_STATEMENTS + (await storedSubjects()),
          // 55 over Home's stored row; about 3000 now, nearly all the
          // news probes, where the build reads tens of thousands.
          buffers: 3500,
        },
      ],
    ]);
  } finally {
    await clearStories();
  }
  const feed = { ...built, ...stored };
  assert.equal(
    feed.rss.seen.filter((s) => LATE_ANY.test(s.text)).length,
    1,
    "the feed's build walks the late captures once",
  );
  // A stored poll never walks the week's learned battles; each
  // subject's news probe asks only since its write, keyed by its tag.
  assert.ok(
    !feed["rss (stored)"].seen.some((s) => LATE_ONCE.test(s.text)),
    "a stored poll walked the week's late captures",
  );
  await request(handler, seed.cookie, "/api/me/rss", { method: "DELETE" });
});

test("Home's week, built, walks the week's late captures once", async () => {
  await clearStories();
  const built = await read(
    "/api/me/home/feed (built)",
    "/api/me/home/feed",
    {},
    // +1: one page-wide block gate for initial social controls, not an
    // item/owner query per card. The record and buffer bounds stay fixed.
    // +1: week_form (15.3.0), one primary-key read of player_week_form
    // for the whole batch (0311); the buffer ceiling stays.
    // +1: the batched walk of the week's learned battles for the late
    // captures among them, told at their played time (2026-11-23); the
    // timeline page already read it (LATE_ONCE).
    // +11 (the stored weeks removed, 2026-11-28): home_feed's lock,
    // select and upsert are gone; the stories' probe under its statement
    // timeout finds nothing written (ten statements with the savepoint),
    // and the posts and clan facts are read live over the built week
    // under a timeout of their own (six), as on every read.
    { statements: TIMELINE_STATEMENTS + 20, buffers: 42000 },
  );
  // Every followed player's late captures in one statement (2026-11-23),
  // as the timeline page reads them.
  const late = built.seen.filter((s) => LATE_ANY.test(s.text));
  assert.equal(late.length, 1, "one walk of the week's late captures");
  assert.match(late[0].text, LATE_ONCE);
});

test("Home's N new pill uses bounded stories and live-post counts, and reads no game record table", async () => {
  // Every subject written, as the lane leaves them, before the reader's
  // last read: a poll's usual case, nothing moved since, so the count
  // reads the subjects' written_at and the live posts, never a row or a
  // build.
  await writeStories();
  let probe;
  try {
    const since = new Date().toISOString();
    probe = await read(
      "/api/me/home/feed/new",
      "/api/me/home/feed/new",
      { query: { since } },
      { statements: NEW_STATEMENTS, buffers: 80 },
    );
  } finally {
    await clearStories();
  }
  assert.equal(typeof probe.body.new, "number");
  assert.equal(
    probe.seen.filter((s) => /with candidates as materialized/.test(s.text))
      .length,
    1,
    "one canonical live-post count",
  );
  for (const p of probe.planned)
    for (const sc of p.scans)
      assert.ok(
        !BOUNDED.includes(sc.table),
        `the count read ${sc.table}: ${p.text}`,
      );
});

/** A db that counts the statements made through it. */
const counting = (db) => {
  const seen = [];
  return {
    db: { query: (text, values) => (seen.push(text), db.query(text, values)) },
    seen,
  };
};

test("the timeline's statements do not grow with the players it follows", async () => {
  const all = await subjectsFor(seed.db, seed.accountId);
  const players = all.filter((s) => s.kind === "player");
  assert.ok(players.length >= 50, `${players.length} players followed`);
  const now = Date.now();
  const count = async (subjects) => {
    const c = counting(seed.db);
    await buildTimeline(c.db, subjects, {
      fromMs: now - 7 * 86_400_000,
      toMs: now,
      accountId: seed.accountId,
      interactive: true,
    });
    return c.seen.length;
  };
  const [few, many] = [await count(players.slice(0, 4)), await count(players)];
  // The same statements; at most the few reads a batch makes only when
  // some player has their rows (a crossing to hydrate, an arena to name)
  // may be absent from the smaller one.
  assert.ok(
    many <= few + 3,
    `${many} statements for ${players.length} players, ${few} for 4`,
  );
  assert.ok(many <= TIMELINE_STATEMENTS, `${many} statements`);
});

test("a batched timeline is the one each subject read alone makes", async () => {
  const now = Date.now();
  const subjects = [
    ...(await subjectsFor(seed.db, seed.accountId)),
    { kind: "clan", tag: seed.clanTag, scope: "comprehensive" },
  ];
  for (const basis of ["observed", "occurred"])
    for (const days of [1, 7]) {
      const opts = {
        fromMs: now - days * 86_400_000,
        toMs: now,
        timezone: "America/Chicago",
        accountId: seed.accountId,
        interactive: true,
        basis,
      };
      const batched = await buildTimeline(seed.db, subjects, opts);
      const alone = await buildTimeline(seed.db, subjects, {
        ...opts,
        batchPlayers: false,
      });
      assert.ok(batched.timeline.length > 0, `${basis} ${days}d has items`);
      assert.deepEqual(batched, alone, `${basis} over ${days} days`);
    }
});

/**
 * Clan's pages past the landing's budget/**
 * Clan's pages past the landing's budget (`clan-landing-budget.test.mjs`
 * holds the Feed, Standings, War and Policy): Manage and Awards both
 * evaluated (`refresh=1`) and cached, then History, Run, Recruit,
 * Sharing, Voice, Social, the Map, your away note and a member's
 * activity. Evaluated, Manage and Awards each run the clan's
 * participation evaluation that Standings shares; its heaviest
 * statements read the window's battles and look up each one's side by
 * key on purpose, to keep its index-only scans.
 */
const CLAN = [
  // One statement more since 2026-11-13: it keeps its participation read
  // for a cold Awards (ledger participation#).
  ["/manage", { refresh: "1" }, 62, 30000],
  ["/manage", {}, 13, 300],
  ["/history", {}, 25, 1700],
  ["/run", {}, 6, 300],
  ["/awards", { refresh: "1" }, 53, 27000],
  ["/awards", {}, 14, 300],
  ["/recruit", {}, 26, 1700],
  ["/sharing", {}, 8, 300],
  ["/voice", {}, 9, 300],
  ["/social", {}, 9, 300],
  // +1: the map reads the roster, with its profile images (2026-11-14).
  ["/map", {}, 22, 1700],
  ["/me/away", {}, 11, 300],
  // Reads the member's own part of the clan's participation
  // (memberParticipation), not the whole clan's.
  // 3000 to 2000 (2026-11-14): 1534 here.
  ["/members/<leader>/activity", {}, 52, 2000],
];

test("Clan's other pages stay in their budgets, and the Map reads its places in one statement", async () => {
  const base = `/api/clan/clans/${seed.clanTag.slice(1)}`;
  const r = await inOrder(
    CLAN.map(([rest, query, statements, buffers]) => [
      `${rest}${query.refresh ? " (evaluated)" : ""}`,
      `${base}${rest.replace("<leader>", seed.leaderTag.slice(1))}`,
      { query },
      { statements, buffers },
    ]),
  );
  const places = r["/map"].seen.filter((s) =>
    /from clan_state where pk = \$1/.test(s.text),
  );
  assert.ok(
    r["/map"].seen.some((s) =>
      /unnest\(\$1::text\[\]\) with ordinality as t\(tag, ord\)/.test(s.text),
    ),
    "the Map read its places together, under the ownership rule",
  );
  assert.ok(places.length <= 3, `the Map read ${places.length} items by key`);
});

/**
 * Each fix against the statement it replaced: the old form, rebuilt from
 * the new statement as it ran, must answer the same rows.
 */
const OLD = [
  {
    name: "a battle post's own row (battlePostRows)",
    re: /cross join lateral \(\s*select bp\.side, bp\.crowns, bp\.outcome, bp\.trophy_change, bp\.deck_hash\s+from battle_participant bp\s+where bp\.battle_id = p\.battle_id and bp\.player_tag = p\.player_tag\s+limit 1\) me/,
    old: "join battle_participant me on me.battle_id = p.battle_id and me.player_tag = p.player_tag",
  },
  {
    name: "your players' names (myPlayers)",
    re: /cross join lateral \(\s*select p\.name, p\.last_known_clan_tag from player p\s+where p\.player_tag = c\.player_tag limit 1\) p/,
    old: "join player p on p.player_tag = c.player_tag",
  },
  {
    name: "a claim's player (GET /api/me/verify)",
    re: /cross join lateral \(\s*select p\.name from player p\s+where p\.player_tag = c\.player_tag limit 1\) p/,
    old: "join player p on p.player_tag = c.player_tag",
  },
  {
    name: "the race's names (war_current)",
    re: /cross join lateral \(\s*select p\.name from player p where p\.player_tag = wp\.player_tag limit 1\) p/,
    old: "join player p on p.player_tag = wp.player_tag",
  },
  {
    name: "a window's battles (battles_performance)",
    re: /cross join lateral \(\s*select b\.type_class, b\.type, b\.event_tag, b\.league_number, b\.game_mode_name from battle b\s+where b\.battle_id = bp\.battle_id limit 1\) b/,
    old: "join battle b on b.battle_id = bp.battle_id",
  },
  {
    name: "a window's games (battles_cards)",
    re: /cross join lateral \(\s*select b\.type, b\.event_tag from battle b\s+where b\.battle_id = bp\.battle_id limit 1\) b/,
    old: "join battle b on b.battle_id = bp.battle_id",
  },
  {
    name: "a deck the player chose (players_summary)",
    re: /coalesce\(\(select \(cb\.deck_selection is null\s+or cb\.deck_selection in \('collection', 'warDeckPick'\)\)\s+-- Nor a boat defense \(Gym #262\.1\)\.\s+and not \(cb\.boat_battle_side is not null\s+and \(cb\.boat_battle_side = 'defender'\) = \(bp\.side = 0\)\)\s+from battle cb where cb\.battle_id = bp\.battle_id\), false\)/,
    old: "exists (select 1 from battle cb where cb.battle_id = bp.battle_id and (cb.deck_selection is null or cb.deck_selection in ('collection', 'warDeckPick')) and not (cb.boat_battle_side is not null and (cb.boat_battle_side = 'defender') = (bp.side = 0)))",
  },
  {
    name: "a duel by its round rows (duelSql)",
    re: /\(select true from battle_participant_round duel_r\s+where duel_r\.battle_id = ([\w.]+) limit 1\) is not null/,
    old: "exists (select 1 from battle_participant_round duel_r where duel_r.battle_id = $1)",
  },
  {
    name: "a boat defense by key (battles_* windows)",
    re: /not \(bp\.type = 'boatBattle' and coalesce\(\(\s*select bd\.boat_battle_side is not null\s+and \(bd\.boat_battle_side = 'defender'\) = \(bp\.side = 0\)\s+from battle bd where bd\.battle_id = bp\.battle_id\s+\), false\)\)/,
    old: "not (bp.type = 'boatBattle' and exists (select 1 from battle bd where bd.battle_id = bp.battle_id and bd.boat_battle_side is not null and (bd.boat_battle_side = 'defender') = (bp.side = 0)))",
  },
  {
    name: "a player's appearances (elixir_coverage)",
    re: /min\(bp\.battle_time\) as first_seen, max\(bp\.battle_time\) as last_seen\s+from battle_participant bp\s+where/,
    old: "min(b.battle_time) as first_seen, max(b.battle_time) as last_seen from battle_participant bp join battle b on b.battle_id = bp.battle_id where",
  },
  {
    name: "the ladder's floor and last arena (controls)",
    re: /^\s*with l as \(\s*select count\(\*\)::int as ladder_battles,[\s\S]*?from battle_participant bp\s+where ([\s\S]*?)\)\s+select l\.ladder_battles[\s\S]*$/,
    old: `select count(*)::int as ladder_battles,
            count(*) filter (where bp.outcome = 'loss' and bp.trophy_change is null)::int as on_floor_losses,
            min(bp.starting_trophies) filter (where bp.outcome = 'loss' and bp.trophy_change is null) as floor_from_losses,
            min(bp.starting_trophies + coalesce(bp.trophy_change, 0)) as lowest,
            max(bp.starting_trophies + coalesce(bp.trophy_change, 0)) as highest,
            (array_agg(b.arena order by bp.battle_time desc))[1] as last_arena,
            (array_agg(b.arena_id order by bp.battle_time desc))[1] as last_arena_id
     from battle_participant bp join battle b on b.battle_id = bp.battle_id
     where $1`,
  },
];

test("every fix answers what the statement it replaced answered", async () => {
  // Run last: `ran` holds every statement the reads above made.
  assert.ok(ran.length > 0, "the budget tests ran first");
  for (const o of OLD) {
    let compared = 0;
    for (const s of ran) {
      if (!o.re.test(s.text)) continue;
      const old = s.text.replace(o.re, (...m) =>
        o.old.replace("$1", () => m[1]),
      );
      assert.notEqual(old, s.text, o.name);
      const [now, then] = [
        await seed.db.query(s.text, s.values),
        await seed.db.query(old, s.values),
      ];
      // As sets of rows: rows tied on a statement's order may come back
      // in either order from either plan.
      const rows = (r) => r.rows.map((x) => JSON.stringify(x)).sort();
      assert.deepEqual(
        rows(now),
        rows(then),
        `${o.name}: ${s.text.slice(0, 200)}`,
      );
      compared += 1;
    }
    assert.ok(compared > 0, `${o.name}: no statement ran to compare`);
  }
});

/**
 * A cold Awards (its snapshot gone, no refresh) right after the clan's
 * evaluation judges from that evaluation's participation read: none of
 * the participation tool's statements, a few hundred buffers where it
 * read about 21,000 alone.
 */
test("a cold Awards judges from the participation the clan's evaluation read", async () => {
  const base = `/api/clan/clans/${seed.clanTag.slice(1)}`;
  await read(
    "/manage (evaluated)",
    `${base}/manage`,
    { query: { refresh: "1" } },
    {
      statements: 62,
      buffers: 30000,
    },
  );
  await seed.db.query("delete from clan_state where pk = $1", [
    `awards_snapshot#${seed.clanTag}`,
  ]);
  const cold = await read(
    "/awards (cold)",
    `${base}/awards`,
    {},
    // 1000 to 400 buffers (2026-11-14): 264 here.
    { statements: 30, buffers: 400 },
  );
  assert.equal(cold.body.cached, false, "Awards evaluated");
  assert.ok(
    !cold.seen.some((s) =>
      /from \(select distinct unnest\(\$1::text\[\]\) as player_tag\) t/.test(
        s.text,
      ),
    ),
    "no participation read",
  );
});

/**
 * The member drill-down's slice of clans_participation is the tool's own
 * answer for that member: the window, the war weeks and the member's row,
 * for every member of the clan and a player who is in none of it. Only
 * the read's instant (`as_of`, the current week's `covers.to`) differs.
 */
test("a member's part of the participation is the tool's answer for that member", async () => {
  const account = {
    accountId: seed.accountId,
    kind: "person",
    role: "member",
    timezone: null,
  };
  const reader = makeRecordReader({
    db: seed.db,
    account,
    registry: makeRegistry(),
    surface: "web",
  });
  const r = await reader("clans_participation", {
    clan_tag: seed.clanTag,
    weeks: 4,
  });
  assert.ok(!r.isError, JSON.stringify(r.body));
  const instant = (weeks) =>
    weeks.map((w) =>
      w.covers ? { ...w, covers: { ...w.covers, to: null } } : w,
    );
  const tags = [...r.body.members.map((m) => m.player_tag), "#0GRJCUV"];
  for (const tag of tags) {
    const mine = await memberParticipation(
      seed.db,
      account,
      seed.clanTag,
      tag,
      4,
    );
    const row = r.body.members.find((m) => m.player_tag === tag);
    assert.deepEqual(
      {
        clan_tag: mine.clan_tag,
        weeks: instant(mine.weeks),
        war_weeks: mine.war_weeks,
        members: mine.members,
      },
      {
        clan_tag: r.body.clan_tag,
        weeks: instant(r.body.weeks),
        war_weeks: r.body.war_weeks,
        members: row
          ? [
              {
                player_tag: row.player_tag,
                joined_observed_at: row.joined_observed_at,
                last_battle_time_in_clan: row.last_battle_time_in_clan,
                war_decks: row.war_decks,
                war_points: row.war_points,
              },
            ]
          : [],
      },
      tag,
    );
    assert.ok(Number.isFinite(Date.parse(mine.meta.as_of)));
  }
  assert.ok(r.body.members.length >= 10, "a full clan");
});
