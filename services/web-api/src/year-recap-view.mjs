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

/** The player tags a clan recap's facts name: its lines, the roster's
 *  joins and promotions, and the awards' winners. */
function clanRecapTags(facts) {
  return [
    ...(facts?.lines ?? []).map((l) => l.player_tag),
    ...(facts?.roster?.joined?.players ?? []),
    ...(facts?.roster?.promotions ?? []).map((p) => p.player_tag),
    ...(facts?.awards ?? []).map((a) => a.player_tag),
  ];
}

/** A clan recap's facts with only the players still in the clan: the
 *  nightly run named the members of its night, and one who has left
 *  since is a count, never a name (the year's facts are about the clan's
 *  current members). The leaver counts nowhere new: `moved_on` is the
 *  run's own. */
export function currentMembersOnly(facts, current) {
  const keep = (t) => current.has(t);
  const out = { ...facts };
  if (facts.lines) out.lines = facts.lines.filter((l) => keep(l.player_tag));
  if (facts.roster) {
    const joined = (facts.roster.joined?.players ?? []).filter(keep);
    out.roster = {
      ...facts.roster,
      joined: { count: joined.length, players: joined },
      promotions: (facts.roster.promotions ?? []).filter((p) =>
        keep(p.player_tag),
      ),
    };
  }
  if (facts.awards) {
    const awards = facts.awards.filter((a) => keep(a.player_tag));
    if (awards.length) out.awards = awards;
    else delete out.awards;
  }
  return out;
}

/** A clan's stored year recap as its page, its shared link and its share
 *  picture read it (0323, 0325): the row by key, the clan's name and
 *  badge, its current members' game names, and the catalog's names for
 *  the war cards. Game facts only: no account, nickname, hold, standing
 *  or other Clan state is read here. Null when there is no row of a
 *  version this build serves. */
export async function readClanRecapView(db, { tag, year }) {
  const row = await readYearRecap(db, { kind: "clan", tag, year });
  if (!row || row.version !== RECAP_VERSION) return null;
  const {
    rows: [clan],
  } = await db.query("select name, badge_id from clan where clan_tag = $1", [
    tag,
  ]);
  const { rows: memberRows } = await db.query(
    `select m.player_tag, p.name from clan_membership m
       join player p on p.player_tag = m.player_tag
      where m.clan_tag = $1 and m.left_observed_at is null`,
    [tag],
  );
  const names = new Map(memberRows.map((m) => [m.player_tag, m.name]));
  const facts = currentMembersOnly(row.facts ?? {}, new Set(names.keys()));
  const named = new Set(clanRecapTags(facts));
  const ids = (facts.war_cards?.cards ?? [])
    .map((c) => c.card_id)
    .filter(Number.isInteger);
  const { rows: cardRows } = ids.length
    ? await db.query(
        "select card_id, name from card where card_id = any($1::int[])",
        [ids],
      )
    : { rows: [] };
  const byId = new Map(cardRows.map((c) => [c.card_id, c.name]));
  return {
    clan_tag: row.subject_tag,
    name: clan?.name ?? null,
    badge_id: clan?.badge_id ?? null,
    year: row.year,
    version: row.version,
    computed_at: row.computed_at.toISOString(),
    frozen_at: row.frozen_at?.toISOString() ?? null,
    facts,
    players: [...named]
      .sort()
      .map((t) => ({ tag: t, name: names.get(t) ?? null })),
    cards: ids
      .filter((id) => byId.has(id))
      .map((id) => ({ id, name: byId.get(id) })),
  };
}
