import {
  NAME,
  TAG,
  COUNT,
  NULLABLE_INT,
  NOTES,
  DOCS,
  META,
} from "./shared.mjs";

export const warSchemas = {
  war_rivals: {
    type: "object",
    properties: {
      applied: { type: "object" },
      clan_tag: { type: ["string", "null"] },
      docs: DOCS,
      meta: META,
      notes: NOTES,
      rivals: {
        type: "array",
        items: {
          type: "object",
          properties: {
            clan_war_trophies: {
              type: ["integer", "null"],
              description:
                "The clan's WAR trophies from the latest recorded race it was in, going into that race (its trophy_change not included).",
            },
            clan_tag: { type: ["string", "null"] },
            colosseum_races: { type: ["number", "null"] },
            current_race_fame: { type: ["number", "null"] },
            finished_races: { type: ["number", "null"] },
            first_season: { type: ["number", "null"] },
            last_season: { type: ["number", "null"] },
            max_fame: { type: ["number", "null"] },
            mean_fame: { type: ["number", "null"] },
            median_fame: { type: ["number", "null"] },
            name: { type: ["string", "null"] },
            races_observed: { type: ["number", "null"] },
            races_shared_with_you: { type: ["number", "null"] },
            zero_fame_races: { type: ["number", "null"] },
            points_weeks: {
              type: "integer",
              description:
                "Finished weeks whose day logs the record holds for this rival (7.1.3): the count mean_points averages.",
            },
            mean_points: {
              type: ["integer", "null"],
              description:
                "The rival's mean points per finished week over points_weeks (7.1.3): how much it played, where fame measures only where it placed. null with no day log.",
            },
            points_vs_ours: {
              type: ["number", "null"],
              description:
                "The rival's points over yours, summed across the finished weeks where the record holds both clans' day logs (7.1.3): 0.047 means it played about 5% of what you did. null when no such week is recorded.",
            },
          },
        },
      },
    },
    required: ["applied", "clan_tag", "docs", "meta", "notes", "rivals"],
  },
  war_history: {
    type: "object",
    properties: {
      clan_tag: TAG,
      name: NAME,
      applied: { type: "object" },
      weeks: {
        type: "array",
        description: "Newest first.",
        items: {
          type: "object",
          properties: {
            season_id: COUNT,
            section_index: COUNT,
            is_colosseum: { type: "boolean" },
            in_progress: { type: "boolean" },
            finished: { type: ["string", "null"] },
            closed_at: { type: ["string", "null"] },
            our_rank: NULLABLE_INT,
            our_fame: NULLABLE_INT,
            our_clan_war_trophies: {
              type: ["integer", "null"],
              description:
                "Our clan's WAR trophies as the race payload carried them during the week, going into it: the week's own trophy_change is not included.",
            },
            our_repair_points: NULLABLE_INT,
            finished_early: {
              type: ["boolean", "null"],
              description:
                "True on a regular week whose boat reached the 10,000-fame line, false when it did not; null on a Colosseum week (no finish line), a week whose standings were never recorded, or a week still in progress (6.11.0: was computed as fame exactly 10,000, which a live-polled week never equals).",
            },
            finish_war_day: {
              type: ["integer", "null"],
              description:
                "The war day whose close carried the boat over the line, from the race's own day-by-day; null when the log does not hold the week or the boat did not finish.",
            },
            trophy_change: NULLABLE_INT,
          },
          required: ["season_id", "section_index", "is_colosseum", "finished"],
        },
      },
      history_starts_at: {
        type: "object",
        description:
          "The recording horizon, on both paths (6.15.0; the exact-week path used to drop it): the oldest week the record holds for the clan.",
        properties: { season_id: COUNT, section_index: COUNT },
      },
      member: TAG,
      member_weeks: {
        type: ["array", "null"],
        items: {
          type: "object",
          properties: {
            player_tag: TAG,
            name: { type: ["string", "null"] },
            season_id: COUNT,
            section_index: COUNT,
            points: NULLABLE_INT,
            decks_used: {
              ...NULLABLE_INT,
              description:
                "The game's own count of war decks the member used in the race week. Elixir serves only this weekly total: the API does not say which day a deck was played, and a war day's rollover cannot be placed reliably at Elixir's scale (9.0.1).",
            },
            boat_attacks: NULLABLE_INT,
            repair_points: NULLABLE_INT,
          },
          required: ["player_tag", "season_id", "section_index", "points"],
        },
      },
      standings: {
        type: "array",
        items: {
          type: "object",
          properties: {
            clan_tag: TAG,
            name: { type: ["string", "null"] },
            fame: NULLABLE_INT,
            period_points: NULLABLE_INT,
            rank: NULLABLE_INT,
            trophy_change: NULLABLE_INT,
            finish_time: { type: ["string", "null"] },
            clan_war_trophies: {
              type: ["integer", "null"],
              description:
                "The clan's WAR trophies (6.19.0). As the race payload carried them during the week, going into it: the week's own trophy_change is not included. The race payload's clanScore carries this, not the ~100x larger clan score a profile shows.",
            },
            repair_points: NULLABLE_INT,
          },
        },
      },
      days: {
        type: "array",
        description:
          "The exact week's day-by-day (periodLogs), the same rows as war_current.days_closed: progress_end is the API's capped value on a finishing day and progress_end_banked the banked one (6.15.0).",
      },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: ["clan_tag", "applied", "weeks", "notes", "docs", "meta"],
  },
  war_current: {
    type: "object",
    properties: {
      live_status: {
        type: "object",
        description:
          "With live: true: whether a fresh read was served or is pending (retry_after_s says when to call again), or state matchmaking: the read found the clan's new race not yet matched after a season roll, so there is no race yet (fetched_at, retry_after_s).",
      },
      clan_tag: TAG,
      season_id: COUNT,
      section_index: COUNT,
      is_colosseum: { type: "boolean" },
      day_kind: { type: ["string", "null"] },
      war_day: { type: ["integer", "null"] },
      next_war_day_opens_at: { type: ["string", "null"] },
      applied: { type: "object" },
      standings: {
        type: "array",
        items: {
          type: "object",
          properties: {
            participant_clan_tag: TAG,
            participant_name: { type: ["string", "null"] },
            fame: COUNT,
            period_points: {
              type: ["integer", "null"],
              description:
                "Score in the current war day; null when only finished history was captured.",
            },
            rank: { type: ["integer", "null"] },
            trophy_change: { type: ["integer", "null"] },
            finish_time: {
              type: ["string", "null"],
              description:
                "When the clan's boat crossed the line; null for a clan that has not (the API's epoch-zero sentinel is never served).",
            },
            clan_war_trophies: {
              type: ["integer", "null"],
              description:
                "The clan's WAR trophies going into this race, as the race payload carries them (6.19.0); not the ~100x larger clan score a profile shows.",
            },
            repair_points: { type: ["integer", "null"] },
          },
          required: ["participant_clan_tag", "fame", "period_points"],
        },
      },
      participants: { type: "array" },
      participants_count: COUNT,
      member_count: COUNT,
      members_not_in_race: { type: "array" },
      period: {
        type: "object",
        properties: {
          api_period_type: {
            type: ["string", "null"],
            description:
              "The API's own word for the day at the last race poll: training, warDay or colosseum (3.15.0).",
          },
        },
      },
      days_closed: {
        type: "array",
        description:
          "Full verbosity: the race's own day-by-day (periodLogs), one entry per closed war day (3.15.0).",
        items: {
          type: "object",
          properties: {
            war_day: { type: ["integer", "null"] },
            period_index: COUNT,
            standings: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  clan_tag: TAG,
                  name: { type: ["string", "null"] },
                  points_earned: NULLABLE_INT,
                  progress_start: NULLABLE_INT,
                  progress_end: {
                    type: ["integer", "null"],
                    description:
                      "The API's progressEndOfDay verbatim: capped at 10,000 on the day a boat finishes.",
                  },
                  progress_end_banked: {
                    type: ["integer", "null"],
                    description:
                      "What the boat had banked at the day's close (6.15.0): progress_start + progress_earned + progress_from_defenses on a capped finishing row, progress_end itself everywhere else. Walk this one.",
                  },
                  progress_earned: NULLABLE_INT,
                  end_of_day_rank: {
                    type: ["integer", "null"],
                    description:
                      "The API's endOfDayRank, 0-based; -1 means not yet ranked. rank is the 1-based reading.",
                  },
                  rank: {
                    type: ["integer", "null"],
                    description:
                      "1-based placement at day end, like every other rank here; null while unranked.",
                  },
                  defenses_remaining: NULLABLE_INT,
                  progress_from_defenses: NULLABLE_INT,
                },
                required: ["clan_tag"],
              },
            },
          },
          required: ["period_index", "standings"],
        },
      },
      race_finished_at: { type: ["string", "null"] },
      finish_war_day: {
        type: ["integer", "null"],
        description:
          "The war day whose close carried this clan's boat over the line (6.11.0); null while it has not finished or when the day-by-day log does not say. Decks used after it earn nothing, so on a finished week participants[].decks_used is not the denominator of a points-per-deck rate.",
      },
      decks_today: {
        type: ["object", "null"],
        description:
          "The day still being played, from the game's own decksUsedToday counter as the last race poll recorded it (9.1.2: no longer raised to war battles placed on the policy day).",
        properties: {
          day_kind: { type: "string", enum: ["training", "war"] },
          day_in_section: COUNT,
          training_day: { type: ["number", "null"] },
          war_day: { type: ["number", "null"] },
          race_finished_at: { type: ["string", "null"] },
          untouched: { type: "array" },
          partial: { type: "array" },
          finished: { type: "array" },
          counts: { type: "object" },
        },
      },
      decks_today_reason: {
        type: "string",
        enum: ["period_unknown", "war_day_over", "training_day"],
      },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: [
      "clan_tag",
      "season_id",
      "section_index",
      "day_kind",
      "war_day",
      "standings",
      "participants_count",
      "member_count",
      "members_not_in_race",
      "decks_today",
      "notes",
      "docs",
      "meta",
    ],
  },
};
