/** A public projection, never a serialized signed-in feed response.
 * New/unknown kinds fail closed until their source schema is declared.
 * All attested Clan state stays signed-in, regardless of who shared it.
 */
import { readPostMoment } from "@elixir-mcp/posts/moment";
import { ATTESTED_FACT_TYPES } from "@elixir-mcp/contracts";
import { TIMELINE_KIND_SCHEMAS } from "@elixir-mcp/tools/activity/schemas";
import { recapItemId } from "./paths.mjs";

const PEOPLE = new Set(["player_verified", "stamp_earned", "place_set"]);
export const PRIVATE =
  /nickname|email|account|passport|comment|cheer|following|location|latitude|longitude|hold|note|secret|token|report|moderation|can_/i;
const pick = (value, keys) =>
  Object.fromEntries(
    keys
      .filter((key) => value?.[key] !== undefined)
      .map((key) => [key, clean(value[key])]),
  );
function clean(value) {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(clean);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !PRIVATE.test(key))
        .map(([key, v]) => [key, clean(v)]),
    );
  return value;
}
export function shareableItem(it) {
  if (
    !it ||
    typeof it.kind !== "string" ||
    !/^tl_[0-9a-f]{20}$/.test(String(it.id ?? ""))
  )
    return false;
  if (
    it.section === "account" ||
    it.section === "attested" ||
    Object.hasOwn(ATTESTED_FACT_TYPES, it.kind)
  )
    return false;
  if (
    it.kind === "account" ||
    it.kind?.startsWith("account_") ||
    it.kind === "battle_highlight"
  )
    return false;
  if (it.kind === "battle")
    return it.visibility === "public" && Boolean(it.battle?.id);
  if (it.kind === "post") return Boolean(it.post) && !it.post.status;
  if (it.section === "account" || it.section === "attested") return false;
  if (it.section === "people") return PEOPLE.has(it.kind);
  return (
    it.visibility === "public" && Object.hasOwn(TIMELINE_KIND_SCHEMAS, it.kind)
  );
}
export function publicItem(it) {
  if (!shareableItem(it)) return null;
  const out = pick(it, [
    "id",
    "kind",
    "section",
    "at",
    "sort_at",
    "observed_at",
    "revision",
    "spark",
    "scores",
    "text",
    "subject_tag",
    "subject_name",
    "avatar_card_id",
    "deck",
    "moment_card",
    "moment_cards",
    "badge_art",
  ]);
  out.subjects = (it.subjects ?? []).map((s) =>
    pick(s, ["kind", "tag", "name"]),
  );
  if (it.kind === "battle") {
    Object.assign(out, pick(it, ["battle", "sides", "games", "score"]));
    delete out.battle.url;
    delete out.battle.image;
  } else if (it.kind === "post") {
    out.post = pick(it.post, [
      "text",
      "question",
      "deck",
      "cards",
      "battle",
      "versus",
      "edited",
    ]);
    // Links to a battle or another record are member destinations, never
    // an anonymous way to walk beyond this one item.
    out.post.moment = readPostMoment(it.post.moment);
    out.post.author = pick(it.post.author, ["player_tag", "name"]);
    if (out.post.battle) delete out.post.battle.url;
  } else if (it.section === "people") {
    out.facts = pick(it.facts, ["player_tag", "name", "relationship"]);
    if (it.kind === "stamp_earned")
      out.facts.stamps = (it.facts?.stamps ?? []).map((s) =>
        pick(s, ["id", "stamp_id", "name", "title", "level", "icon"]),
      );
  } else {
    const schema = TIMELINE_KIND_SCHEMAS[it.kind];
    out.facts = pick(it.facts, [...schema.facts, ...(schema.optional ?? [])]);
  }
  return out;
}

/**
 * A player's year recap, shared (0325; Jamie, 2026-12-06: "we're fine
 * sharing all this... It's the intention"): the stored recap's game facts
 * and the player's game name, with the catalog's names and the mirror's
 * art paths for the cards and badges it shows. Never an account fact, a
 * nickname or an email: the reader (services/web-api year-recap-view)
 * reads none, and the same key filter as every shared item runs over the
 * facts all the same. Null without a subject, a year or facts.
 */
export function publicRecap(recap) {
  const id = recapItemId("player", recap?.player_tag, recap?.year);
  if (!id || !recap.facts || typeof recap.facts !== "object") return null;
  return {
    id,
    kind: "year_recap",
    year: recap.year,
    subject_tag: recap.player_tag,
    subjects: [
      {
        kind: "player",
        tag: recap.player_tag,
        ...(recap.name ? { name: recap.name } : {}),
      },
    ],
    recap: clean(recap.facts),
    cards: (recap.cards ?? []).map((c) => pick(c, ["id", "name"])),
    badge_art: (recap.badge_art ?? []).map((b) =>
      pick(b, ["name", "level", "art"]),
    ),
    mastery_cards: (recap.mastery_cards ?? []).map((m) =>
      pick(m, ["badge", "card_id"]),
    ),
    ...finalFlag(recap),
  };
}

/** `final: true` once the year's freeze stamped the row (2026-12-06), so
 *  a shared page says "Final" as the app does; nothing before. A flag,
 *  never the stamp. */
const finalFlag = (recap) => (recap?.frozen_at ? { final: true } : {});

/**
 * A clan's year recap as a shared link shows it (0325, 2026-12-06): the
 * clan's facts as the nightly run stored them, its current members' lines
 * and roster by game name, the awards it granted them, and the war cards'
 * names. Never `your_part` (the reader's own, computed when read), anyone
 * who has left (the view, readClanRecapView, keeps current members only),
 * or Clan state: the facts hold none, and the same key filter as every
 * shared item runs over them all the same. Null without a subject, a year
 * or facts.
 */
export function publicClanRecap(recap) {
  const id = recapItemId("clan", recap?.clan_tag, recap?.year);
  if (!id || !recap.facts || typeof recap.facts !== "object") return null;
  // The reader's own part is theirs alone, never on a link.
  const facts = { ...recap.facts };
  delete facts.your_part;
  return {
    id,
    kind: "year_recap",
    year: recap.year,
    subject_kind: "clan",
    subject_tag: recap.clan_tag,
    subjects: [
      {
        kind: "clan",
        tag: recap.clan_tag,
        ...(recap.name ? { name: recap.name } : {}),
        ...(Number.isInteger(recap.badge_id)
          ? { badge_id: recap.badge_id }
          : {}),
      },
    ],
    recap: clean(facts),
    players: (recap.players ?? []).map((p) => pick(p, ["tag", "name"])),
    cards: (recap.cards ?? []).map((c) => pick(c, ["id", "name"])),
    ...finalFlag(recap),
  };
}
