export const ISO = { type: "string", description: "ISO 8601 UTC instant." };

/** A subject's last-observed name beside its tag (6.4.0). */
export const NAME = {
  type: ["string", "null"],
  description: "Last-observed name; null when the record has none.",
};

export const DATE = { type: "string", description: "YYYY-MM-DD." };

export const TAG = {
  type: "string",
  description: "Clash Royale tag, e.g. #20JJJ2CCRU.",
};

export const RATE = {
  type: ["number", "null"],
  description: "0..1, three decimals; null when the denominator is zero.",
};

export const COUNT = { type: "integer" };

export const NULLABLE_INT = { type: ["integer", "null"] };

export const WINDOW_ECHO = {
  type: "object",
  description: "The window that applied and where it came from.",
  properties: {
    from: { type: ["string", "null"] },
    to: { type: ["string", "null"] },
    source: {
      type: "string",
      enum: ["argument", "default", "unbounded", "fixed", "season"],
    },
    timezone: { type: "string" },
    days: COUNT,
    // The season-grained tools (3.10.0): which season the window starts
    // in, every roll inside it, and the season's age at the window's end.
    season: {
      type: ["object", "null"],
      properties: {
        month: { type: "string" },
        war: COUNT,
        starts_at: { type: "string" },
        ends_at: { type: "string" },
      },
    },
    crosses: {
      type: "array",
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["season"] },
          at: { type: "string" },
          from_season: { type: ["object", "null"] },
          to_season: { type: "object" },
        },
        required: ["kind", "at", "to_season"],
      },
    },
    season_age_days: COUNT,
  },
  required: ["source"],
};

/** A point of a member's daily series: the day, the stamps that
 *  produced the row (null means that writer never touched it), and the
 *  metrics asked for. */
export const SERIES_POINT = {
  type: "object",
  properties: {
    day: DATE,
    iso_week: { type: "string" },
    kind: { type: "string", enum: ["daily", "pre_reset", "season_roll"] },
    observed_at: { type: ["string", "null"] },
    profile_observed_at: {
      type: ["string", "null"],
      description:
        "The profile poll that wrote the lifetime block; null on a roster-only day.",
    },
    roster_observed_at: {
      type: ["string", "null"],
      description:
        "The roster poll that wrote the clan columns; null when the roster never touched the row.",
    },
    source: { type: "string", enum: ["api", "elixir-bot"] },
    clan_tag: { type: ["string", "null"] },
  },
  required: ["kind", "source"],
};

export const NOTES = {
  type: "array",
  items: { type: "string" },
  description: "One-sentence caveats to repeat when quoting the numbers.",
};

export const DOCS = {
  type: "string",
  description: "page or page#section for elixir_docs / elixir://docs.",
};

export const META = {
  type: "object",
  description: "The envelope (docs: responses).",
  properties: {
    as_of: ISO,
    recorded_since: ISO,
    recording_active_since: ISO,
    freshness_seconds: { type: ["integer", "null"] },
    source_polls: { type: "object" },
    completeness_note: { type: "string" },
    timezone_applied: { type: "string" },
    feedback_responses_pending: COUNT,
    timeline_pending: COUNT,
    posts_pending: { type: "boolean" },
    quota: { type: "object" },
    request_id: { type: "string" },
    disclaimer: { type: "string" },
    contract_version: { type: "string" },
  },
  required: ["as_of", "disclaimer", "contract_version"],
};

export const DECK_CARD = {
  type: "object",
  properties: {
    id: COUNT,
    name: { type: "string" },
    form: {
      type: "string",
      enum: ["base", "evolution", "hero"],
      description:
        "The form the card was played as (5.0.0; the integer evolution key is retired).",
    },
  },
  required: ["id", "name", "form"],
};

/** The archetype on every deck object (6.5.0, design §4.2). */
export const ARCHETYPE = {
  type: "object",
  description:
    "Elixir's descriptive name for the deck's shape: win condition(s) and family, composed from the cards and their catalog costs. A noun, never a quality claim.",
  properties: {
    family: {
      type: "string",
      enum: [
        "beatdown",
        "control",
        "cycle",
        "bait",
        "bridge_spam",
        "siege",
        "unclassified",
      ],
    },
    win_conditions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: COUNT,
          name: { type: "string" },
          form: { type: "string", enum: ["base", "evolution", "hero"] },
        },
      },
    },
    secondary_win_conditions: {
      type: "array",
      description:
        "Every other attested win condition in the deck, by priority: what the label leaves out (a 'Miner control' carrying Goblin Barrel and Boss Bandit).",
    },
    named_by: {
      type: ["object", "null"],
      description:
        "With no win condition in the deck, the card the label leads with (Rune Giant beatdown) - a tank of a chip push, not a win condition; null otherwise.",
    },
    label: {
      type: "string",
      description:
        '"<win condition(s)> <family>" with the win condition\'s form said as players say it (Evo Royal Hogs bridge spam); the bare family when no attested win condition is in the deck.',
    },
    average_elixir: { type: ["number", "null"] },
    basis: { type: "string" },
    grammar_version: { type: "string" },
    roles_version: {
      type: ["string", "null"],
      description:
        "The vocabulary's version (the cr-agent-api-docs commit time the card roles were imported from); null when none is imported.",
    },
  },
  required: ["family", "win_conditions", "label", "average_elixir"],
};

/** The denominator beside every win_rate (15.5.0): Elixir's one
 *  definition of the rate (record/win-rate-sql). */
export const DECIDED_BATTLES = {
  ...COUNT,
  description:
    "The head-to-head wins and losses win_rate is over (15.5.0): a boat battle has no live opponent and a draw no winner, so both are in battles and neither is here.",
};

export const WIN_RATE = {
  ...RATE,
  description:
    "Decided wins over decided_battles, 0..1 to three decimals; null when decided_battles is 0. One definition on every tool: boat battles and draws are never in it.",
};

export const RECORD = {
  battles: COUNT,
  wins: COUNT,
  losses: COUNT,
  draws: COUNT,
  decided_battles: DECIDED_BATTLES,
  win_rate: WIN_RATE,
};

/** Battles by mode group: { ladder: {battles, wins, losses}, war: ... }. */
export const MODE_SPLIT = {
  type: "object",
  description:
    "The row's battles by mode group (ladder, ranked, war, casual, challenge, event, tournament), each with battles, wins and losses.",
  additionalProperties: {
    type: "object",
    properties: { battles: COUNT, wins: COUNT, losses: COUNT },
  },
};

export const LEVEL_GAP = {
  type: ["number", "null"],
  description:
    "Mean of this side's deck-average card level minus the opposing side's, two decimals; positive = outlevelled them. null when no battle had both levels.",
};

/** The Trophy Road floor a player stood on in a window (3.13.0). */
export const TROPHY_FLOOR = {
  type: "object",
  description:
    "The Trophy Road floor the player stood on in the window (3.13.0): present when the window holds ladder battles and the arena's floor is known. floored is true when a loss touched it, and then net_trophies counts wins in full and those losses at zero. floor is the floor stood on MOST RECENTLY, with its own on_floor_losses and losses_landing_on_floor; floors[] (6.21.0) is every floor the window stood on, each with its own counts and last time.",
  properties: {
    floor: COUNT,
    arena: {
      type: ["object", "null"],
      properties: { id: NULLABLE_INT, name: { type: "string" } },
    },
    source: {
      type: "string",
      enum: ["losses_on_floor", "arena_snapshots"],
    },
    floored: { type: "boolean" },
    on_floor_losses: COUNT,
    losses_landing_on_floor: COUNT,
    ladder_battles: COUNT,
    floors: {
      type: "array",
      items: {
        type: "object",
        properties: {
          floor: COUNT,
          on_floor_losses: COUNT,
          losses_landing_on_floor: COUNT,
          last_at: ISO,
        },
      },
    },
    trophy_range: {
      type: "object",
      description:
        "The trophies the player LANDED on after each ladder battle in the window (starting trophies plus the change): where they stood, not where a deck was played. A deck's trophy_range (top_deck, best_deck) is its battles' STARTING trophies, so the two can differ by a battle's change (feedback #172).",
      properties: { lowest: COUNT, highest: COUNT },
    },
  },
  required: ["floor", "floored", "on_floor_losses"],
};

export const closed = (properties, required = Object.keys(properties)) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
});

export const nullable = (schema) => ({
  ...schema,
  type: [schema.type, "null"],
});

export const STR_OR_NULL = { type: ["string", "null"] };
