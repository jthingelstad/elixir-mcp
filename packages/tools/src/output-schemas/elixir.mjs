import { FEEDBACK_STATUSES } from "@elixir-mcp/contracts";
import {
  ISO,
  TAG,
  COUNT,
  NOTES,
  DOCS,
  META,
  closed,
  nullable,
} from "./shared.mjs";

export const elixirSchemas = {
  elixir_my_players: {
    type: "object",
    properties: {
      players: {
        type: "array",
        items: {
          type: "object",
          properties: {
            player_tag: TAG,
            name: { type: ["string", "null"] },
            relationship: { type: ["string", "null"] },
            is_primary: { type: "boolean" },
            claim_status: { type: ["string", "null"] },
            clan_tag: { type: ["string", "null"] },
            clan_role: { type: ["string", "null"] },
            clan_name: {
              type: ["string", "null"],
              description: "The clan's name beside clan_tag (7.1.11).",
            },
            recording: { type: "string" },
            notify: { type: ["boolean", "null"] },
          },
        },
      },
      docs: DOCS,
      meta: META,
      notes: NOTES,
    },
    required: ["players", "meta", "notes", "docs"],
  },
  elixir_follow_player: {
    type: "object",
    description:
      "One shape per action: add (added, relationship, recording, notify, recording_started, slot), remove (recording_stopped, primary_player_tag), notify_on / notify_off (notify).",
    properties: {
      applied: { type: "object" },
      player_tag: TAG,
      added: { type: "boolean" },
      relationship: { type: "string" },
      recording: { type: "string" },
      notify: { type: "boolean" },
      recording_started: { type: "boolean" },
      slot: {
        type: "object",
        description:
          "What this follow costs in your player slots: took (this add spent one), free (the player takes none, because Elixir already records them), free_because (in_recorded_clan: a member of a clan recorded at comprehensive scope; followed_by_others: another account followed them first; null when not free), used and limit (null is unlimited) after the add.",
        properties: {
          took: { type: "boolean" },
          free: { type: "boolean" },
          free_because: {
            type: ["string", "null"],
            enum: ["in_recorded_clan", "followed_by_others", null],
          },
          used: { type: "integer" },
          limit: { type: ["integer", "null"] },
        },
        required: ["took", "free", "free_because", "used", "limit"],
      },
      recording_stopped: { type: "boolean" },
      primary_player_tag: { type: ["string", "null"] },
      linked: {
        type: "object",
        description:
          "Linked follows, on a person's friend follow of a player another account verified: that account is followed too, and so is each player it verified. followed lists the players this added; skipped those it could not take, each with a reason (no_free_slot, no_own_player). Absent when the player links no account.",
        properties: {
          followed: { type: "array", items: TAG },
          skipped: {
            type: "array",
            items: {
              type: "object",
              properties: {
                player_tag: TAG,
                reason: { type: "string" },
              },
              required: ["player_tag", "reason"],
            },
          },
        },
        required: ["followed", "skipped"],
      },
      unfollowed: {
        type: "array",
        items: TAG,
        description:
          "On remove of a player followed through its verifying account: the link ended, so these players were unfollowed with it.",
      },
      docs: DOCS,
      meta: META,
      notes: NOTES,
    },
    required: ["applied", "player_tag", "meta", "notes", "docs"],
  },
  elixir_follow_clan: {
    type: "object",
    description:
      "One shape per action: add (added, recording, notify), remove (removed, recording_stopped), notify_on / notify_off (notify).",
    properties: {
      applied: { type: "object" },
      clan_tag: TAG,
      added: { type: "boolean" },
      removed: { type: "boolean" },
      recording: { type: "string" },
      notify: { type: "boolean" },
      recording_stopped: { type: "boolean" },
      docs: DOCS,
      meta: META,
      notes: NOTES,
    },
    required: ["applied", "clan_tag", "meta", "notes", "docs"],
  },
  elixir_nickname: {
    type: "object",
    properties: {
      applied: { type: "object" },
      player_tag: TAG,
      nickname: { type: ["string", "null"] },
      cleared: { type: "boolean" },
      docs: DOCS,
      meta: META,
      notes: NOTES,
    },
    required: ["applied", "player_tag", "docs", "meta", "notes"],
  },
  elixir_send_feedback: {
    type: "object",
    properties: {
      ok: { type: "boolean" },
      feedback_id: { type: ["number", "string"] },
      category: { type: "string" },
      applied: { type: "object" },
      request_id: { type: "string" },
      request_ids: { type: "array", items: { type: "string" } },
      docs: DOCS,
      meta: META,
      notes: NOTES,
    },
    required: ["ok", "feedback_id", "meta", "notes", "docs"],
  },
  elixir_collectors: {
    type: "object",
    properties: {
      collectors: {
        type: "array",
        items: {
          type: "object",
          properties: {
            card: { type: ["string", "null"] },
            last_seen: { type: ["string", "null"] },
            last_success: { type: ["string", "null"] },
            lifecycle: { type: ["string", "null"] },
            name: { type: ["string", "null"] },
            silent_since: { type: ["string", "null"] },
            status: { type: ["string", "null"] },
          },
        },
      },
      docs: DOCS,
      meta: META,
      notes: NOTES,
    },
    required: ["collectors", "docs", "meta", "notes"],
  },
  elixir_docs: {
    type: "object",
    properties: {
      docs: DOCS,
      applied: { type: "object" },
      corpus_built_at: { type: ["string", "null"] },
      fallback: { type: ["boolean", "null"] },
      markdown: { type: ["string", "null"] },
      matches: {
        type: "array",
        items: {
          type: "object",
          properties: {
            excerpt: { type: ["string", "null"] },
            hits: { type: ["number", "null"] },
            in_section: { type: ["string", "null"] },
            section: { type: ["string", "null"] },
            slug: { type: ["string", "null"] },
            title: { type: ["string", "null"] },
            words_matched: { type: ["number", "null"] },
          },
        },
      },
      meta: META,
      notes: NOTES,
      pages: {
        type: "array",
        items: {
          type: "object",
          properties: {
            group: { type: ["string", "null"] },
            lede: { type: ["string", "null"] },
            sections: { type: "array" },
            slug: { type: ["string", "null"] },
            title: { type: ["string", "null"] },
            url: { type: ["string", "null"] },
          },
        },
      },
      query: { type: ["string", "null"] },
      section: { type: ["string", "null"] },
      section_slug: { type: ["string", "null"] },
      slug: { type: ["string", "null"] },
      title: { type: ["string", "null"] },
      url: { type: ["string", "null"] },
    },
    required: ["meta", "notes", "docs"],
  },
  elixir_examples: {
    type: "object",
    properties: {
      docs: DOCS,
      corpus_built_at: { type: ["string", "null"] },
      examples: {
        type: "array",
        items: {
          type: "object",
          properties: {
            group: { type: ["string", "null"] },
            lede: { type: ["string", "null"] },
            slug: { type: ["string", "null"] },
            title: { type: ["string", "null"] },
            tools: { type: "array" },
            url: { type: ["string", "null"] },
          },
        },
      },
      meta: META,
      notes: NOTES,
    },
    // The index has examples; a selected example returns its transcript
    // instead. Both are documented shapes of this one tool.
    required: ["corpus_built_at", "meta", "notes", "docs"],
  },
  elixir_updates: {
    type: "object",
    properties: {
      docs: DOCS,
      applied: { type: "object" },
      corpus_built_at: { type: ["string", "null"] },
      entries: {
        type: "array",
        items: {
          type: "object",
          properties: {
            body: { type: ["string", "null"] },
            date: { type: ["string", "null"] },
            title: { type: ["string", "null"] },
          },
        },
      },
      meta: META,
      notes: NOTES,
      total: { type: ["number", "null"] },
    },
    required: [
      "applied",
      "corpus_built_at",
      "entries",
      "meta",
      "notes",
      "total",
      "docs",
    ],
  },
  elixir_my_feedback: {
    type: "object",
    properties: {
      applied: { type: "object" },
      feedback: {
        type: "array",
        description:
          "Newest first. verbosity compact (11.10.0) serves the listing fields only: title in place of message, has_response in place of response.",
        items: {
          type: "object",
          properties: {
            feedback_id: {
              type: "string",
              description:
                "The id as a decimal string (a bigint on the wire); pass it back as given.",
            },
            created_at: ISO,
            surface: { type: ["string", "null"] },
            area: { type: ["string", "null"] },
            category: { type: ["string", "null"] },
            message: { type: "string" },
            title: {
              type: "string",
              description:
                "compact: the message's first line, cut to 120 characters.",
            },
            refs: { type: "array", items: { type: "object" } },
            follows_id: { type: ["string", "null"] },
            related_ids: {
              type: "array",
              items: { type: "string" },
              description:
                "compact: your own items this one names as related (refs of kind feedback).",
            },
            followed_by: {
              type: "array",
              items: { type: "string" },
              description: "feedback_id reads: your items that reply to it.",
            },
            related_by: {
              type: "array",
              items: { type: "string" },
              description:
                "feedback_id reads: your items that name it as related.",
            },
            status: {
              type: "string",
              enum: [...FEEDBACK_STATUSES],
            },
            response: { type: ["string", "null"] },
            has_response: { type: "boolean" },
            responded_at: { type: ["string", "null"] },
            shipped_in: {
              type: ["string", "null"],
              description: "The contract version that shipped it, when done.",
            },
            related_tools: {
              type: ["array", "null"],
              items: { type: "string" },
            },
          },
          required: [
            "feedback_id",
            "created_at",
            "status",
            "responded_at",
            "shipped_in",
          ],
        },
      },
      total: COUNT,
      next_offset: {
        type: ["integer", "null"],
        description: "Pass as offset for the next page; null at the end.",
      },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: ["feedback", "total", "next_offset", "notes", "docs", "meta"],
  },
  elixir_coverage: {
    type: "object",
    properties: {
      player_tag: TAG,
      polls: { type: "array" },
      battles: {
        type: "object",
        properties: {
          recorded_appearances: COUNT,
          first_recorded: { type: ["string", "null"] },
          last_recorded: { type: ["string", "null"] },
        },
        required: ["recorded_appearances"],
      },
      snapshots: {
        type: "object",
        properties: { first_date: { type: ["string", "null"] } },
      },
      observation_intervals: { type: "array" },
      completeness_last_7_days: {
        type: "object",
        description:
          "Measured intervals plus the explicit unmeasured tail after the latest profile snapshot.",
        properties: {
          average_ratio: {
            type: ["number", "null"],
            description:
              "Captured over expected battles across the measured intervals, weighted by expected battles, three decimals (a number since 4.0.0); null with no measured interval.",
          },
          incomplete_intervals: { type: ["integer", "null"] },
          measured_intervals: COUNT,
          measured_span: { type: ["object", "null"] },
          measured_hours: { type: ["number", "null"] },
          unmeasured_tail_hours: {
            type: ["number", "null"],
            description:
              "Hours since the latest profile snapshot; not included in average_ratio.",
          },
          unknown_intervals: COUNT,
        },
        required: [
          "average_ratio",
          "incomplete_intervals",
          "measured_intervals",
          "measured_span",
          "measured_hours",
          "unmeasured_tail_hours",
          "unknown_intervals",
        ],
      },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: [
      "player_tag",
      "polls",
      "battles",
      "snapshots",
      "notes",
      "docs",
      "meta",
    ],
  },
  elixir_cheers: {
    type: "object",
    properties: {
      player_tag: nullable(TAG),
      total: {
        ...COUNT,
        description: "Cheers other people gave, over every item listed.",
      },
      items: {
        type: "array",
        items: closed({
          id: { type: "string" },
          kind: { type: "string" },
          at: { type: ["string", "null"] },
          text: { type: "string" },
          cheers: {
            type: "object",
            additionalProperties: { type: "integer" },
            description:
              "Count per cheer, keyed by its id (one of twenty: well_played, on_fire, royal, wow, ha, grind, love_it, good_game, congrats, clutch, high_five, champion, nailed_it, climbing, big_brain, ice_cold, close_one, lucky, fun_to_watch, getting_better); only the cheers given. Never who.",
          },
        }),
      },
      applied: { type: "object" },
      notes: NOTES,
      docs: DOCS,
      meta: META,
    },
    required: [
      "player_tag",
      "total",
      "items",
      "applied",
      "notes",
      "docs",
      "meta",
    ],
  },
};
