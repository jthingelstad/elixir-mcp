import test from "node:test";
import assert from "node:assert/strict";
import { ATTESTED_FACT_TYPES } from "@elixir-mcp/contracts";
import {
  PRIVATE,
  publicClanRecap,
  publicItem,
  publicRecap,
  shareableItem,
} from "../src/projection.mjs";

const ID = "tl_0123456789abcdef0123";
const TAG = "#0QU8VGV";
const AT = "2026-11-17T12:00:00.000Z";
const moment = (extra = {}) => ({
  id: ID,
  kind: "badge_earned",
  section: "player",
  visibility: "public",
  at: AT,
  text: "A badge was earned",
  subject_tag: TAG,
  subjects: [{ kind: "player", tag: TAG, name: "<script>Ada</script>" }],
  facts: {
    player_tag: TAG,
    name: "<script>Ada</script>",
    badge: "Wins",
    badge_label: "Wins",
    level: 5,
  },
  ...extra,
});

test("public projection preserves canonical facts and names without serializing the member response", () => {
  const input = moment({
    account_id: "private-account",
    nickname: "private-name",
    groups: ["friends"],
    offer_follow: true,
    evidence: { private: true },
    battle_url: "/battle/another-item",
    cheers: { mine: "well_played", count: 7 },
    comments: { latest: [{ text: "private-comment" }] },
    facts: {
      ...moment().facts,
      unregistered: "private-value",
      nickname: "private-name",
    },
  });
  const before = structuredClone(input);
  const out = publicItem(input);
  assert.deepEqual(out, {
    id: ID,
    kind: "badge_earned",
    section: "player",
    at: AT,
    text: "A badge was earned",
    subject_tag: TAG,
    subjects: [{ kind: "player", tag: TAG, name: "<script>Ada</script>" }],
    facts: moment().facts,
  });
  assert.deepEqual(
    input,
    before,
    "projection does not mutate its canonical input",
  );
  assert.ok(!JSON.stringify(out).includes("private-"));
});

test("unknown and inherited kind names fail closed, as do invalid item identities and nonpublic game facts", () => {
  for (const kind of [
    "new_future_kind",
    "toString",
    "constructor",
    "__proto__",
  ])
    assert.equal(publicItem(moment({ kind })), null, kind);
  for (const id of [null, "", "tl_123", ID.toUpperCase(), `${ID}?x=1`])
    assert.equal(shareableItem(moment({ id })), false, String(id));
  for (const visibility of [undefined, "clan", "leaders", "player"])
    assert.equal(publicItem(moment({ visibility })), null, String(visibility));
});

test("account and attested sections never become public through a special item branch", () => {
  for (const section of ["account", "attested"])
    for (const extra of [
      {},
      { kind: "post", post: { text: "private" } },
      { kind: "battle", battle: { id: "one" } },
    ])
      assert.equal(
        publicItem(moment({ section, ...extra })),
        null,
        `${section}/${extra.kind ?? "badge"}`,
      );
});

test("every attested fact kind stays private even without a trustworthy section label", () => {
  for (const kind of Object.keys(ATTESTED_FACT_TYPES))
    for (const section of [undefined, "attested", "clan", "player"])
      assert.equal(
        publicItem(moment({ kind, section })),
        null,
        `${kind}/${section}`,
      );
});

test("account kinds stay private independent of section, and legacy highlights require post authorization", () => {
  for (const kind of [
    "account",
    "account_feedback_responded",
    "account_new_future_kind",
    "battle_highlight",
  ])
    for (const section of [undefined, "player", "battles", "people"])
      assert.equal(
        publicItem(moment({ kind, section })),
        null,
        `${kind}/${section}`,
      );
});

test("Date values remain ISO instants at every projected depth", () => {
  const out = publicItem(
    moment({
      kind: "battle_session",
      at: new Date(AT),
      observed_at: new Date(AT),
      facts: {
        player_tag: TAG,
        name: "Ada",
        started_at: new Date(AT),
        ended_at: new Date(AT),
        by_mode: { ranked: { at: new Date(AT), won: 2 } },
      },
    }),
  );
  assert.equal(out.at, AT);
  assert.equal(out.observed_at, AT);
  assert.equal(out.facts.started_at, AT);
  assert.equal(out.facts.by_mode.ranked.at, AT);
});

test("a shared session keeps its public result strip and score facts", () => {
  const spark = [
    { r: "w", m: 3 },
    { r: "l", m: 1 },
  ];
  const scores = { best: { crowns: 3, against: 0 }, three: 1, overtime: 0 };
  const out = publicItem(moment({ kind: "battle_session", spark, scores }));
  assert.deepEqual(out.spark, spark);
  assert.deepEqual(out.scores, scores);
});

test("a public post keeps its writing, attachments and public author, without reader flags or browsing links", () => {
  const cards = [{ id: 26000000, name: "Knight", elixir_cost: 3 }];
  const post = {
    id: "42",
    text: "Three crowns",
    question: true,
    author: {
      account_id: "private-account",
      player_tag: TAG,
      name: "Ada",
      nickname: "private-name",
    },
    deck: {
      label: "A deck",
      cards,
      copy_link: "https://link.clashroyale.com/deck/en?deck=26000000",
    },
    cards,
    battle: {
      battle_id: "one",
      crowns: 3,
      crowns_against: 1,
      outcome: "win",
      url: "/battle/one",
    },
    versus: {
      mine: { label: "A deck", cards },
      theirs: { label: "Another deck", cards },
    },
    mine: true,
    can_edit: true,
    share_url: "private-link",
  };
  const input = moment({ kind: "post", post });
  const out = publicItem(input);
  assert.deepEqual(out.post.author, { player_tag: TAG, name: "Ada" });
  assert.deepEqual(
    out.post.versus,
    post.versus,
    "mine here is a public deck, not the reader's ownership flag",
  );
  assert.equal(out.post.text, "Three crowns");
  assert.deepEqual(out.post.deck, post.deck);
  assert.deepEqual(out.post.cards, cards);
  assert.equal(out.post.question, true);
  for (const key of ["id", "mine", "can_edit", "share_url"])
    assert.ok(!(key in out.post), key);
  assert.ok(!("url" in out.post.battle));
  assert.equal(input.post.battle.url, "/battle/one");
  assert.ok(!JSON.stringify(out).includes("private-"));
  for (const status of ["hidden", "removed", "deleted"])
    assert.equal(publicItem({ ...input, post: { ...post, status } }), null);
});

test("public battle data keeps exactly one battle, without history, images, account controls or a bare record link", () => {
  const battle = {
    id: "one",
    battle_time: new Date(AT),
    url: "/battle/one",
    image: "/battle/one.png",
    mode_group: "ranked",
  };
  const input = moment({
    kind: "battle",
    battle,
    sides: [
      { players: [{ player_tag: TAG, name: "Ada", nickname: "private-name" }] },
    ],
    games: [],
    score: { left: 3, right: 1, unit: "crowns" },
    meetings: [{ id: "another" }],
    around: [{ id: "more" }],
  });
  const out = publicItem(input);
  assert.equal(out.battle.id, "one");
  assert.equal(out.battle.battle_time, AT);
  assert.deepEqual(out.score, { left: 3, right: 1, unit: "crowns" });
  assert.deepEqual(out.sides, [
    { players: [{ player_tag: TAG, name: "Ada" }] },
  ]);
  for (const key of ["meetings", "around"]) assert.ok(!(key in out));
  for (const key of ["url", "image"]) assert.ok(!(key in out.battle));
  assert.equal(input.battle.url, "/battle/one");
});

test("earned public Stamps contain no exact progress, place, account pointer or private alias", () => {
  const out = publicItem(
    moment({
      kind: "stamp_earned",
      section: "people",
      facts: {
        account_id: "private-account",
        account_name: "private-alias",
        latitude: 1,
        longitude: 2,
        stamps: [
          {
            id: "on_the_map",
            name: "On the Map",
            level: 1,
            icon: "map",
            progress: 7,
            location: "private-place",
          },
        ],
      },
    }),
  );
  assert.deepEqual(out.facts, {
    stamps: [{ id: "on_the_map", name: "On the Map", level: 1, icon: "map" }],
  });
  assert.ok(!JSON.stringify(out).includes("private-"));
  assert.equal(
    publicItem(moment({ kind: "future_people_kind", section: "people" })),
    null,
  );
});

test("a recap's public projection: its facts, the game name, the art it names, and nothing more", () => {
  const facts = {
    since: { battles: "2026-03-03T18:00:00.000Z", reads: "2026-03-03" },
    recorded_days: 40,
    activity: { battles: 80, since: "2026-03-03T18:00:00.000Z" },
  };
  const out = publicRecap({
    player_tag: TAG,
    name: "Ada",
    year: 2026,
    facts,
    computed_at: "2026-12-06T06:35:00.000Z",
    email: "someone@example.test",
    cards: [{ id: 26000000, name: "Knight", level: 14, owner: "x" }],
    badge_art: [{ name: "Classic12Wins", level: 1, art: "/a.png", x: 1 }],
    mastery_cards: [{ badge: "MasteryKnight", card_id: 26000000, y: 2 }],
  });
  assert.deepEqual(out, {
    id: "yr_player_0QU8VGV_2026",
    kind: "year_recap",
    year: 2026,
    subject_tag: TAG,
    subjects: [{ kind: "player", tag: TAG, name: "Ada" }],
    recap: facts,
    cards: [{ id: 26000000, name: "Knight" }],
    badge_art: [{ name: "Classic12Wins", level: 1, art: "/a.png" }],
    mastery_cards: [{ badge: "MasteryKnight", card_id: 26000000 }],
  });
  // Frozen (the year's freeze): a flag, never the stamp.
  const final = publicRecap({
    player_tag: TAG,
    year: 2026,
    facts,
    frozen_at: "2027-01-01T10:00:00.000Z",
  });
  assert.equal(final.final, true);
  assert.equal(JSON.stringify(final).includes("2027-01-01"), false);
  assert.equal(publicRecap({ player_tag: TAG, year: 2026 }), null);
  assert.equal(publicRecap({ player_tag: "nope", year: 2026, facts }), null);
  // The filter a recap key must never match (services/web-api's
  // year-recap-share test walks a full year's keys against it).
  assert.equal(PRIVATE.test("holds"), true);
  assert.equal(PRIVATE.test("battles"), false);
});

test("a clan recap's public projection: the clan's facts, members by game name, never your part", () => {
  const CLAN = "#0GQ2YRL";
  const facts = {
    year: 2026,
    clan_tag: CLAN,
    war: { weeks: 40, first_places: 39, since: "2026-02-10" },
    lines: [{ player_tag: TAG, rung: "all_year", group: "all_year" }],
    roster: { joined: { count: 0, players: [] }, promotions: [], moved_on: 3 },
    awards: [{ player_tag: TAG, award: "War Champ", day: "2026-04-07" }],
    your_part: { war_decks: 120 },
    hold_until: "2026-12-30",
    note: "a leader's note",
  };
  const out = publicClanRecap({
    clan_tag: CLAN,
    name: "Invented Clan",
    badge_id: 16000000,
    year: 2026,
    facts,
    your_part: { war_decks: 120 },
    players: [{ tag: TAG, name: "Ada", nickname: "Ace" }],
    cards: [{ id: 26000000, name: "Knight", level: 14 }],
  });
  assert.equal(out.id, "yr_clan_0GQ2YRL_2026");
  assert.equal(out.kind, "year_recap");
  assert.equal(out.subject_kind, "clan");
  assert.deepEqual(out.subjects, [
    { kind: "clan", tag: CLAN, name: "Invented Clan", badge_id: 16000000 },
  ]);
  assert.deepEqual(out.players, [{ tag: TAG, name: "Ada" }]);
  assert.deepEqual(out.cards, [{ id: 26000000, name: "Knight" }]);
  assert.equal(out.your_part, undefined);
  assert.equal(out.recap.your_part, undefined);
  assert.equal(out.recap.hold_until, undefined);
  assert.equal(out.recap.note, undefined);
  assert.deepEqual(out.recap.lines, facts.lines);
  assert.deepEqual(out.recap.awards, facts.awards);
  assert.equal(JSON.stringify(out).includes("Ace"), false);
  assert.equal(out.final, undefined, "not final before the freeze");
  assert.equal(
    publicClanRecap({ clan_tag: CLAN, year: 2026, facts, frozen_at: "x" })
      .final,
    true,
  );
  assert.equal(publicClanRecap({ clan_tag: CLAN, year: 2026 }), null);
});
