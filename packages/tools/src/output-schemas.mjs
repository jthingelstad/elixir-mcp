/** The registry validates responses and publishes these schemas in tools/list. */
import { battlesSchemas } from "./output-schemas/battles.mjs";
import { cardsSchemas } from "./output-schemas/cards.mjs";
import { clansSchemas } from "./output-schemas/clans.mjs";
import { elixirSchemas } from "./output-schemas/elixir.mjs";
import { gameSchemas } from "./output-schemas/game.mjs";
import { liveSchemas } from "./output-schemas/live.mjs";
import { playersSchemas } from "./output-schemas/players.mjs";
import { timelineSchemas } from "./output-schemas/timeline.mjs";
import { warSchemas } from "./output-schemas/war.mjs";

export const OUTPUT_SCHEMAS = {
  ...battlesSchemas,
  ...cardsSchemas,
  ...clansSchemas,
  ...elixirSchemas,
  ...gameSchemas,
  ...liveSchemas,
  ...playersSchemas,
  ...timelineSchemas,
  ...warSchemas,
};
