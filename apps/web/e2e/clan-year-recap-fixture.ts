/** A clan's year recap as `GET /api/clan/year` answers it
 *  (services/web-api/src/year-recap-view.mjs), for the clan's 2026 tab and
 *  its shared link. Invented clans and players only: Example Clan
 *  #0QC8RCGY, with Ada #098R2R0PUL among 50 members whose tags are made at
 *  run time. */

export const CLAN_RECAP_TAG = "#0QC8RCGY";
const ADA_TAG = "#098R2R0PUL";
const ALPHABET = "0289PYLQGRJCUV";
const FIRST_NAMES = [
  "Ari",
  "Bo",
  "Cy",
  "Dee",
  "Eli",
  "Fay",
  "Gus",
  "Hal",
  "Ivy",
  "Jo",
];

/** 49 invented members besides Ada, each with a tag over the game's
 *  alphabet and a made-up name. */
const OTHERS = Array.from({ length: 49 }, (_, i) => ({
  tag: `#0Y${ALPHABET[Math.floor(i / 14)]}${ALPHABET[i % 14]}Q`,
  name: `${FIRST_NAMES[i % 10]} ${Math.floor(i / 10) + 1}`,
}));
const PLAYERS = [{ tag: ADA_TAG, name: "Ada" }, ...OTHERS];

/** One line each, over every group the ladder files them in. */
const RUNGS = [
  {
    rung: "trophy_milestone",
    group: "climbs",
    value: 10_000,
    month: "2026-08",
  },
  { rung: "climb", group: "climbs", value: 1_400, from: 6_000, to: 7_400 },
  { rung: "every_war_week", group: "war", value: 30 },
  { rung: "war_decks", group: "war", value: 180 },
  { rung: "donated", group: "giving", value: 4_200 },
  { rung: "promoted", group: "promoted", role: "elder", month: "2026-10" },
  { rung: "all_year", group: "all_year" },
  { rung: "joined", group: "new", month: "2026-11" },
  { rung: "since", group: "since", day: "2026-03-02" },
];
const LINES = PLAYERS.map((p, i) => ({
  player_tag: p.tag,
  ...(p.tag === ADA_TAG ? RUNGS[2] : RUNGS[i % RUNGS.length]),
})).sort((a, b) => a.player_tag.localeCompare(b.player_tag));

const WEEKS = Array.from({ length: 30 }, (_, i) => {
  const d = new Date(Date.UTC(2026, 2, 2 + i * 7));
  return {
    day: d.toISOString().slice(0, 10),
    place: i % 3 === 2 ? 2 : 1,
    ...(i % 6 === 5 ? { colosseum: true } : {}),
  };
});

const DECK = [
  26000021, 26000011, 28000006, 26000064, 26000074, 28000001, 26000007,
  26000055,
];
const CARD_NAMES = [
  "Hog Rider",
  "Valkyrie",
  "Mirror",
  "Firecracker",
  "Golden Knight",
  "Arrows",
  "Witch",
  "Mega Knight",
];

const FACTS = {
  year: 2026,
  clan_tag: CLAN_RECAP_TAG,
  war: {
    weeks: WEEKS.length,
    first_places: WEEKS.filter((w) => w.place === 1).length,
    colosseum_weeks: WEEKS.filter((w) => w.colosseum).length,
    colosseum_first_places: WEEKS.filter((w) => w.colosseum && w.place === 1)
      .length,
    strip: WEEKS,
    since: "2026-03-02",
    trophies: { from: 2_400, to: 3_100 },
  },
  growth: {
    since: "2026-03-01",
    days: 280,
    members: { from: 31, to: 50, full_from: "2026-07-14" },
    score: { from: 41_000, to: 63_500, best: 64_200, best_day: "2026-11-20" },
    required_trophies: {
      from: 5_000,
      to: 7_000,
      changes: [{ day: "2026-06-01", from: 5_000, to: 7_000 }],
    },
    donations_per_week: { from: 2_100, to: 4_800 },
  },
  months: [
    {
      month: "2026-03",
      war_weeks: 5,
      first_places: 3,
      members: 34,
      milestones: [{ kind: "first_war_week", day: "2026-03-02" }],
    },
    {
      month: "2026-07",
      war_weeks: 4,
      first_places: 3,
      members: 50,
      milestones: [{ kind: "full", day: "2026-07-14", value: 50 }],
    },
    {
      month: "2026-11",
      war_weeks: 4,
      first_places: 3,
      members: 50,
      milestones: [
        { kind: "colosseum_won", day: "2026-11-02" },
        { kind: "score_passed", day: "2026-11-20", value: 60_000 },
      ],
    },
  ],
  lines: LINES,
  members_now: 50,
  roster: {
    joined: { count: 2, players: [OTHERS[7]!.tag, OTHERS[16]!.tag] },
    joins_since: "2026-10-08",
    promotions: [
      { player_tag: OTHERS[5]!.tag, role: "elder", month: "2026-10" },
    ],
    moved_on: 6,
  },
  war_cards: {
    decks: 2_140,
    cards: DECK.map((card_id, i) => ({ card_id, decks: 900 - i * 40 })),
    archetypes: [{ label: "Hog Rider cycle", decks: 400 }],
    members: 44,
    of: 50,
    since: "2026-03-02",
  },
  awards: [
    {
      player_tag: ADA_TAG,
      award: "War Champ",
      season_id: 140,
      place: 1,
      day: "2026-11-02",
    },
  ],
};

/** The whole year, read by a member (Ada), with her own part. */
export const CLAN_RECAP = {
  clan_tag: CLAN_RECAP_TAG,
  name: "Example Clan",
  badge_id: null,
  year: 2026,
  version: 1,
  computed_at: "2026-12-06T09:00:00.000Z",
  frozen_at: null,
  facts: FACTS,
  players: PLAYERS,
  cards: DECK.map((id, i) => ({ id, name: CARD_NAMES[i] })),
  your_part: {
    player_tag: ADA_TAG,
    war_weeks: 30,
    war_decks: 118,
    weeks_in_clan: 40,
    since: "2026-03-02",
    donated: 1_900,
  },
};

/** A young clan: four war weeks and nothing else the floors allow. */
export const YOUNG_CLAN_RECAP = {
  ...CLAN_RECAP,
  facts: {
    year: 2026,
    clan_tag: CLAN_RECAP_TAG,
    war: {
      weeks: 4,
      first_places: 0,
      colosseum_weeks: 0,
      colosseum_first_places: 0,
      strip: WEEKS.slice(0, 4).map(({ day }) => ({ day, place: 3 })),
      since: "2026-10-12",
    },
    members_now: 8,
  },
  players: [],
  cards: [],
  your_part: undefined,
};

/** The shared link's read of the year (publicClanRecap): no one's own
 *  part. */
export const SHARED_CLAN_RECAP_ID = "zyxwvutsrqponmlkjihgfedc";
export const SHARED_CLAN_RECAP = {
  item: {
    id: `yr_clan_${CLAN_RECAP_TAG.slice(1)}_2026`,
    kind: "year_recap",
    year: 2026,
    subject_kind: "clan",
    subject_tag: CLAN_RECAP_TAG,
    subjects: [{ kind: "clan", tag: CLAN_RECAP_TAG, name: "Example Clan" }],
    recap: FACTS,
    players: PLAYERS,
    cards: CLAN_RECAP.cards,
  },
  url: `https://elixir.poapkings.com/share/${SHARED_CLAN_RECAP_ID}`,
  member_url: `/clan/${CLAN_RECAP_TAG.slice(1)}/2026`,
};
