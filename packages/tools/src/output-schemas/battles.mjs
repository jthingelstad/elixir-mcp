import {
  ISO,
  NAME,
  TAG,
  RATE,
  COUNT,
  WINDOW_ECHO,
  NOTES,
  DOCS,
  META,
  DECK_CARD,
  ARCHETYPE,
  DECIDED_BATTLES,
  WIN_RATE,
  RECORD,
  MODE_SPLIT,
  LEVEL_GAP,
  TROPHY_FLOOR,
} from "./shared.mjs";

const PERF_WINDOW = {
  type: "object",
  properties: {
    ...RECORD,
    boat_battles: COUNT,
    duel_battles: COUNT,
    crowns_for: COUNT,
    crowns_against: COUNT,
    net_trophies: {
      ...COUNT,
      description:
        "Sum of trophy_change over the battles that moved a real standing: Trophy Road, the seasonal Trophy Road past 14,000 and Ultimate Champion's rating in Ranked. Ranked wins below Ultimate Champion are in unrated_ranked_trophies and a challenge's win counter is in neither.",
    },
    unrated_ranked_trophies: {
      ...COUNT,
      description:
        "Ranked's +30 a win below Ultimate Champion, where a loss reports nothing: league progress, not a rating, and left out of net_trophies. 0 when the window holds none.",
    },
    current_streak: COUNT,
    decided_wins: COUNT,
    decided_losses: COUNT,
    head_to_head_battles: COUNT,
    three_crown_rate: RATE,
    three_crowned_against_rate: {
      ...RATE,
      description:
        "Share of head_to_head_battles where the opponent took 3 crowns (15.2.0); null when there are none.",
    },
    close_wins: {
      ...COUNT,
      description:
        "Single-game head-to-head wins by exactly one crown (15.2.0); duels and boat battles are never counted.",
    },
    close_losses: {
      ...COUNT,
      description:
        "Single-game head-to-head losses by exactly one crown (15.2.0); duels and boat battles are never counted.",
    },
    streak_battles: {
      ...COUNT,
      description:
        "The won and lost battles current_streak and longest_win_streak read, boat battles included (15.4.0): the count beside a streak, not decided_battles (PvP only).",
    },
    longest_win_streak: {
      ...COUNT,
      description:
        "The longest run of consecutive wins among the window's won and lost battles, in battle order (15.2.0): the same battles current_streak reads, boat battles included, so it is never shorter than a winning current_streak. A loss ends a run, a draw does not; decided_battles (PvP only) is not its count.",
    },
  },
  required: ["battles", "wins", "losses", "decided_battles", "win_rate"],
};

/** The leaked-elixir counter as one object with its caveat on it (6.0.0,
 *  feedback #65/#66). Full verbosity only; null when the side did not
 *  report. differential is me minus the one opponent on a single-game
 *  head-to-head row and null on duels (each side's counter sums rounds
 *  played on different decks), 2v2 and unreported opponents. */
const ELIXIR = {
  type: ["object", "null"],
  description:
    "This side's leaked-elixir counter with its caveat on the value (6.0.0). leaked: the side's own counter, summed across rounds on a duel; opponent_leaked: the one opponent's on a head-to-head row (null on 2v2, teammates and opponents); differential: leaked minus opponent_leaked on a single-game head-to-head row, null on duels; rounds: how many games the counters sum over; caveat: why none of it is a skill measure. Null when the game did not report it. Full verbosity only.",
  properties: {
    leaked: { type: "number" },
    opponent_leaked: { type: ["number", "null"] },
    differential: { type: ["number", "null"] },
    rounds: { type: ["integer", "null"], minimum: 1 },
    caveat: { type: "string" },
  },
  required: ["leaked", "opponent_leaked", "differential", "rounds", "caveat"],
};

const PARTICIPANT = {
  type: "object",
  properties: {
    player_tag: TAG,
    name: { type: ["string", "null"] },
    name_known: { type: "boolean" },
    crowns: { type: ["integer", "null"] },
    trophy_change: {
      type: ["integer", "null"],
      description:
        "Their own trophy change in this battle (9.18.0); null off ladder and on a loss standing on the trophy floor.",
    },
    starting_trophies: { type: ["integer", "null"] },
    deck_hash: { type: ["string", "null"] },
    clan_tag: { type: ["string", "null"] },
    clan_name: {
      type: ["string", "null"],
      description:
        "The clan's name beside clan_tag (9.18.0): its name as last recorded; the tag is the clan at battle time.",
    },
    global_rank: {
      type: ["integer", "null"],
      description:
        "The player's global leaderboard position as the API reported it ON this battle; null unless they were ranked then. Not a rank in this record and not comparable across seasons.",
    },
    rounds_played: COUNT,
    deck: { type: ["object", "null"] },
    elixir: ELIXIR,
    tower_hp: { type: ["object", "null"] },
    rounds: {
      type: "array",
      description:
        "Duel rows only (6.16.0): each GAME's own result - round, crowns, tower_hp and elixir with its own differential - on the round numbers deck.rounds[] uses. Empty on a duel recorded before 0151 kept them, and absent on every non-duel row.",
      items: {
        type: "object",
        properties: {
          round: COUNT,
          crowns: { type: ["integer", "null"] },
          tower_hp: { type: ["object", "null"] },
          elixir: { type: ["object", "null"] },
        },
        required: ["round"],
      },
    },
  },
  required: ["player_tag", "name_known"],
};

export const battlesSchemas = {
  battles_cards: {
    type: "object",
    properties: {
      applied: { type: "object" },
      cards: {
        type: "array",
        items: {
          type: "object",
          properties: {
            battles: { type: ["number", "null"] },
            decided_battles: DECIDED_BATTLES,
            form: { type: ["string", "null"] },
            id: { type: ["number", "null"] },
            losses: { type: ["number", "null"] },
            mean_level_gap: { type: ["number", "null"] },
            modes: { type: "object" },
            name: { type: ["string", "null"] },
            win_rate: WIN_RATE,
            wins: { type: ["number", "null"] },
          },
        },
      },
      comparable: { type: ["boolean", "null"] },
      docs: DOCS,
      meta: META,
      modes_in_window: { type: "object" },
      notes: NOTES,
      player_tag: { type: ["string", "null"] },
    },
    required: [
      "applied",
      "cards",
      "comparable",
      "docs",
      "meta",
      "notes",
      "player_tag",
    ],
  },
  battles_compare: {
    type: "object",
    properties: {
      applied: { type: "object" },
      docs: DOCS,
      meta: META,
      notes: NOTES,
      players: {
        type: "array",
        items: {
          type: "object",
          properties: {
            battle_count: { type: ["number", "null"] },
            collection_level: { type: ["number", "null"] },
            donations: { type: ["number", "null"] },
            name: { type: ["string", "null"] },
            player_tag: { type: ["string", "null"] },
            trophies: { type: ["number", "null"] },
            window: { type: "object" },
          },
        },
      },
    },
    required: ["applied", "docs", "meta", "notes", "players"],
  },
  battles_opponents: {
    type: "object",
    properties: {
      applied: { type: "object" },
      distinct_opponents: { type: ["number", "null"] },
      docs: DOCS,
      matching_opponents: { type: ["number", "null"] },
      meta: META,
      notes: NOTES,
      opponents: {
        type: "array",
        items: {
          type: "object",
          properties: {
            battles: { type: ["number", "null"] },
            clan_tag_last_seen: { type: ["string", "null"] },
            draws: { type: ["number", "null"] },
            first_seen: { type: ["string", "null"] },
            last_seen: { type: ["string", "null"] },
            losses: { type: ["number", "null"] },
            mean_level_gap: { type: ["number", "null"] },
            modes: { type: "array" },
            name: { type: ["string", "null"] },
            name_known: { type: ["boolean", "null"] },
            player_tag: { type: ["string", "null"] },
            wins: { type: ["number", "null"] },
          },
        },
      },
      player_tag: { type: ["string", "null"] },
    },
    required: [
      "applied",
      "distinct_opponents",
      "docs",
      "matching_opponents",
      "meta",
      "notes",
      "opponents",
      "player_tag",
    ],
  },
  battles_performance: {
    type: "object",
    properties: {
      player_tag: TAG,
      applied: {
        type: "object",
        properties: {
          window: WINDOW_ECHO,
          mode: { type: "string" },
          group_by: { type: "string" },
        },
        required: ["window"],
      },
      window: PERF_WINDOW,
      compare_window: PERF_WINDOW,
      before: PERF_WINDOW,
      after: PERF_WINDOW,
      split_at: ISO,
      by_mode: {
        type: "array",
        items: {
          type: "object",
          properties: {
            game_mode: { type: ["string", "null"] },
            type: { type: ["string", "null"] },
            event_tag: {
              type: ["string", "null"],
              description:
                "9.12.8: the event this row's battles belong to; one row per event, never pooled. null when the row is not event content (clanmate battles are casual even when tagged).",
            },
            event_title: {
              type: ["string", "null"],
              description:
                "9.12.8: the event's title as the events read listed it (game_events); null when that read never sighted the event, or event_tag is null.",
            },
            ...RECORD,
            last_played: { type: ["string", "null"] },
          },
        },
      },
      weekly: {
        type: "array",
        items: {
          type: "object",
          properties: {
            iso_week: { type: "string" },
            week_of: { type: "string" },
            ...RECORD,
            trophy_mode_battles: {
              ...COUNT,
              description:
                "Trophy Road and Path of Legends battles played this week (4.1.0), plus any other battle that reported a trophy delta (the seasonal Trophy Road past 14,000 is event content that moves trophies, 6.36.10): the denominator for ladder games; trophy_battles is the subset that reported a delta.",
            },
            trophy_battles: {
              ...COUNT,
              description:
                "Trophy-mode battles that reported a trophy delta; a loss standing on an arena floor reports none and is outside this count.",
            },
            net_trophies: {
              ...COUNT,
              description:
                "Sum of trophy_change over this week's battles that moved a real standing: Trophy Road, the seasonal Trophy Road past 14,000 and Ultimate Champion's rating in Ranked.",
            },
            unrated_ranked_trophies: {
              ...COUNT,
              description:
                "This week's Ranked +30s for wins below Ultimate Champion, left out of net_trophies.",
            },
            partial: {
              type: "boolean",
              description:
                "Present and true when the window clips this ISO week (3.13.0); covers says the span the row holds.",
            },
            covers: {
              type: "object",
              properties: { from: ISO, to: ISO },
            },
          },
          required: ["iso_week", "week_of", "battles", "win_rate"],
        },
      },
      trophy_floor: TROPHY_FLOOR,
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    description:
      "A player's record: player_tag, then window (with compare_window), before/after, by_mode or weekly.",
    required: ["player_tag", "applied", "notes", "docs", "meta"],
  },
  battles_query: {
    type: "object",
    properties: {
      live_status: {
        type: "object",
        description:
          "With live: true: whether a fresh read was served or is pending (retry_after_s says when to call again).",
      },
      player_tag: TAG,
      name: NAME,
      battle_id: { type: "string" },
      applied: {
        type: "object",
        properties: {
          window: WINDOW_ECHO,
          limit: COUNT,
          verbosity: { type: "string", enum: ["full", "compact"] },
        },
        required: ["window", "limit", "verbosity"],
      },
      battles: {
        type: "array",
        items: {
          type: "object",
          properties: {
            battle_id: { type: "string" },
            url: {
              type: ["string", "null"],
              description:
                "The battle's member page: both sides' decks and how it ended, with sign-in required. url + '.png' is its authenticated 1200 by 630 picture. In the app, Share creates an opaque public link to one item.",
            },
            battle_time: ISO,
            battle_time_local: {
              type: "string",
              description: "ISO 8601 with offset.",
            },
            type: { type: "string" },
            game_mode: { type: "object" },
            arena: {
              type: "object",
              description:
                "The higher side's arena, stamped at battle time (4.0.0: one {id, name} shape with trophy_floor.arena and modal_arena); id is null on a row the 0131 backfill never reached.",
              properties: {
                id: { type: ["integer", "null"] },
                name: { type: ["string", "null"] },
              },
              required: ["id", "name"],
            },
            league_number: { type: ["integer", "null"] },
            mode_group: {
              type: "string",
              description:
                "The contract's fold of type: ladder, ranked, war, casual, challenge, event, tournament, or other.",
            },
            deck_selection: {
              type: ["string", "null"],
              description:
                "Compact only (full carries it inside context): collection for the player's own deck, draft and the like for a chosen-on-the-spot one.",
            },
            context: {
              type: "object",
              description: "Full verbosity: the battle's own facts (0131).",
              properties: {
                event_tag: { type: ["string", "null"] },
                tournament_tag: { type: ["string", "null"] },
                ladder_tournament: { type: ["boolean", "null"] },
                hosted: { type: ["boolean", "null"] },
                deck_selection: { type: ["string", "null"] },
              },
            },
            boat: {
              type: "object",
              description:
                "Boat battles only: role, this row's player's part (attacker or defender; a defense is not the member's battle), and side, the API's boatBattleSide as the log that recorded the battle said it for its own player, who may be the other side. Compact keeps those two; full adds the towers before, after and remaining (9.19.0: role).",
              properties: {
                side: { type: ["string", "null"] },
                role: {
                  type: ["string", "null"],
                  enum: ["attacker", "defender", null],
                },
                towers_before: { type: ["integer", "null"] },
                towers_after: { type: ["integer", "null"] },
                remaining: { type: ["integer", "null"] },
              },
            },
            inferred: {
              type: "object",
              description:
                "What the signature PROVES, never a measurement. duration bounds the battle's length from the crown pair; null outside head-to-head 1v1.",
              properties: {
                duration: {
                  type: ["object", "null"],
                  properties: {
                    at_least_s: { type: ["integer", "null"] },
                    at_most_s: { type: ["integer", "null"] },
                    exact_s: { type: ["integer", "null"] },
                    basis: {
                      type: "string",
                      enum: [
                        "king_tower_fell",
                        "regulation_ran",
                        "overtime_expired",
                      ],
                    },
                  },
                },
              },
            },
            me: {
              type: "object",
              properties: {
                player_tag: TAG,
                name: NAME,
                outcome: { type: "string" },
                crowns: { type: ["integer", "null"] },
                trophy_change: { type: ["integer", "null"] },
                starting_trophies: { type: ["integer", "null"] },
                clan_tag: { type: ["string", "null"] },
                clan_name: { type: ["string", "null"] },
                global_rank: {
                  type: ["integer", "null"],
                  description:
                    "The player's global leaderboard position as the API reported it ON this battle; null unless they were ranked then. Not a rank in this record and not comparable across seasons.",
                },
                deck_hash: { type: ["string", "null"] },
                rounds_played: COUNT,
                deck: { type: ["object", "null"] },
                elixir: ELIXIR,
                tower_hp: { type: ["object", "null"] },
                vs: {
                  type: ["object", "null"],
                  description:
                    "Me MINUS the one opponent: crowns, deck_level, starting_trophies, tower_hp (remaining hitpoints; a margin of victory only when tower_level is 0) and tower_level (the tower troop's level, 6.21.0). Null on 2v2, duels and boat battles; a field is null where a side's value is missing.",
                  properties: {
                    crowns: { type: ["number", "null"] },
                    deck_level: { type: ["number", "null"] },
                    starting_trophies: { type: ["number", "null"] },
                    tower_hp: { type: ["number", "null"] },
                    tower_level: { type: ["number", "null"] },
                  },
                },
                rounds: {
                  type: "array",
                  description:
                    "Duel rows only (6.16.0): each GAME's own result - round, crowns, tower_hp and elixir with its own differential - on the round numbers deck.rounds[] uses. Empty on a duel recorded before 0151 kept them, and absent on every non-duel row.",
                  items: {
                    type: "object",
                    properties: {
                      round: COUNT,
                      crowns: { type: ["integer", "null"] },
                      tower_hp: { type: ["object", "null"] },
                      elixir: { type: ["object", "null"] },
                    },
                    required: ["round"],
                  },
                },
              },
              required: ["outcome"],
            },
            teammates: { type: "array", items: PARTICIPANT },
            opponents: { type: "array", items: PARTICIPANT },
          },
          required: ["battle_id", "battle_time", "me", "opponents"],
        },
      },
      total_count: COUNT,
      next_cursor: {
        type: ["string", "null"],
        description: "Opaque; null = end.",
      },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: ["applied", "battles", "next_cursor", "notes", "docs", "meta"],
  },
  battles_decks: {
    type: "object",
    properties: {
      player_tag: TAG,
      name: NAME,
      applied: {
        type: "object",
        properties: { window: WINDOW_ECHO },
        required: ["window"],
      },
      total_battles_in_window: {
        ...COUNT,
        description:
          "Head-to-head battles with a deck in the window, the denominator of share_of_battles; duels have no single deck and sit in excluded (4.1.0).",
      },
      total_decks: {
        ...COUNT,
        description:
          "9.12.0: decks in the sorted list after min_battles and archetype, over every page.",
      },
      next_offset: {
        type: ["integer", "null"],
        description:
          "9.12.0: the offset of the next page; null on the last page.",
      },
      excluded: {
        type: "object",
        description:
          "Battles in the window outside the rows (4.1.0): duels (no single deck) and any other battle with no recorded deck; total_battles_in_window plus these is battles_performance.battles over the same window.",
        properties: { duels: COUNT, no_deck: COUNT },
        required: ["duels", "no_deck"],
      },
      comparable: {
        type: "boolean",
        description:
          "false when the rows were played in different modes or at level gaps half a level apart, so their win rates do not rank the decks (3.13.0); the first note says which rows clash.",
      },
      decks: {
        type: "array",
        items: {
          type: "object",
          properties: {
            deck_hash: { type: "string" },
            card_names: {
              type: "string",
              description:
                "9.12.0: the eight cards as one line of names, forms prefixed (Evo, Hero).",
            },
            archetype_label: { type: ["string", "null"] },
            tower_troop_name: { type: ["string", "null"] },
            cards: {
              type: "array",
              items: DECK_CARD,
              description:
                "Only on the one deck asked for by deck_hash (9.12.0), with archetype and tower_troop.",
            },
            archetype: ARCHETYPE,
            tower_troop: { type: "object" },
            ...RECORD,
            share_of_battles: RATE,
            modes: MODE_SPLIT,
            dominant_mode: { type: "string" },
            dominant_mode_share: RATE,
            mean_level_gap: LEVEL_GAP,
            own_mean_level: { type: ["number", "null"] },
            opponent_mean_level: { type: ["number", "null"] },
            level_gap_battles: COUNT,
            first_used: ISO,
            last_used: ISO,
          },
          required: [
            "deck_hash",
            "card_names",
            "battles",
            "win_rate",
            "mean_level_gap",
          ],
        },
      },
      duel_decks: {
        type: "array",
        description:
          "9.8.0: the decks played in the window's duel rounds (a duel has no single deck, so it is outside decks[]; 13.1.0: a duel is a river race duel or any battle played as games on round decks, such as an event's multi-deck mode), most rounds first, at most 8, one row per deck per mode group: deck_hash (the eight cards' identity; a Clan Wars battle carries no tower troop), card_names (one string), archetype_label, mode, rounds, wins and losses by each round's own crowns, first_used, last_used.",
        items: {
          type: "object",
          properties: {
            deck_hash: { type: "string" },
            card_names: { type: "string" },
            archetype_label: { type: ["string", "null"] },
            mode: {
              type: "string",
              description:
                "13.1.0: the mode group these rounds were played in (war for a river race duel, event for an event's multi-deck mode); a deck played in duels of two modes is two rows.",
            },
            rounds: COUNT,
            wins: COUNT,
            losses: COUNT,
            first_used: ISO,
            last_used: ISO,
          },
          required: [
            "deck_hash",
            "card_names",
            "mode",
            "rounds",
            "wins",
            "losses",
          ],
        },
      },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: [
      "player_tag",
      "applied",
      "decks",
      "duel_decks",
      "notes",
      "docs",
      "meta",
    ],
  },
};
