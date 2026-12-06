import { NOTES, DOCS, META } from "./shared.mjs";

export const liveSchemas = {
  live_fetch: {
    type: "object",
    description:
      "The Clash Royale API's own payload for the path asked, fetched now through a collector, plus live_status; the shape is the API's, not the record's.",
    properties: {
      applied: { type: "object" },
      live_status: {
        type: "object",
        description:
          "state fresh with fetched_at, or matchmaking (a currentriverrace read of a race not yet matched after a season roll: no race yet) with fetched_at and retry_after_s.",
      },
      payload: {},
      docs: DOCS,
      meta: META,
      notes: NOTES,
    },
    required: ["meta", "notes", "docs"],
  },
};
