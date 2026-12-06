/** A player's year recap as its page reads it and as a shared link
 *  carries it (0325, 2026-12-06): the names and art the page draws, the
 *  recap share kind, the public projection, the link preview and the
 *  share picture. Jamie, 2026-12-06: "we're fine sharing all this...
 *  It's the intention." So no consent gate, and every game fact goes. */
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createSession } from "@elixir-mcp/auth";
import { playerRecapFacts } from "@elixir-mcp/record/year-recap";
import { publicClanRecap, publicRecap } from "@elixir-mcp/sharing";
import { PRIVATE } from "@elixir-mcp/sharing/projection";
import { scratchDb } from "../../../packages/ingest/test/helpers.mjs";
import {
  postFixture,
  AUTHOR_TAG,
  READER_TAG,
  STRANGER_TAG,
} from "../../../packages/posts/test/fixture.mjs";
import { makeHandler } from "../src/handler.mjs";
import { drawItem } from "../src/share-image.mjs";
import { fontMetrics } from "../src/font-metrics.mjs";
import { shareSources } from "../src/share-files.mjs";

const DAY = 86_400_000;
const DECK = [
  26000000, 26000001, 26000002, 26000003, 26000004, 26000005, 26000006,
  26000007,
];
const ICON =
  "https://api-assets.clashroyale.com/playerbadges/512/AbC_dEf-123.png";

/** A full year: every section the recap holds. */
function fullYear() {
  const battles = [];
  for (let d = 0; d < 150; d += 1)
    for (let i = 0; i < 2; i += 1)
      battles.push({
        battle_time: new Date(
          Date.parse("2026-01-05T18:00:00Z") + d * 2 * DAY + i * 600_000,
        ).toISOString(),
        type: "PvP",
        deck_hash: "d1",
        event_tag: null,
      });
  for (let w = 0; w < 15; w += 1)
    battles.push({
      battle_time: new Date(
        Date.parse("2026-01-06T18:00:00Z") + w * 7 * DAY,
      ).toISOString(),
      type: "riverRacePvP",
      deck_hash: "d1",
      event_tag: null,
    });
  const snap = (date, extra = {}) => ({
    snapshot_date: date,
    read_from: `${date}T12:00:00Z`,
    read_to: `${date}T12:00:00Z`,
    trophies: 7000,
    best_trophies: 7500,
    wins: 1000,
    three_crown_wins: 400,
    collection_level: 50,
    total_donations: 5000,
    ...extra,
  });
  return playerRecapFacts({
    year: 2026,
    battles,
    snapshots: [
      snap("2026-01-05"),
      snap("2026-12-01", {
        trophies: 8100,
        best_trophies: 8200,
        wins: 1250,
        three_crown_wins: 480,
        collection_level: 62,
        total_donations: 6400,
      }),
    ],
    events: [
      { event_type: "card_leveled", at: "2026-03-01T00:00:00Z", card_id: 1 },
      {
        event_type: "badge_earned",
        at: "2026-08-01T00:00:00Z",
        badge_name: "Classic12Wins",
        level: 1,
      },
      {
        event_type: "arena_changed",
        at: "2026-07-02T00:00:00Z",
        arena_from: 54000020,
        arena_to: 54000021,
        arena_to_name: "Arena 21",
      },
    ],
    badges: [
      { name: "Classic12Wins", level: 1, max_level: 8, progress: 3 },
      { name: "MasteryHogRider", level: 5 },
    ],
    polSeasons: [
      { season_month: "2026-05", league: 7, trophies: 1800, rank: 4000 },
    ],
    progress: [
      {
        mode: "2v2League",
        first_day: "2026-02-01",
        first_trophies: 100,
        max_trophies: 900,
        best_trophies: 900,
      },
    ],
    warWeeks: { weeks: 15, decks_used: 60, first_week: "2026-01-12T10:00:00Z" },
    decks: new Map([
      ["d1", { card_ids: DECK, archetype_label: "Hog Rider cycle" }],
    ]),
  });
}

/** Every key at every depth of `value`. */
const keysOf = (value) =>
  Array.isArray(value)
    ? value.flatMap(keysOf)
    : value && typeof value === "object"
      ? Object.entries(value).flatMap(([k, v]) => [k, ...keysOf(v)])
      : [];

let ctx, handler, token;
const FACTS = fullYear();
const call = (method, path, { query, body, cookie = true } = {}) =>
  handler({
    method,
    path,
    queryStringParameters: query ?? {},
    headers: {
      "x-elixir-client": "web",
      ...(cookie ? { cookie: `__Host-elixir_session=${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const share = (body, opts) =>
  call("POST", "/api/me/item-shares", { body, ...opts });
const RECAP = {
  source: "recap",
  subject: { kind: "player", tag: AUTHOR_TAG },
  year: 2026,
};

before(async () => {
  ctx = await scratchDb("year_recap_share");
  const people = await postFixture(ctx.db, "year-recap-share");
  ({ token } = await createSession(ctx.db, {
    secret: "test",
    accountId: people.reader,
    emailHash: "year-recap-share-reader",
  }));
  handler = makeHandler({
    databaseUrl: ctx.url,
    secret: "test",
    siteShell: async () =>
      '<html><head><title>Elixir</title><meta name="robots" content="noindex"></head><body><div id="root"></div></body></html>',
  });
  await ctx.db.query(
    "insert into year_recap(subject_kind,subject_tag,year,version,facts) values ('player',$1,2026,1,$2)",
    [AUTHOR_TAG, FACTS],
  );
  await ctx.db.query(
    `insert into card(card_id,name,kind,in_catalog)
     select id, 'Card ' || id, 'card', true from unnest($1::int[]) as id`,
    [DECK],
  );
  await ctx.db.query(
    "insert into card(card_id,name,kind,in_catalog) values (26000021,'Hog Rider','card',true) on conflict do nothing",
  );
  await ctx.db.query(
    "insert into badge_art(name,level,icon_url,first_seen_at,observed_at) values ('Classic12Wins',1,$1,now(),now())",
    [ICON],
  );
});
after(async () => ctx?.drop());

test("no recap fact trips the public projection's private filter", () => {
  // The full year holds every section; a key the filter matched would be
  // dropped from the shared link without a word.
  const hit = keysOf(FACTS).filter((k) => PRIVATE.test(k));
  assert.deepEqual(hit, []);
  for (const part of ["activity", "modes", "badges", "cards", "giving"])
    assert.ok(FACTS[part], part);
  const projected = publicRecap({
    player_tag: AUTHOR_TAG,
    name: "Writer",
    year: 2026,
    facts: FACTS,
  });
  assert.deepEqual(projected.recap, FACTS);
  assert.equal(projected.id, `yr_player_${AUTHOR_TAG.slice(1)}_2026`);
  assert.deepEqual(projected.subjects, [
    { kind: "player", tag: AUTHOR_TAG, name: "Writer" },
  ]);
});

test("the page's read names the cards and the badges' mirrored art", async () => {
  const r = await call("GET", "/api/player/year", {
    query: { tag: AUTHOR_TAG },
  });
  assert.equal(r.statusCode, 200, r.body);
  const body = JSON.parse(r.body);
  assert.equal(body.name, "<b>Writer</b> & Friend");
  assert.deepEqual(body.facts, FACTS);
  assert.deepEqual(
    body.cards.map((c) => c.id),
    DECK,
  );
  assert.equal(body.cards[0].name, "Card 26000000");
  assert.deepEqual(body.badge_art, [
    { name: "Classic12Wins", level: 1, art: "/assets/badges/AbC_dEf-123.png" },
  ]);
  assert.deepEqual(body.mastery_cards, [
    { badge: "MasteryHogRider", card_id: 26000021 },
  ]);
});

test("the player page says which year has a recap", async () => {
  const read = async (tag) =>
    JSON.parse((await call("GET", "/api/player", { query: { tag } })).body);
  assert.equal((await read(AUTHOR_TAG)).year_recap, 2026);
  assert.equal((await read(STRANGER_TAG)).year_recap, null);
});

test("a recap share: a person, a recap that exists, one stable link", async () => {
  assert.equal((await share(RECAP, { cookie: false })).statusCode, 401);
  for (const bad of [
    { ...RECAP, subject: { kind: "player", tag: STRANGER_TAG } },
    { ...RECAP, subject: { kind: "clan", tag: AUTHOR_TAG } },
    { ...RECAP, subject: { kind: "player", tag: "not a tag" } },
    { ...RECAP, year: 2025 },
    { ...RECAP, year: "2026.5" },
  ])
    assert.equal((await share(bad)).statusCode, 404, JSON.stringify(bad));
  const a = await share(RECAP);
  assert.equal(a.statusCode, 200, a.body);
  const b = await share({
    ...RECAP,
    subject: { kind: "player", tag: "0pgq2uyl" },
  });
  assert.equal(JSON.parse(b.body).url, JSON.parse(a.body).url);
  const {
    rows: [row],
  } = await ctx.db.query(
    "select item_id, item_kind, source, subject_kind, subject_tag, anchor_at from timeline_share where source = 'recap'",
  );
  assert.deepEqual(
    { ...row, anchor_at: row.anchor_at.toISOString() },
    {
      item_id: `yr_player_${AUTHOR_TAG.slice(1)}_2026`,
      item_kind: "year_recap",
      source: "recap",
      subject_kind: "player",
      subject_tag: AUTHOR_TAG,
      anchor_at: "2026-01-01T00:00:00.000Z",
    },
  );
});

test("the shared link carries the game facts and the game name, and nothing else", async () => {
  const { url } = JSON.parse((await share(RECAP)).body);
  const id = url.split("/").at(-1);
  const r = await call("GET", `/api/public/shared-items/${id}`, {
    cookie: false,
  });
  assert.equal(r.statusCode, 200, r.body);
  const body = JSON.parse(r.body);
  assert.deepEqual(Object.keys(body.item).sort(), [
    "badge_art",
    "cards",
    "id",
    "kind",
    "mastery_cards",
    "recap",
    "subject_tag",
    "subjects",
    "year",
  ]);
  assert.equal(body.item.kind, "year_recap");
  assert.deepEqual(body.item.recap, FACTS);
  assert.deepEqual(body.item.subjects, [
    { kind: "player", tag: AUTHOR_TAG, name: "<b>Writer</b> & Friend" },
  ]);
  assert.equal(body.member_url, `/home/player/${AUTHOR_TAG.slice(1)}/2026`);
  const text = JSON.stringify(body);
  for (const banned of ["email", "example.test", "account", "nickname"])
    assert.equal(text.includes(banned), false, banned);

  // The page's link preview: the name and the headline counts.
  const page = await call("GET", `/share/${id}`, { cookie: false });
  assert.equal(page.statusCode, 200, page.body);
  // The name is the game's, escaped as the page writes any text.
  assert.match(
    page.body,
    /<title>&lt;b&gt;Writer&lt;\/b&gt; &amp; Friend's 2026 in Elixir - Elixir<\/title>/,
  );
  assert.match(page.body, /2026 in Clash Royale: 315 battles/);
  assert.match(page.body, new RegExp(`/share/${id}\\.png`));

  // A recap gone (unserved version) is a gone link.
  await ctx.db.query("update year_recap set version = 99");
  const gone = await call("GET", `/api/public/shared-items/${id}`, {
    cookie: false,
  });
  assert.equal(gone.statusCode, 404);
  await ctx.db.query("update year_recap set version = 1");
});

test("the share picture: name, the year, headline counts, the deck's art, the mark", async () => {
  const sources = shareSources();
  const metric = async (k) => fontMetrics(await readFile(sources[k]));
  const f = {
    regular: await metric("interRegular"),
    bold: await metric("interBold"),
    clash: await metric("clash"),
    art: new Map(DECK.map((id) => [`${id}:base`, "AAAA"])),
  };
  const item = publicRecap({
    player_tag: AUTHOR_TAG,
    name: "Writer",
    year: 2026,
    facts: FACTS,
    cards: DECK.map((id) => ({ id, name: `Card ${id}` })),
  });
  const svg = drawItem(
    {
      item,
      url: "https://elixir.poapkings.com/share/abcdefghijklmnopqrstuvwx",
    },
    f,
  );
  assert.match(svg, /width="1200" height="630"/);
  assert.match(svg, />Writer</);
  assert.match(svg, />2026 in Elixir</);
  assert.match(svg, />315</);
  assert.match(svg, />battles</);
  assert.match(svg, />8,200</);
  assert.match(svg, />cards donated</);
  assert.match(svg, />Elixir</);
  assert.match(svg, /Since January 5, 2026 · elixir\.poapkings\.com/);
  // Every deck card's art, as the mirror holds it: unaltered.
  assert.equal(svg.match(/href="data:image\/png;base64,AAAA"/g)?.length, 8);
  for (const banned of ["rank", "better than", "percent"])
    assert.equal(svg.includes(banned), false, banned);
});

// ------------------------------------------------------ a clan's year

const CLAN = "#0GQ2YRL"; // invented
const GONE = "#0VJ8LQ"; // invented: left after the night's run
const CLAN_FACTS = {
  year: 2026,
  clan_tag: CLAN,
  war: {
    weeks: 6,
    first_places: 5,
    colosseum_weeks: 1,
    colosseum_first_places: 1,
    strip: [
      { day: "2026-10-05", place: 1 },
      { day: "2026-10-12", place: 2 },
      { day: "2026-10-19", place: 1 },
      { day: "2026-10-26", place: 1, colosseum: true },
      { day: "2026-11-02", place: 1 },
      { day: "2026-11-09", place: 1 },
    ],
    trophies: { from: 140, to: 400 },
    since: "2026-09-29",
  },
  growth: {
    since: "2026-10-01",
    days: 60,
    members: { from: 29, to: 50, full_from: "2026-11-20" },
    score: { from: 60000, to: 104000, best: 104000, best_day: "2026-11-30" },
    required_trophies: {
      from: 5000,
      to: 7000,
      changes: [{ day: "2026-11-01", from: 5000, to: 7000 }],
    },
    donations_per_week: { from: 2000, to: 6400 },
  },
  members_now: 2,
  lines: [
    {
      player_tag: AUTHOR_TAG,
      rung: "climb",
      group: "climbs",
      value: 1200,
      from: 6000,
      to: 7200,
    },
    { player_tag: READER_TAG, rung: "all_year", group: "all_year" },
    { player_tag: GONE, rung: "since", group: "since", day: "2026-05-01" },
  ],
  roster: {
    joined: { count: 1, players: [GONE] },
    joins_since: "2026-10-08",
    promotions: [{ player_tag: READER_TAG, role: "elder", month: "2026-11" }],
    moved_on: 4,
  },
  war_cards: {
    decks: 40,
    cards: [{ card_id: DECK[0], decks: 30 }],
    members: 12,
    of: 50,
    since: "2026-09-29",
  },
  awards: [
    {
      player_tag: AUTHOR_TAG,
      award: "War Champ",
      season_id: 141,
      place: 1,
      day: "2026-11-03",
    },
    { player_tag: GONE, award: "Iron King", season_id: 141, day: "2026-11-03" },
  ],
};
const CLAN_RECAP = {
  source: "recap",
  subject: { kind: "clan", tag: CLAN },
  year: 2026,
};

async function seedClan() {
  const { db } = ctx;
  if (
    (await db.query("select 1 from clan where clan_tag = $1", [CLAN])).rows
      .length
  )
    return;
  await db.query(
    "insert into clan(clan_tag,name) values ($1,'Invented Clan')",
    [CLAN],
  );
  await db.query(
    "insert into player(player_tag,name) values ($1,'Gone Player')",
    [GONE],
  );
  for (const [tag, left] of [
    [AUTHOR_TAG, null],
    [READER_TAG, null],
    [GONE, "2026-12-05T00:00:00Z"],
  ])
    await db.query(
      "insert into clan_membership(clan_tag,player_tag,joined_observed_at,left_observed_at,baseline) values ($1,$2,'2026-05-01T00:00:00Z',$3,true)",
      [CLAN, tag, left],
    );
  await db.query(
    "insert into year_recap(subject_kind,subject_tag,year,version,facts) values ('clan',$1,2026,1,$2)",
    [CLAN, CLAN_FACTS],
  );
}

test("no clan recap fact trips the private filter", () => {
  assert.deepEqual(
    keysOf(CLAN_FACTS).filter((k) => PRIVATE.test(k)),
    [],
  );
});

test("a clan recap share: the clan's facts, its current members by game name, never your part", async () => {
  await seedClan();
  const mine = await call("GET", "/api/clan/year", { query: { tag: CLAN } });
  assert.equal(mine.statusCode, 200, mine.body);
  assert.equal(JSON.parse(mine.body).your_part.player_tag, READER_TAG);

  const a = await share(CLAN_RECAP);
  assert.equal(a.statusCode, 200, a.body);
  const { url } = JSON.parse(a.body);
  const id = url.split("/").at(-1);
  const {
    rows: [row],
  } = await ctx.db.query(
    "select item_id, subject_kind, subject_tag from timeline_share where subject_kind = 'clan'",
  );
  assert.deepEqual(row, {
    item_id: `yr_clan_${CLAN.slice(1)}_2026`,
    subject_kind: "clan",
    subject_tag: CLAN,
  });
  const r = await call("GET", `/api/public/shared-items/${id}`, {
    cookie: false,
  });
  assert.equal(r.statusCode, 200, r.body);
  const body = JSON.parse(r.body);
  assert.equal(body.item.subject_kind, "clan");
  assert.deepEqual(body.item.subjects, [
    { kind: "clan", tag: CLAN, name: "Invented Clan" },
  ]);
  assert.deepEqual(
    body.item.recap.lines.map((l) => l.player_tag).sort(),
    [AUTHOR_TAG, READER_TAG].sort(),
  );
  assert.deepEqual(
    body.item.players.map((p) => p.tag).sort(),
    [AUTHOR_TAG, READER_TAG].sort(),
  );
  assert.deepEqual(
    body.item.recap.awards.map((x) => x.player_tag),
    [AUTHOR_TAG],
  );
  assert.equal(body.item.recap.roster.moved_on, 4);
  assert.equal(body.member_url, `/clan/${CLAN.slice(1)}/2026`);
  const text = JSON.stringify(body);
  for (const banned of [
    GONE,
    "Gone Player",
    "your_part",
    "email",
    "example.test",
    "nickname",
  ])
    assert.equal(text.includes(banned), false, banned);

  const page = await call("GET", `/share/${id}`, { cookie: false });
  assert.equal(page.statusCode, 200, page.body);
  assert.match(
    page.body,
    /<title>Invented Clan's 2026 in Elixir - Elixir<\/title>/,
  );
  assert.match(
    page.body,
    /The clan's 2026 in Clash Royale: 5 of 6 war weeks in first place/,
  );
});

test("the clan share picture: name, the year, headline facts, the war strip, the mark", async () => {
  const sources = shareSources();
  const metric = async (k) => fontMetrics(await readFile(sources[k]));
  const f = {
    regular: await metric("interRegular"),
    bold: await metric("interBold"),
    clash: await metric("clash"),
    art: new Map(),
  };
  const item = publicClanRecap({
    clan_tag: CLAN,
    name: "Invented Clan",
    year: 2026,
    facts: { ...CLAN_FACTS, lines: [], awards: [] },
  });
  const svg = drawItem(
    {
      item,
      url: "https://elixir.poapkings.com/share/abcdefghijklmnopqrstuvwx",
    },
    f,
  );
  assert.match(svg, /width="1200" height="630"/);
  assert.match(svg, />Invented Clan</);
  assert.match(svg, />Elixir · 2026</);
  assert.match(svg, />5 of 6</);
  assert.match(svg, />members now</);
  assert.match(svg, />104,000</);
  assert.match(svg, />6,400</);
  // The strip in the war mode's pink and the accent's lavender, said in
  // words; gold is the brand's alone.
  assert.match(svg, /pink is a River Race/);
  assert.match(svg, /lavender a Colosseum/);
  assert.match(svg, /stroke="#f472b6"/);
  assert.equal(/<rect[^>]*fill="#f5c84c"/.test(svg), false);
  assert.match(svg, /Since September 29, 2026 · elixir\.poapkings\.com/);
  for (const banned of ["rank", "better than", "percent", AUTHOR_TAG])
    assert.equal(svg.includes(banned), false, banned);
});
