import { NOTES, DOCS, META } from "./shared.mjs";

export const cardsSchemas = {
  cards_archetype: {
    type: "object",
    description:
      "Three shapes by argument: name -> resolved {family, win_conditions (form when the name said one), label, aliases}; cards -> archetype; neither -> the vocabulary (families, win conditions, aliases, version).",
    properties: {
      applied: { type: "object" },
      resolved: { type: "object" },

      archetype: { type: "object" },

      version: { type: "object" },
      docs: DOCS,
      meta: META,
      notes: NOTES,
    },
    required: ["meta", "notes", "docs"],
  },
  cards_catalog: {
    type: "object",
    properties: {
      applied: { type: "object" },
      as_of: { type: ["string", "null"] },
      cards: {
        type: "array",
        items: {
          type: "object",
          properties: {
            elixirCost: { type: ["number", "null"] },
            forms_available: { type: "array" },
            iconUrls: { type: "object" },
            art: {
              type: "object",
              description:
                "Each form's image on Elixir's own origin, a byte-identical copy of the iconUrls icon, when ids or query name the cards (11.5.2).",
            },
            id: { type: ["number", "null"] },
            maxEvolutionLevel: { type: ["number", "null"] },
            maxLevel: { type: ["number", "null"] },
            maxLevelRarityScale: { type: ["number", "null"] },
            name: { type: ["string", "null"] },
            rarity: { type: ["string", "null"] },
            type: { type: ["string", "null"] },
          },
        },
      },
      docs: DOCS,
      fetched_at: { type: ["string", "null"] },
      meta: META,
      notes: NOTES,
      tower_troops: {
        type: "array",
        items: {
          type: "object",
          properties: {
            forms_available: { type: "array" },
            id: { type: ["number", "null"] },
            name: { type: ["string", "null"] },
            rarity: { type: ["string", "null"] },
            type: { type: ["string", "null"] },
          },
        },
      },
    },
    required: [
      "applied",
      "as_of",
      "cards",
      "docs",
      "fetched_at",
      "meta",
      "notes",
      "tower_troops",
    ],
  },
};
