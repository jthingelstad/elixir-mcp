/** A player's stored year recap as its page, its shared link and its share
 *  picture read it (0323, 0325): the row by key, the player's game name,
 *  and the catalog's names and the mirror's art for the cards and badges
 *  the facts name, so a page draws them without a second read. Game facts
 *  only: no account, nickname or email is read here. Null when there is
 *  no row of a version this build serves. Four statements at most, each
 *  by key. */
import { badgeArtPath } from "@elixir-mcp/contracts";
import { masteryCard } from "@elixir-mcp/record/badge-names";
import { RECAP_VERSION, readYearRecap } from "@elixir-mcp/record/year-recap";

/** The card ids a recap's facts name: its deck's and its most-played. */
export function recapCardIds(facts) {
  const ids = new Set();
  for (const id of facts?.cards?.deck?.card_ids ?? [])
    if (Number.isInteger(id)) ids.add(id);
  for (const c of facts?.cards?.most_played ?? [])
    if (Number.isInteger(c.card_id)) ids.add(c.card_id);
  return [...ids];
}

/** The badges a recap shows, by name and level: its case, those new this
 *  year and its top Mastery. */
function recapBadges(facts) {
  const b = facts?.badges ?? {};
  return [
    ...(b.case ?? []),
    ...(b.new?.badges ?? []),
    ...(b.mastery?.top ?? []),
  ]
    .filter((x) => typeof x?.name === "string")
    .map((x) => ({
      name: x.name,
      level: Number.isInteger(x.level) ? x.level : 0,
    }));
}

export async function readRecapView(db, { tag, year }) {
  const row = await readYearRecap(db, { kind: "player", tag, year });
  if (!row || row.version !== RECAP_VERSION) return null;
  const facts = row.facts ?? {};
  const {
    rows: [player],
  } = await db.query("select name from player where player_tag = $1", [tag]);
  const ids = recapCardIds(facts);
  const mastery = (facts.badges?.mastery?.top ?? [])
    .map((m) => ({ badge: m.name, card: masteryCard(m.name) }))
    .filter((m) => m.card);
  const { rows: cardRows } =
    ids.length || mastery.length
      ? await db.query(
          `select card_id, name from card
            where card_id = any($1::int[])
               or (kind = 'card' and name = any($2::text[]))`,
          [ids, mastery.map((m) => m.card)],
        )
      : { rows: [] };
  const byId = new Map(cardRows.map((c) => [c.card_id, c.name]));
  const byName = new Map(cardRows.map((c) => [c.name, c.card_id]));
  const badges = recapBadges(facts);
  const { rows: artRows } = badges.length
    ? await db.query(
        "select name, level, icon_url from badge_art where name = any($1::text[])",
        [[...new Set(badges.map((b) => b.name))]],
      )
    : { rows: [] };
  const art = new Map(
    artRows.map((r) => [`${r.name}|${r.level}`, badgeArtPath(r.icon_url)]),
  );
  const seen = new Set();
  const badgeArt = [];
  for (const b of badges) {
    const key = `${b.name}|${b.level}`;
    if (seen.has(key) || !art.get(key)) continue;
    seen.add(key);
    badgeArt.push({ name: b.name, level: b.level, art: art.get(key) });
  }
  return {
    player_tag: row.subject_tag,
    name: player?.name ?? null,
    year: row.year,
    version: row.version,
    computed_at: row.computed_at.toISOString(),
    frozen_at: row.frozen_at?.toISOString() ?? null,
    facts,
    cards: ids
      .filter((id) => byId.has(id))
      .map((id) => ({ id, name: byId.get(id) })),
    badge_art: badgeArt,
    mastery_cards: mastery
      .filter((m) => byName.has(m.card))
      .map((m) => ({ badge: m.badge, card_id: byName.get(m.card) })),
  };
}
