import {
  ISO,
  NAME,
  DATE,
  TAG,
  RATE,
  COUNT,
  NULLABLE_INT,
  WINDOW_ECHO,
  SERIES_POINT,
  NOTES,
  DOCS,
  META,
  DECK_CARD,
  ARCHETYPE,
  DECIDED_BATTLES,
  WIN_RATE,
  RECORD,
  MODE_SPLIT,
  TROPHY_FLOOR,
  closed,
  nullable,
} from "./shared.mjs";

/** A Path of Legends season result as the API carries it; null when the
 *  player has none. */
const POL_RESULT = {
  type: ["object", "null"],
  properties: {
    leagueNumber: NULLABLE_INT,
    trophies: NULLABLE_INT,
    rank: NULLABLE_INT,
  },
};

/** A deck's ladder trophies (6.27.0, #172): its battles' STARTING
 *  trophies, the trophies it was played at. */
const DECK_TROPHY_RANGE = {
  type: ["object", "null"],
  description:
    "The STARTING trophies of the deck's ladder battles in the window (what it was played at); null with no ladder battle. trophy_floor.trophy_range is trophies landed on after each battle, a different quantity.",
  properties: { lowest: COUNT, highest: COUNT },
};

export const playersSchemas = {
  players_names: {
    type: "object",
    properties: {
      applied: { type: "object" },
      docs: DOCS,
      meta: META,
      names: {
        type: "array",
        items: {
          type: "object",
          properties: {
            clan_tag: { type: ["string", "null"] },
            last_seen: { type: ["string", "null"] },
            name: { type: ["string", "null"] },
            player_tag: { type: ["string", "null"] },
            source: { type: ["string", "null"] },
          },
        },
      },
      notes: NOTES,
      unknown: { type: "array" },
    },
    required: ["applied", "docs", "meta", "names", "notes", "unknown"],
  },
  players_search: {
    type: "object",
    properties: {
      applied: { type: "object" },
      docs: DOCS,
      total_matches: {
        type: "integer",
        description:
          "6.27.0: every recorded name the query matched; truncated is true when more matched than were shown.",
      },
      truncated: { type: "boolean" },
      matches: {
        type: "array",
        items: {
          type: "object",
          properties: {
            clan_name: {},
            clan_tag: {},
            name: { type: ["string", "null"] },
            nickname: {},
            player_tag: { type: ["string", "null"] },
            source: { type: ["string", "null"] },
            trophies: {
              type: ["integer", "null"],
              description:
                "11.21.0: Trophy Road trophies on the player's latest snapshot; null when none is recorded.",
            },
          },
        },
      },
      meta: META,
      notes: NOTES,
    },
    required: ["applied", "docs", "matches", "meta", "notes"],
  },
  players_summary: {
    type: "object",
    properties: {
      player_tag: TAG,
      name: { type: ["string", "null"] },
      nickname: { type: "string" },
      clan: {
        type: ["object", "null"],
        properties: { clan_tag: TAG, name: { type: ["string", "null"] } },
      },
      trophies: { type: ["integer", "null"] },
      trophies_as_of: {
        type: ["string", "null"],
        description: "YYYY-MM-DD of the snapshot.",
      },
      applied: { type: "object", properties: { window: WINDOW_ECHO } },
      last_30_days: {
        type: "object",
        properties: {
          ...RECORD,
          net_trophies: COUNT,
          capture: { type: ["object", "null"] },
          boat_defenses: COUNT,
          first_recorded: { type: ["string", "null"] },
          modes: MODE_SPLIT,
        },
        required: ["battles", "wins", "losses", "win_rate", "modes"],
      },
      trophy_floor: TROPHY_FLOOR,
      top_deck: {
        type: ["object", "null"],
        properties: {
          deck_hash: { type: "string" },
          cards: { type: "array", items: DECK_CARD },
          archetype: ARCHETYPE,
          battles: COUNT,
          decided_battles: DECIDED_BATTLES,
          win_rate: WIN_RATE,
          modes: MODE_SPLIT,
          dominant_mode: {
            type: ["object", "null"],
            properties: { mode: { type: "string" }, share: RATE },
          },
          mean_level_gap: {
            type: ["number", "null"],
            description:
              "Mean of the player's deck-average level minus the opposing side's over the deck's battles (3.17.0); the figure the comparability note compares between the two decks.",
          },
          trophy_range: DECK_TROPHY_RANGE,
          last_played_at: {
            type: ["string", "null"],
            description: "The deck's latest battle in the window (6.27.0).",
          },
        },
      },
      best_deck: {
        type: ["object", "null"],
        description:
          "The chosen deck with the best record over enough decided battles; the same shape as top_deck.",
        properties: {
          deck_hash: { type: "string" },
          cards: { type: "array", items: DECK_CARD },
          archetype: ARCHETYPE,
          battles: COUNT,
          decided_battles: DECIDED_BATTLES,
          win_rate: WIN_RATE,
          modes: MODE_SPLIT,
          dominant_mode: {
            type: ["object", "null"],
            properties: { mode: { type: "string" }, share: RATE },
          },
          mean_level_gap: {
            type: ["number", "null"],
            description:
              "Mean of the player's deck-average level minus the opposing side's over the deck's battles, as on top_deck.",
          },
          trophy_range: DECK_TROPHY_RANGE,
          last_played_at: { type: ["string", "null"] },
        },
      },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: [
      "player_tag",
      "last_30_days",
      "top_deck",
      "notes",
      "docs",
      "meta",
    ],
  },
  players_collection: {
    type: "object",
    description:
      "The collection's own facts per card (6.14.0): the catalog's - iconUrls, rarity, elixirCost, maxLevel, maxLevelRarityScale - are cards_catalog's, once.",
    properties: {
      player_tag: TAG,
      applied: { type: "object" },
      collection_level: NULLABLE_INT,
      fielded: {
        type: "object",
        properties: {
          days: COUNT,
          mean_level: { type: ["number", "null"] },
          battles: COUNT,
          recent_mean_level: {
            type: ["number", "null"],
            description:
              "The mean card level over the player's last ten decided battles (6.35.0): the level fielded now, the upgrade benchmark when it differs from mean_level.",
          },
          from: { type: ["string", "null"] },
          to: { type: ["string", "null"] },
        },
        required: ["days", "mean_level", "battles"],
      },
      cards: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: COUNT,
            name: { type: ["string", "null"] },
            level: COUNT,
            count: {
              ...COUNT,
              description:
                "Copies of the card held and not yet spent: the cards the player has toward its next level (the API's count). The copies a level needs are not served: Elixir holds no upgrade-cost table.",
            },
            starLevel: COUNT,
            evolutionLevel: COUNT,
            maxEvolutionLevel: COUNT,
            forms_available: { type: "array", items: { type: "string" } },
            forms_unlocked: { type: "array", items: { type: "string" } },
          },
          required: ["id", "level", "forms_unlocked"],
        },
      },
      support_cards: { type: "array" },
      as_of_payload: { type: "string" },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: [
      "player_tag",
      "applied",
      "cards",
      "as_of_payload",
      "notes",
      "docs",
      "meta",
    ],
  },
  players_profile: {
    type: "object",
    properties: {
      live_status: {
        type: "object",
        description:
          "With live: true: whether a fresh read was served or is pending (retry_after_s says when to call again).",
      },
      player_tag: TAG,
      name: { type: ["string", "null"] },
      applied: { type: "object" },
      clan: { type: ["object", "null"] },
      last_seen_in_game: {
        type: ["string", "null"],
        description: "The game's own lastSeen.",
      },
      attributes: {
        type: "object",
        properties: {
          arena_id: { type: ["integer", "null"] },
          best_trophies: { type: ["integer", "null"] },
          favorite_card_id: { type: ["integer", "null"] },
          years_played: {
            type: ["integer", "null"],
            description:
              "The account's age in whole years (the game's YearsPlayed badge level); null when the profile carries no YearsPlayed badge, which the game first awards after about a year of play, so almost always an account under a year old (players_profile.account_age_days is read from the same badge, so it is null then too); an unread profile is null as well. Where the badge is held, account_age_days is the exact age in days.",
          },
          account_age_days: {
            type: ["integer", "null"],
            description:
              "The account's age in days, the YearsPlayed badge's progress; null with years_played when the badge is not held (an account under about a year old).",
          },
          war_day_wins: NULLABLE_INT,
          clan_cards_collected: NULLABLE_INT,
          legacy_trophy_road_high_score: NULLABLE_INT,
        },
      },
      badges: {
        type: "array",
        description:
          "Current badge state: name is the API's identifier (MasterySkeletonWarriors), label the badge as a player says it (Guards Mastery, 4.2.0); level, max_level, progress, target where tiered.",
        items: {
          type: "object",
          properties: {
            name: { type: "string" },
            label: { type: "string" },
            level: NULLABLE_INT,
            max_level: NULLABLE_INT,
            progress: NULLABLE_INT,
            target: NULLABLE_INT,
          },
          required: ["name", "label"],
        },
      },
      snapshot: {
        type: "object",
        properties: {
          date: DATE,
          trophies: { type: ["integer", "null"] },
          // The three objects render from typed columns (0123): every
          // key is present, null where the API's own object omitted it
          // (a pre-3.0.0 profile lacks starPoints; a player who never
          // ranked has no current result).
          path_of_legend: {
            type: "object",
            properties: {
              current: POL_RESULT,
              best: POL_RESULT,
              seasons: {
                type: "array",
                description:
                  "The last twelve season finals the record kept, newest first (3.15.0).",
                items: {
                  type: "object",
                  properties: {
                    season_month: { type: "string" },
                    league: NULLABLE_INT,
                    trophies: NULLABLE_INT,
                    rank: NULLABLE_INT,
                  },
                  required: ["season_month"],
                },
              },
            },
            required: ["current", "best"],
          },
          league_statistics: {
            type: ["object", "null"],
            description:
              "The API's legacy leagueStatistics, verbatim (Gym #275): currentSeason.trophies mirrors Trophy Road and bestTrophies is frozen; previousSeason and bestSeason are not the seasonal Trophy Road either. The seasonal Trophy Road is players_series with progress_key 'seasonal-trophy-road-YYYYMM'.",
            properties: {
              currentSeason: {
                type: ["object", "null"],
                properties: {
                  trophies: NULLABLE_INT,
                  bestTrophies: NULLABLE_INT,
                },
              },
              previousSeason: {
                type: ["object", "null"],
                properties: {
                  id: { type: ["string", "null"] },
                  rank: NULLABLE_INT,
                  trophies: NULLABLE_INT,
                  bestTrophies: NULLABLE_INT,
                },
              },
              bestSeason: {
                type: ["object", "null"],
                properties: {
                  id: { type: ["string", "null"] },
                  trophies: NULLABLE_INT,
                  rank: NULLABLE_INT,
                },
              },
            },
          },
          donations_this_week: { type: ["integer", "null"] },
          donations_received_this_week: { type: ["integer", "null"] },
          progress: {
            type: "array",
            description:
              "Each side-mode bucket's latest reading in the last 35 days (7.1.8): key, mode, season_month, trophies, best_trophies, arena_id, day. The seasonal Trophy Road is here, not in league_statistics.",
          },
          lifetime: {
            type: ["object", "null"],
            description:
              "The lifetime block as the last profile poll carried it, in the names clans_roster and players_series speak (4.0.0: one shape); null on a profile that never carried the counters.",
            properties: {
              wins: NULLABLE_INT,
              losses: NULLABLE_INT,
              battle_count: NULLABLE_INT,
              three_crown_wins: NULLABLE_INT,
              star_points: NULLABLE_INT,
              exp_points: NULLABLE_INT,
              collection_level: NULLABLE_INT,
              king_tower_level: {
                ...NULLABLE_INT,
                description:
                  "The King Tower level on the in-game scale, from the same profile read (7.1.3).",
              },
              total_donations: {
                ...NULLABLE_INT,
                description:
                  "Cards donated over the account's life, from the same profile read (7.1.3); donations_this_week is the weekly counter.",
              },
            },
          },
        },
        required: ["date"],
      },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: ["player_tag", "attributes", "snapshot", "notes", "docs", "meta"],
  },
  players_series: {
    type: "object",
    properties: {
      player_tag: TAG,
      applied: {
        type: "object",
        properties: { window: WINDOW_ECHO, kind: { type: "string" } },
        required: ["window"],
      },
      snapshots_available_from: { type: ["string", "null"] },
      series: { type: "array", items: SERIES_POINT },
      progress: {
        type: "array",
        items: {
          type: "object",
          properties: {
            key: { type: "string" },
            mode: { type: "string" },
            season_month: { type: ["string", "null"] },
            day: DATE,
            observed_at: ISO,
            trophies: NULLABLE_INT,
            best_trophies: NULLABLE_INT,
            arena_id: NULLABLE_INT,
          },
          required: ["key", "day", "observed_at"],
        },
      },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: [
      "player_tag",
      "applied",
      "snapshots_available_from",
      "series",
      "notes",
      "docs",
      "meta",
    ],
  },
  players_follows: {
    type: "object",
    properties: {
      player_tag: TAG,
      name: NAME,
      badges: closed({
        verified_player: { type: "boolean" },
        discord: {
          type: "boolean",
          description:
            "That the verifying account linked a Discord, never which.",
        },
      }),
      follows: nullable(
        closed({
          count: COUNT,
          players: {
            type: "array",
            items: {
              type: "object",
              properties: { tag: TAG, name: NAME },
              required: ["tag", "name"],
            },
          },
        }),
      ),
      followers: nullable(
        closed({
          count: COUNT,
          players: {
            type: "array",
            items: {
              type: "object",
              properties: {
                tag: TAG,
                name: NAME,
                verified: {
                  type: "boolean",
                  description:
                    "True when the follower's account verified this player; false when it only claims to be them.",
                },
              },
              required: ["tag", "name", "verified"],
            },
          },
          no_player: COUNT,
          unnamed: COUNT,
        }),
      ),
      applied: { type: "object" },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: [
      "player_tag",
      "badges",
      "follows",
      "followers",
      "applied",
      "notes",
      "docs",
      "meta",
    ],
  },
  players_highlights: {
    type: "object",
    properties: {
      player_tag: TAG,
      name: NAME,
      highlights: {
        type: "array",
        items: closed({
          id: { type: ["string", "null"] },
          at: { type: ["string", "null"] },
          text: { type: "string" },
          words: { type: ["string", "null"] },
          battle_url: { type: ["string", "null"] },
        }),
      },
      applied: { type: "object" },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: ["player_tag", "highlights", "applied", "notes", "docs", "meta"],
  },
};
