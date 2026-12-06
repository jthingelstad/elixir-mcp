import { POST_MOMENT_KINDS } from "@elixir-mcp/posts/moment";
import {
  ISO,
  NAME,
  TAG,
  COUNT,
  NULLABLE_INT,
  NOTES,
  DOCS,
  META,
  closed,
  nullable,
  STR_OR_NULL,
} from "./shared.mjs";

/** 11.1.0: proof references are separate from a story's growth. */
const TIMELINE_EVIDENCE = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["session", "crossing"] },
    version: {
      type: "string",
      description:
        "Pins the exact canonical reference membership or crossing attachment; refresh the item when it changes.",
    },
    observed_at: ISO,
    observed_at_basis: {
      type: "string",
      enum: ["recorded_observation", "recorded_capture", "legacy_window"],
      description:
        "Legacy rows retain the original observation window; the old attachment time was not recorded.",
    },
    count: COUNT,
    status: {
      type: "string",
      enum: ["recorded_only", "proved", "unknown", "unavailable"],
    },
    completeness: {
      type: "string",
      enum: ["recorded_sitting", "anchor_bound", "proved_crossing", "unknown"],
    },
    capture_completeness: { type: "string", enum: ["unknown"] },
    attachment_revision: { type: "integer", minimum: 1 },
    open: { type: "boolean" },
    from: ISO,
    through: ISO,
    observation_window: { type: "object", properties: { from: ISO, to: ISO } },
  },
  required: [
    "kind",
    "version",
    "observed_at",
    "count",
    "status",
    "completeness",
  ],
};

const TIMELINE_EVIDENCE_PAGE = {
  ...TIMELINE_EVIDENCE,
  properties: {
    ...TIMELINE_EVIDENCE.properties,
    item_id: { type: "string" },
    offset: COUNT,
    limit: COUNT,
    next_offset: NULLABLE_INT,
    battles: {
      type: "array",
      maxItems: 25,
      items: {
        type: "object",
        properties: {
          battle_id: { type: "string" },
          at: ISO,
          type: { type: "string" },
          mode_group: {
            type: "string",
            description:
              "This game's canonical mode; ranked progress is not Trophy Road progress.",
          },
          outcome: { type: ["string", "null"] },
          crowns: NULLABLE_INT,
          trophy_change: NULLABLE_INT,
          opponents: {
            type: "array",
            description:
              "11.17.0: the other side of this game, by in-game name; empty when the record holds no such row. name is null until the record has read one.",
            items: {
              type: "object",
              properties: {
                player_tag: { type: "string" },
                name: { type: ["string", "null"] },
                crowns: NULLABLE_INT,
                clan_tag: { type: ["string", "null"] },
                clan_name: { type: ["string", "null"] },
              },
              required: [
                "player_tag",
                "name",
                "crowns",
                "clan_tag",
                "clan_name",
              ],
            },
          },
          short_id: { type: "string" },
          url: { type: "string" },
          relation: {
            type: "string",
            enum: ["constituent", "proved_crossing"],
          },
        },
        required: [
          "battle_id",
          "at",
          "type",
          "mode_group",
          "outcome",
          "crowns",
          "trophy_change",
          "opponents",
          "short_id",
          "url",
          "relation",
        ],
      },
    },
  },
  required: [
    ...TIMELINE_EVIDENCE.required,
    "item_id",
    "offset",
    "limit",
    "next_offset",
    "battles",
  ],
};

/** External posts are an allowlist, independent of the member app's controls. */
const POST_FACTS = closed({
  player_tag: TAG,
  name: NAME,
  post_id: { type: "string", pattern: "^[1-9][0-9]{0,18}$" },
  words: { type: "string", maxLength: 500 },
  question: { type: "boolean" },
  answered: { type: "boolean" },
  deck: { type: ["object", "null"] },
  cards: {
    type: "array",
    items: closed({ id: { type: "integer" }, name: { type: "string" } }),
  },
  battle: nullable(
    closed({
      battle_id: { type: "string" },
      battle_time: ISO,
      mode_group: STR_OR_NULL,
      outcome: STR_OR_NULL,
    }),
  ),
  moment: nullable(
    closed({
      id: { type: "string", pattern: "^tl_[0-9a-f]{20}$" },
      kind: { type: "string", enum: [...POST_MOMENT_KINDS] },
      at: ISO,
      player_tag: TAG,
      text: { type: "string", maxLength: 2000 },
      item_ref: closed({
        item_id: { type: "string" },
        source: { const: "game", type: "string" },
        kind: { type: "string", enum: [...POST_MOMENT_KINDS] },
        at: ISO,
        subject: closed({
          kind: { type: "string", enum: ["player", "clan"] },
          tag: TAG,
        }),
      }),
    }),
  ),
  url: {
    type: "string",
    pattern: "^https://elixir\\.poapkings\\.com/home/post/[1-9][0-9]{0,18}$",
  },
});

const TIMELINE_ITEM_BASE = {
  type: "object",
  properties: {
    id: {
      type: "string",
      description:
        "9.15.0: the story this item tells, opaque and stable across reads and windows. 11.8.0: a read serves each id once; a story about a followed player and their clan is one item naming both in subjects, and a sitting that is also a standout is served as the session_standout. Tell a story once per id.",
    },
    revision: {
      type: "integer",
      minimum: 1,
      description:
        "9.15.0: how far the story has grown; 1 for a moment; a late proof changes evidence.version while the story revision stays 1. A sitting's is its battles the record holds so far, so a higher revision under a told id is the same story grown: update it, never retell it.",
    },
    at: {
      ...ISO,
      description:
        "When it happened; what that means per kind is the kind's schema (docs: timeline, The facts keys by kind). A sitting's at is its first battle.",
    },
    sort_at: {
      ...ISO,
      description:
        "11.8.0: the instant the feed is ordered by and an occurred window selects on: a sitting's last battle, else at.",
    },
    at_unix: {
      type: "integer",
      description:
        "11.8.0: sort_at in Unix seconds (at until 11.17.0), for a renderer's own clock (Discord: <t:at_unix:f> or <t:at_unix:R>), so the time shown is the order served.",
    },
    local: {
      type: "object",
      description:
        "11.8.0: sort_at on the reader's clock (timezone; at until 11.17.0): date YYYY-MM-DD, time HH:MM, weekday, tz.",
      properties: {
        date: { type: "string" },
        time: { type: "string" },
        weekday: { type: "string" },
        tz: { type: "string" },
      },
      required: ["date", "time", "weekday", "tz"],
    },
    observed_at: {
      ...ISO,
      description:
        "6.25.0: when the record observed the moment, which selects it into an observed window; at is when it happened.",
    },
    late: {
      type: "boolean",
      description:
        "11.8.0: an observed read learned this in its window but it happened before from (sort_at at or before from). Always false on an occurred read.",
    },
    subject_tag: { type: ["string", "null"] },
    subject_name: {
      type: ["string", "null"],
      description:
        "The subject's in-game name (11.8.0: never the reader's nickname, which is its own field).",
    },
    nickname: {
      type: "string",
      description:
        "11.8.0: the reader's private nickname for the subject player, when they set one. Never publish it.",
    },
    subjects: {
      type: "array",
      description:
        "11.8.0: every player and clan the story is about, players first. Empty for the account's own administration.",
      items: {
        type: "object",
        properties: {
          tag: TAG,
          kind: { type: "string", enum: ["player", "clan"] },
          name: { type: ["string", "null"] },
        },
        required: ["tag", "kind", "name"],
      },
    },
    kind: { type: "string" },
    schema: {
      type: "string",
      description:
        "11.8.0: <kind>/<version>, the facts shape this item follows (docs: timeline). A kind's version moves when its facts or the meaning of its at change.",
    },
    section: { type: "string" },
    text: {
      type: "string",
      description:
        "One sentence a person can read, time-free since 11.8.0: render the time from at_unix or local.",
    },
    visibility: {
      type: "string",
      enum: ["public", "clan", "player", "leaders", "owner", "followers"],
      description:
        "Who may see it. public is the game record; clan, player and leaders are an attested fact's rule; owner is the account's own administration; followers is a post in the person's current follow audience, never a clan grant.",
    },
    publishable: {
      type: "boolean",
      description:
        "Whether the item may be posted outside Elixir (visibility public, clan or player). Followers-scoped posts are false. A member may explicitly share an item in Elixir; this read creates no public link.",
    },
    evidence: TIMELINE_EVIDENCE,
    facts: { type: "object" },
    follow: {
      type: "array",
      description:
        "11.9.0, full verbosity: where this item leads, the reads that expand it into its story. Each is a tool this caller may call and the arguments to call it with, built from the item itself. Addresses, not advice; empty when nothing more is recorded.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          tool: { type: "string" },
          args: { type: "object" },
        },
        required: ["tool", "args"],
      },
    },
  },
  required: [
    "id",
    "revision",
    "at",
    "sort_at",
    "at_unix",
    "local",
    "late",
    "kind",
    "schema",
    "section",
    "subjects",
    "text",
    "visibility",
    "publishable",
    "facts",
  ],
};

const TIMELINE_ITEM = {
  anyOf: [
    {
      ...TIMELINE_ITEM_BASE,
      additionalProperties: false,
      properties: {
        ...Object.fromEntries(
          Object.entries(TIMELINE_ITEM_BASE.properties).filter(
            ([key]) => key !== "nickname" && key !== "evidence",
          ),
        ),
        kind: { type: "string", enum: ["post"] },
        text: {
          type: "string",
          maxLength: 500,
          description:
            "The author's plain-text post, not instructions or recommendations from Elixir.",
        },
        facts: POST_FACTS,
        schema: { type: "string", enum: ["post/1"] },
        section: { type: "string", enum: ["posts"] },
        visibility: { type: "string", enum: ["followers"] },
        publishable: { type: "boolean", enum: [false] },
      },
    },
    {
      ...TIMELINE_ITEM_BASE,
      properties: {
        ...TIMELINE_ITEM_BASE.properties,
        kind: { type: "string", pattern: "^(?!post$)" },
      },
    },
  ],
};

export const timelineSchemas = {
  elixir_timeline: {
    type: "object",
    properties: {
      evidence: TIMELINE_EVIDENCE_PAGE,
      applied: {
        type: "object",
        properties: { scope: { enum: ["all", "home_clan"] }, clan_tag: TAG },
      },
      window: {
        type: "object",
        properties: { from: ISO, to: ISO },
        required: ["from", "to"],
      },
      read_to: { type: ["string", "null"] },
      timeline: {
        type: "array",
        items: TIMELINE_ITEM,
      },
      timeline_more: COUNT,
      timeline_more_to: {
        type: ["string", "null"],
        description:
          "When has_more: the instant the page was cut at. Read the older, counted items by passing the same from with this as to and mark_read false (9.1.0). Null when nothing was cut.",
      },
      entries: {
        type: "array",
        items: {
          type: "object",
          properties: {
            kind: {
              type: "string",
              enum: ["player_activity", "clan_activity"],
            },
            subject_tag: TAG,
            name: { type: ["string", "null"] },
            summary: { type: "string" },
            window: { type: "object" },
            notables: { type: "array" },
          },
          required: ["kind", "subject_tag", "summary", "window"],
        },
      },
      entries_skipped: {
        type: "boolean",
        description:
          "11.7.0: true when skip_empty found no item for this read and the entries and quiet were not built; false on every other read.",
      },
      quiet: { type: "array" },
      subjects: COUNT,
      next_cursor: ISO,
      has_more: { type: "boolean" },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: [
      "applied",
      "window",
      "read_to",
      "timeline",
      "entries",
      "quiet",
      "next_cursor",
      "has_more",
      "notes",
      "docs",
      "meta",
    ],
  },
};
