/** A player's year recap as `GET /api/player/year` answers it
 *  (services/web-api/src/year-recap-view.mjs), for the page and its
 *  shared link. Invented players only: Ada #00C298UC. */
import { UNTOLD_BADGES } from "@elixir-mcp/record/badge-names";
import { ADA } from "./player-fixture.ts";

/** A ranking badge, which the page never draws (UNTOLD_BADGES). */
const RANKING_BADGE = [...UNTOLD_BADGES].find((n) => n.endsWith("Top1000"));

export const RECAP_TAG = ADA.player.tag;
export const RECAP_NAME = ADA.player.name;

const DECK = [
  26000021, 26000011, 28000006, 26000064, 26000074, 28000001, 26000007,
  26000055,
];
const NAMES = [
  "Hog Rider",
  "Valkyrie",
  "Mirror",
  "Firecracker",
  "Golden Knight",
  "Arrows",
  "Witch",
  "Mega Knight",
];

/** A full year: every card the page has. */
export const FULL_RECAP = {
  player_tag: RECAP_TAG,
  name: RECAP_NAME,
  year: 2026,
  version: 1,
  computed_at: "2026-12-06T06:35:00.000Z",
  frozen_at: null,
  facts: {
    since: { battles: "2026-03-03T18:00:00.000Z", reads: "2026-03-03" },
    recorded_days: 210,
    activity: {
      battles: 1234,
      since: "2026-03-03T18:00:00.000Z",
      wins: { count: 640, from: 9000, to: 9640, since: "2026-03-03" },
      three_crown_wins: {
        count: 210,
        from: 3000,
        to: 3210,
        since: "2026-03-03",
      },
      days_played: 180,
      sessions: 260,
      biggest_session: { battles: 31, started_at: "2026-07-04T18:00:00.000Z" },
      busiest_week: { week_start: "2026-08-03T10:00:00.000Z", battles: 92 },
    },
    modes: {
      played: [
        { mode: "ladder", name: "Trophy Road", battles: 800 },
        { mode: "war", name: "Clan Wars", battles: 300 },
        { mode: "event", name: "Mirror Draft", battles: 120 },
        { mode: "casual", name: "Friendly battles" },
      ],
      trophy_road: {
        battles: 800,
        since: "2026-03-03T18:00:00.000Z",
        start_trophies: 8200,
        end_trophies: 9400,
        trophies_since: "2026-03-03",
        best_trophies: 9550,
        best_trophies_start: 8600,
        bands: [9000, 9500],
        arenas: [
          {
            arena_id: 54000021,
            name: "Arena 21",
            at: "2026-07-02T00:00:00.000Z",
          },
        ],
      },
      clan_wars: {
        battles: 300,
        since: "2026-03-05T18:00:00.000Z",
        duels: 40,
        colosseum_duels: 6,
        weeks: {
          played: 36,
          decks_used: 140,
          since: "2026-03-09T10:00:00.000Z",
        },
      },
      path_of_legends: {
        seasons: [
          {
            season_month: "2026-05",
            league: 7,
            league_name: "Ultimate Champion",
            trophies: 1800,
            rank: 4000,
          },
        ],
        best_league: 7,
        best_league_name: "Ultimate Champion",
      },
      side_modes: [
        {
          mode: "2v2League",
          name: "2v2 League",
          best_trophies: 900,
          seasons: 2,
          since: "2026-04-01",
        },
      ],
    },
    badges: {
      case: [
        { name: "Classic12Wins", level: 1, max_level: 8, progress: 3 },
        { name: RANKING_BADGE, level: 1 },
      ],
      new: {
        since: "2026-03-03",
        badges: [
          { name: "Classic12Wins", level: 1, at: "2026-08-01T00:00:00.000Z" },
        ],
      },
      mastery: {
        count: 12,
        top: [{ name: "MasteryHogRider", level: 10 }],
      },
    },
    cards: {
      deck: {
        mode: "ladder",
        mode_name: "Trophy Road",
        deck_hash: "d1",
        card_ids: DECK,
        archetype_label: "Hog Rider cycle",
        battles: 500,
        mode_battles: 800,
      },
      most_played: [{ card_id: 26000021, games: 900 }],
      leveled: { count: 30, since: "2026-03-10T00:00:00.000Z" },
      collection_level: { from: 50, to: 62, since: "2026-03-03" },
    },
    giving: { donated: 4200, from: 10000, to: 14200, since: "2026-03-03" },
  },
  cards: DECK.map((id, i) => ({ id, name: NAMES[i] })),
  badge_art: [
    {
      name: "Classic12Wins",
      level: 1,
      art: "/assets/badges/classic12wins-1.png",
    },
  ],
  mastery_cards: [{ badge: "MasteryHogRider", card_id: 26000021 }],
  disclaimer:
    "This material is unofficial and is not endorsed by Supercell. For more information see Supercell's Fan Content Policy: www.supercell.com/fan-content-policy.",
};

/** A thin year: recorded only since October, with no modes past the
 *  overview, no badges, no deck and no giving. */
export const THIN_RECAP = {
  ...FULL_RECAP,
  facts: {
    since: { battles: "2026-10-05T18:00:00.000Z" },
    recorded_days: 31,
    activity: { battles: 64, since: "2026-10-05T18:00:00.000Z" },
    modes: { played: [{ mode: "ladder", name: "Trophy Road", battles: 64 }] },
  },
  cards: [],
  mastery_cards: [],
};

/** The shared link's read of the full year (publicRecap). */
export const SHARED_RECAP_ID = "abcdefghijklmnopqrstuvwx";
export const SHARED_RECAP = {
  item: {
    id: `yr_player_${RECAP_TAG.slice(1)}_2026`,
    kind: "year_recap",
    year: 2026,
    subject_tag: RECAP_TAG,
    subjects: [{ kind: "player", tag: RECAP_TAG, name: RECAP_NAME }],
    recap: FULL_RECAP.facts,
    cards: FULL_RECAP.cards,
    badge_art: FULL_RECAP.badge_art,
    mastery_cards: FULL_RECAP.mastery_cards,
  },
  url: `https://elixir.poapkings.com/share/${SHARED_RECAP_ID}`,
  member_url: `/home/player/${RECAP_TAG.slice(1)}/2026`,
};
