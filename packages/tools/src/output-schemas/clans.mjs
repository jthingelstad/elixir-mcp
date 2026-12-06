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
  DECIDED_BATTLES,
  WIN_RATE,
  MODE_SPLIT,
  LEVEL_GAP,
  closed,
  nullable,
  STR_OR_NULL,
} from "./shared.mjs";

/** clans_roster's per-member roster figures (9.17.0) are served where
 *  no result cap applies: a full clan's agent read would not fit them. */
const ROSTER_REST_ONLY =
  "On the web app only (9.17.0): a full clan's agent read would pass the result cap with it.";

/** Each clans_participation row's place at every war finish (9.13.0,
 *  issue #46), aligned to war_weeks[]. */
const PARTICIPATION_PLACE = {
  in_clan_at_war_finish: {
    type: "array",
    items: { type: ["boolean", "null"] },
    description:
      "In the clan at each war finish, as the roster reads either side of it show; null when unknown.",
  },
  role_at_war_finish: {
    type: "array",
    items: { type: ["string", "null"] },
    description:
      "The member's role at each war finish; null when unknown or not in the clan.",
  },
  role_changes: {
    type: "array",
    description:
      "Each role change observed inside the window, oldest first; full verbosity only.",
    items: {
      type: "object",
      properties: {
        role_before: { type: ["string", "null"] },
        role_after: { type: ["string", "null"] },
        window_start: ISO,
        observed_at: ISO,
      },
      required: ["role_before", "role_after", "window_start", "observed_at"],
    },
  },
};

/** A clans_participation row in the agent's table form (9.16.0, #124):
 *  its entries are the fields the response's columns name, in order. */
const PARTICIPATION_TABLE_ROW = {
  type: "array",
  description:
    "MCP: one row, its entries named in order by the response's columns.",
  items: {},
};

/** clans_my_view (11.12.0, #535): a person's own view of one clan in Elixir
 *  Clan. Every object is closed: nothing beyond the three things can ride
 *  along (docs/notes/2026-10-13-w3-my-clan-view.md). */
const OWN_VIEW = closed({
  schema_version: { type: "integer", enum: [1] },
  reason: {
    type: ["string", "null"],
    enum: ["no_policy", "too_few_members", "not_evaluated", null],
    description:
      "null when standing and actions are given; otherwise why both are null.",
  },
  clan_tag: TAG,
  you: closed({
    player_tag: TAG,
    role: { type: "string", enum: ["member", "elder", "coLeader", "leader"] },
  }),
  policy: closed({
    set: { type: "boolean" },
    active: { type: "boolean" },
    version: NULLABLE_INT,
    members: NULLABLE_INT,
    min_members: COUNT,
    ranks_elder: { type: "boolean" },
    removal: { type: "boolean" },
    away: { type: "boolean" },
    members_see_standing: { type: "boolean" },
  }),
  standing: nullable(
    closed({
      policy_version: COUNT,
      evaluated_at: STR_OR_NULL,
      goals: { type: "array" },
      counted: { type: "array", items: { type: "string" } },
      ranks_elder: { type: "boolean" },
      status: {
        type: ["string", "null"],
        enum: ["holding", "slipping", "rising", "participating", "quiet", null],
      },
      evidence: STR_OR_NULL,
      next: { type: "array", items: { type: "string" } },
      minimums: closed({
        set: { type: "object", description: "The minimums set, by category." },
        met: {
          type: "object",
          description: "Per category: met (true), not (false), unknown (null).",
        },
        passes: { type: "boolean" },
        unknown: { type: "boolean" },
        rule: STR_OR_NULL,
        window_weeks: NULLABLE_INT,
      }),
      tenure_min_days: NULLABLE_INT,
      inactivity: nullable(
        closed({
          state: { type: "string" },
          days_idle: { type: ["number", "null"] },
          at_risk_days: NULLABLE_INT,
          judgment: STR_OR_NULL,
          activity_evidence: { type: ["object", "null"] },
        }),
      ),
    }),
  ),
  actions: nullable(
    closed({
      count: COUNT,
      waiting: {
        type: "array",
        items: closed({
          number: NULLABLE_INT,
          type: { type: "string" },
          label: { type: "string" },
          subject_name: STR_OR_NULL,
          raised_at: STR_OR_NULL,
          url: { type: "string" },
        }),
      },
    }),
  ),
  read_at: ISO,
});

export const clansSchemas = {
  clans_my_view: {
    type: "object",
    additionalProperties: false,
    properties: {
      view: OWN_VIEW,
      applied: closed({ clan_tag: TAG }),
      notes: { type: "array", items: { type: "string" } },
      docs: { type: "string" },
      meta: { type: "object" },
    },
    required: ["view", "applied", "notes", "docs", "meta"],
  },
  clans_participation: {
    type: "object",
    properties: {
      clan_tag: TAG,
      name: { type: ["string", "null"] },
      applied: {
        type: "object",
        properties: {
          clan_tag: TAG,
          weeks: COUNT,
          verbosity: { type: "string" },
          window: WINDOW_ECHO,
        },
        required: ["weeks", "window"],
      },
      recording_active_since: { type: ["string", "null"] },
      first_roster_observed_at: { type: ["string", "null"] },
      basis: { type: "string", enum: ["recorded", "roster_and_war_only"] },
      weeks: {
        type: "array",
        items: {
          type: "object",
          properties: {
            iso_week: { type: "string" },
            from: ISO,
            to: ISO,
            partial: {
              type: "boolean",
              description:
                "Present and true on the current week, which now clips (4.0.0; complete: false before); covers says the span it holds.",
            },
            covers: { type: "object", properties: { from: ISO, to: ISO } },
          },
          required: ["iso_week", "from", "to"],
        },
      },
      war_weeks: {
        type: "array",
        items: {
          type: "object",
          properties: {
            season_id: COUNT,
            section_index: COUNT,
            is_colosseum: { type: "boolean" },
            started_observed_at: { type: ["string", "null"] },
            finished_observed_at: { type: ["string", "null"] },
            finished_early: {
              type: ["boolean", "null"],
              description:
                "6.23.0: the boat crossed the line before the week's last war day; null on a Colosseum week or a week still in progress.",
            },
            finish_war_day: NULLABLE_INT,
          },
          required: ["season_id", "section_index"],
        },
      },
      columns: {
        type: "object",
        description:
          "9.16.0, MCP only: the agent's read is a table. Each members and former_members row is an array whose entries these name, in order: the same fields the web app serves as objects.",
        properties: {
          members: { type: "array", items: { type: "string" } },
          former_members: { type: "array", items: { type: "string" } },
        },
        required: ["members", "former_members"],
      },
      member_count: COUNT,
      members: {
        type: "array",
        description:
          "Per-member columns aligned to weeks[] (battles, ranked_battles, donations) and war_weeks[] (war_decks, war_points), one entry each in order; null is unknown, never zero. war_decks is the game's weekly count; nothing is split by war day, because the API does not say which day a deck was played and a war day's rollover cannot be placed reliably at Elixir's scale. Over MCP (9.16.0) each row is an array named by columns.members.",
        items: {
          anyOf: [
            PARTICIPATION_TABLE_ROW,
            {
              type: "object",
              properties: {
                player_tag: TAG,
                name: { type: ["string", "null"] },
                role: { type: ["string", "null"] },
                joined_observed_at: { type: ["string", "null"] },
                tenure_known: { type: "boolean" },
                first_joined_at: { type: ["string", "null"] },
                days_in_clan_observed: NULLABLE_INT,
                log_recorded: { type: "boolean" },
                recorded_since: { type: ["string", "null"] },
                last_battle_time: { type: ["string", "null"] },
                last_battle_time_in_clan: { type: ["string", "null"] },
                days_since_battle: { type: ["number", "null"] },
                battles: { type: "array", items: NULLABLE_INT },
                ranked_battles: { type: "array", items: NULLABLE_INT },
                donations: { type: "array", items: NULLABLE_INT },
                war_decks: { type: "array", items: NULLABLE_INT },
                war_points: { type: "array", items: NULLABLE_INT },
                ...PARTICIPATION_PLACE,
              },
              required: [
                "player_tag",
                "tenure_known",
                "log_recorded",
                "battles",
                "war_decks",
                "in_clan_at_war_finish",
                "role_at_war_finish",
              ],
            },
          ],
        },
      },
      role_history_since: {
        type: ["string", "null"],
        description:
          "9.13.0: role changes are recorded from this instant, the record's own first live roster read of the clan; role_at_war_finish is null for a finish before it.",
      },
      former_member_count: COUNT,
      former_members: {
        type: "array",
        description:
          "9.13.0: members who left inside the window and are not back, one row each for their latest stint, with the same columns aligned to weeks[] and war_weeks[]; battles and donations count only this clan's. Over MCP (9.16.0) each row is an array named by columns.former_members.",
        items: {
          anyOf: [
            PARTICIPATION_TABLE_ROW,
            {
              type: "object",
              properties: {
                player_tag: TAG,
                name: { type: ["string", "null"] },
                role_at_departure: { type: ["string", "null"] },
                joined_observed_at: { type: ["string", "null"] },
                left_observed_at: { type: ["string", "null"] },
                last_battle_time_in_clan: { type: ["string", "null"] },
                battles: { type: "array", items: NULLABLE_INT },
                ranked_battles: { type: "array", items: NULLABLE_INT },
                donations: { type: "array", items: NULLABLE_INT },
                war_decks: { type: "array", items: NULLABLE_INT },
                war_points: { type: "array", items: NULLABLE_INT },
                ...PARTICIPATION_PLACE,
              },
              required: [
                "player_tag",
                "left_observed_at",
                "battles",
                "war_decks",
                "in_clan_at_war_finish",
                "role_at_war_finish",
              ],
            },
          ],
        },
      },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: [
      "clan_tag",
      "applied",
      "basis",
      "weeks",
      "war_weeks",
      "members",
      "notes",
      "docs",
      "meta",
    ],
  },
  clans_roster: {
    type: "object",
    properties: {
      live_status: {
        type: "object",
        description:
          "With live: true: whether a fresh read was served or is pending (retry_after_s says when to call again).",
      },
      clan_tag: TAG,
      applied: { type: "object" },
      name: { type: ["string", "null"] },
      type: {
        type: ["string", "null"],
        description:
          "open, inviteOnly or closed, as the last roster poll carried it (3.15.0).",
      },
      location_id: NULLABLE_INT,
      description: { type: ["string", "null"] },
      clan_score: NULLABLE_INT,
      clan_war_trophies: NULLABLE_INT,
      required_trophies: {
        ...NULLABLE_INT,
        description:
          "The trophies the clan asks of a joiner, as of scores_observed_at (9.17.0).",
      },
      donations_per_week: {
        ...NULLABLE_INT,
        description:
          "The game's clan donations-per-week figure, as of scores_observed_at (9.17.0).",
      },
      scores_observed_at: { type: ["string", "null"] },
      member_count: COUNT,
      role_counts: { type: "object" },
      members: {
        type: "array",
        items: {
          type: "object",
          properties: {
            player_tag: TAG,
            name: { type: ["string", "null"] },
            nickname: { type: "string" },
            role: { type: "string" },
            trophies: { type: ["integer", "null"] },
            donations_this_week: { type: ["integer", "null"] },
            first_observed_in_clan: {
              type: ["string", "null"],
              description:
                "When the record first saw this member in the clan, across every stint (7.1.7): a member who left and came back keeps it.",
            },
            rejoined_observed_at: {
              type: "string",
              description:
                "Present when the member left and came back: when the record saw the current stint begin (7.1.7).",
            },
            last_recorded_battle: { type: ["string", "null"] },
            last_seen_in_game: { type: ["string", "null"] },
            years_played: NULLABLE_INT,
            account_age_days: NULLABLE_INT,
            badge_count: NULLABLE_INT,
            donations_received_this_week: {
              ...NULLABLE_INT,
              description: ROSTER_REST_ONLY,
            },
            clan_rank: { ...NULLABLE_INT, description: ROSTER_REST_ONLY },
            previous_clan_rank: {
              ...NULLABLE_INT,
              description: ROSTER_REST_ONLY,
            },
            arena: {
              type: ["object", "null"],
              description: ROSTER_REST_ONLY,
              properties: {
                id: { type: "integer" },
                name: { type: ["string", "null"] },
              },
            },
            favorite_card_id: {
              ...NULLABLE_INT,
              description: `${ROSTER_REST_ONLY} An id only; cards_catalog names it.`,
            },
            lifetime: {
              type: ["object", "null"],
              description:
                "As of the latest profile poll (profile_observed_at, the stamp every series point uses); null for a member whose profile is not recorded.",
              properties: {
                profile_observed_at: ISO,
                best_trophies: NULLABLE_INT,
                battle_count: NULLABLE_INT,
                wins: NULLABLE_INT,
                losses: NULLABLE_INT,
                three_crown_wins: NULLABLE_INT,
                collection_level: NULLABLE_INT,
                king_tower_level: NULLABLE_INT,
                total_donations: NULLABLE_INT,
                war_day_wins: NULLABLE_INT,
                clan_cards_collected: NULLABLE_INT,
                legacy_trophy_road_high_score: NULLABLE_INT,
              },
            },
          },
          required: ["player_tag", "role"],
        },
      },
      events_recorded_since: { type: ["string", "null"] },
      recent_events: { type: "array" },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: [
      "clan_tag",
      "applied",
      "name",
      "member_count",
      "meta",
      "notes",
      "docs",
    ],
  },
  clans_series: {
    type: "object",
    properties: {
      clan_tag: TAG,
      applied: {
        type: "object",
        properties: { window: WINDOW_ECHO, kind: { type: "string" } },
        required: ["window"],
      },
      series_available_from: { type: ["string", "null"] },
      series: {
        type: "array",
        items: {
          type: "object",
          properties: {
            day: DATE,
            iso_week: { type: "string" },
            kind: {
              type: "string",
              enum: ["daily", "pre_reset", "season_roll"],
            },
            observed_at: ISO,
            source: { type: "string", enum: ["api", "elixir-bot"] },
          },
          required: ["day", "kind", "observed_at", "source"],
        },
      },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: [
      "clan_tag",
      "applied",
      "series_available_from",
      "series",
      "notes",
      "docs",
      "meta",
    ],
  },
  clans_members_series: {
    type: "object",
    properties: {
      clan_tag: TAG,
      applied: {
        type: "object",
        properties: {
          window: WINDOW_ECHO,
          kind: { type: "string" },
          limit: COUNT,
        },
        required: ["window"],
      },
      member_count: {
        ...COUNT,
        description:
          "Members on this page (limit caps it), not the clan's size; truncated says whether more members had points.",
      },
      truncated: {
        type: "boolean",
        description:
          "true when more members had points in the window than limit returned (7.1.4).",
      },
      members: {
        type: "array",
        items: {
          type: "object",
          properties: {
            player_tag: TAG,
            name: { type: ["string", "null"] },
            points: COUNT,
            series: { type: "array", items: SERIES_POINT },
            first: { anyOf: [SERIES_POINT, { type: "null" }] },
            last: { anyOf: [SERIES_POINT, { type: "null" }] },
            delta: { type: ["object", "null"] },
          },
          required: ["player_tag", "points"],
        },
      },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: [
      "clan_tag",
      "applied",
      "member_count",
      "members",
      "notes",
      "docs",
      "meta",
    ],
  },
  clans_standings: {
    type: "object",
    properties: {
      clan_tag: TAG,
      applied: {
        type: "object",
        properties: { window: WINDOW_ECHO },
        required: ["window"],
      },
      ranked_members: COUNT,
      median_win_rate: RATE,
      comparable: {
        type: "boolean",
        description:
          "false when two ranked members' records come predominantly from different mode groups or from level gaps half a level apart; the first note then names them (3.16.0).",
      },
      basis: {
        type: "string",
        enum: ["recorded", "roster_and_war_only"],
        description:
          "recorded when the clan's members' battle logs are recorded; roster_and_war_only for an activity-scope clan, where every count is zero by construction for a member whose log_recorded is false (3.16.0).",
      },
      members: {
        type: "array",
        items: {
          type: "object",
          properties: {
            player_tag: TAG,
            rank: COUNT,
            percentile: {
              type: "number",
              description: "1 - (rank - 1) / ranked_members.",
            },
            decided_battles: DECIDED_BATTLES,
            win_rate: WIN_RATE,
            net_trophies: {
              type: ["integer", "null"],
              description:
                "Sum of trophy_change on ladder battles in the window, the name battles_performance uses (4.0.0; trophy_net before); null when ladder_battles is 0.",
            },
            ladder_battles: COUNT,
            current_streak: {
              type: ["object", "null"],
              description:
                "The run of equal decided outcomes ending at the member's latest recorded battle in the window; null with no decided battle.",
              properties: {
                kind: { type: "string", enum: ["win", "loss"] },
                length: COUNT,
              },
            },
            modes: MODE_SPLIT,
            mean_level_gap: LEVEL_GAP,
            level_gap_battles: {
              type: "integer",
              description:
                "The member's latest leveled battles in the window the gap was averaged over, at most 50.",
            },
            log_recorded: { type: "boolean" },
            recorded_since: { type: ["string", "null"] },
          },
          required: ["player_tag", "rank", "percentile", "modes"],
        },
      },
      below_floor: { type: "array" },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: [
      "clan_tag",
      "applied",
      "ranked_members",
      "median_win_rate",
      "members",
      "below_floor",
      "notes",
      "docs",
      "meta",
    ],
  },
  clans_directory: {
    type: "object",
    properties: {
      clans: {
        type: "array",
        items: closed({
          clan_tag: TAG,
          name: NAME,
          type: {
            type: ["string", "null"],
            enum: ["open", "inviteOnly", "closed", null],
          },
          description: STR_OR_NULL,
          members: NULLABLE_INT,
          required_trophies: NULLABLE_INT,
          yours: { type: "boolean" },
          policy: closed({
            version: COUNT,
            war_intent: {
              type: "string",
              enum: ["participating", "not_participating", "unknown"],
            },
            posture: {
              type: ["string", "null"],
              enum: ["relaxed", "standard", "strict", null],
            },
            together: { type: "boolean" },
            counted: { type: "array", items: { type: "string" } },
            removal_day: NULLABLE_INT,
            saved_at: STR_OR_NULL,
          }),
        }),
      },
      truncated: { type: "boolean" },
      applied: { type: "object", properties: { clan_tag: TAG } },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: ["clans", "truncated", "applied", "notes", "docs", "meta"],
  },
};
