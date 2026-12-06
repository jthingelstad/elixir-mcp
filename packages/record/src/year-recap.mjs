/**
 * The year recap (0323, 2026-12-06): "Your 2026 in Elixir", a celebration
 * of one player's year, computed once a night by the jobs Lambda and
 * stored as one JSON row (`year_recap`) that pages, share pictures and
 * mail read by key (docs/notes/2026-12-06-year-recap-record.md).
 *
 * Facts only: counts, dates and the player's own readings, never a
 * percentile, rating, rank, recommendation or comparison with another
 * player ("Elixir rates no player", "No recommendations from Elixir"), and
 * never an opponent count. Every fact is present only when it clears its
 * floor: absent, never zero or empty ("absence over a guess"). A record
 * starts when someone followed the player, so each part carries the date
 * its own source starts in the year (`since`), and a page says "since
 * <date>" where the year is not whole.
 *
 * The compute is `playerRecapFacts`, a pure function over one player's
 * query results, so it is tested without a database; `storeYearRecaps`
 * reads a batch of players in a few bounded statements and writes the
 * rows; `readYearRecap` is the reader's primary-key read.
 */
import { DUEL_TYPES, modeGroupOf } from "@elixir-mcp/contracts";
import { notBoatDefenseOf } from "./boat-defense-sql.mjs";
import { gameWeekStartMs } from "./form.mjs";
import { seasonResultLeague } from "./ranked-leagues.mjs";
import { sessionsOf } from "./sessions.mjs";
import {
  CLANS_REMAINING_SQL,
  CLANS_SQL,
  computeClanRecap,
} from "./clan-year-recap.mjs";

/** The shape of `facts`; a reader refuses a version it does not know. */
export const RECAP_VERSION = 1;
/** The year the nightly run computes. */
export const RECAP_YEAR = 2026;

/** The floors for making a recap at all: recorded days (UTC days the
 *  record holds a battle or a profile read for the player in the year)
 *  and recorded battles. Below either, no row. [engineering, 2026-12-06,
 *  the exploration's starting floors, to be tuned on real data] */
export const RECAP_MIN_DAYS = 30;
export const RECAP_MIN_BATTLES = 50;

/** Each part's own floor (the design inventory, 2026-12-06). */
export const FLOORS = Object.freeze({
  /** Days played, sessions, the biggest session and the busiest week. */
  days_played: 10,
  /** A mode's own entry, with its battle count; under it, its name only. */
  mode_entry: 10,
  /** The most-played deck: battles with that one deck. */
  deck: 20,
  /** A most-played card: battles it was in. */
  card: 10,
  /** Cards donated in the year. */
  giving: 100,
});

/** How many most-played cards and top Mastery badges a recap names. */
const TOP_CARDS = 8;
const TOP_MASTERY = 3;

/** Players per batch: one statement each for battles, snapshots, events,
 *  badges and the rest. */
export const RECAP_BATCH = 20;

/** A mode group as the game names it. */
export const MODE_NAMES = Object.freeze({
  ladder: "Trophy Road",
  ranked: "Ranked",
  war: "Clan Wars",
  event: "Events",
  tournament: "Tournaments",
  challenge: "Challenges",
  casual: "Friendly battles",
});

/** The side modes the profile's progress buckets carry (mode_season.mode),
 *  as trophies only: the record has no battle count for them. */
export const SIDE_MODE_NAMES = Object.freeze({
  "2v2League": "2v2 League",
  AutoChess: "Merge Tactics",
  "seasonal-trophy-road": "Seasonal Trophy Road",
});

const CARD_EVENTS = {
  card_leveled: "leveled",
  card_unlocked: "unlocked",
  card_maxed: "maxed",
};
const BADGE_EVENTS = ["badge_earned", "legendary_badge_earned"];
const EVENT_TYPES = [
  ...BADGE_EVENTS,
  ...Object.keys(CARD_EVENTS),
  "arena_changed",
  "best_trophies_band",
];

const iso = (ms) => new Date(ms).toISOString();
const day = (v) =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
const ms = (v) => (v instanceof Date ? v.getTime() : Date.parse(v));

/** The year's bounds, UTC. */
export function yearBounds(year) {
  return { fromMs: Date.UTC(year, 0, 1), toMs: Date.UTC(year + 1, 0, 1) };
}

const DAY_MS = 86_400_000;
/** A game day starts at 10:00Z (contracts gameDay). */
const GAME_DAY_START_MS = 10 * 3_600_000;

/**
 * When a profile reading was observed, as [first, last] instants.
 *
 * A player_snapshot_daily row is keyed by its game day (ingest's
 * gameDay(fetchedAt): 10:00Z to 10:00Z), not its UTC day, so the row of
 * 2026-12-31 can hold a read of 2027-01-01 06:00Z and the row of
 * 2025-12-31 one of 2026-01-01 06:00Z. Its values are each the last of
 * that game day's observations, stamped by when they were observed: the
 * profile's columns by profile_observed_at, the roster's by
 * roster_observed_at, the shared ones by observed_at (the newest of all).
 * The SQL hands their least and greatest as `read_from` and `read_to`; a
 * row with no stamp (older rows, before 0038) can only be placed within
 * its game day.
 */
function readWindow(s) {
  const start = ms(`${day(s.snapshot_date)}T00:00:00Z`) + GAME_DAY_START_MS;
  return {
    lo: s.read_from != null ? ms(s.read_from) : start,
    hi: s.read_to != null ? ms(s.read_to) : start + DAY_MS - 1,
  };
}

/** The first and last row of `rows` (in time order) whose `key` is set,
 *  as {from, to, since}: present only when two reads differ in time.
 *  `since` is the UTC day of the first reading's observation. */
function firstLast(rows, key) {
  const set = rows.filter((r) => r[key] !== null && r[key] !== undefined);
  if (set.length < 2) return null;
  const a = set[0];
  const z = set.at(-1);
  return { from: a[key], to: z[key], since: a.read_day };
}

/** A lifetime counter's rise between the year's first and last read, when
 *  it rose by at least `min`. */
function counterRise(rows, key, min = 1) {
  const fl = firstLast(rows, key);
  if (!fl || fl.to - fl.from < min) return null;
  return { count: fl.to - fl.from, from: fl.from, to: fl.to, since: fl.since };
}

/** Activity: battles, days, sessions, the biggest session, the busiest
 *  game week; wins and three-crown wins from the profile's counters. */
function activityOf(battles, snapshots) {
  const times = battles.map((b) => ms(b.battle_time));
  const out = { battles: battles.length, since: iso(Math.min(...times)) };
  const wins = counterRise(snapshots, "wins");
  if (wins) out.wins = wins;
  const threes = counterRise(snapshots, "three_crown_wins");
  if (threes) out.three_crown_wins = threes;
  const days = new Set(times.map((t) => day(new Date(t))));
  if (days.size >= FLOORS.days_played) {
    out.days_played = days.size;
    const sessions = sessionsOf(times);
    out.sessions = sessions.length;
    const biggest = sessions.reduce((a, s) => (s.battles > a.battles ? s : a));
    out.biggest_session = {
      battles: biggest.battles,
      started_at: iso(biggest.startMs),
    };
    const weeks = new Map();
    for (const t of times) {
      const w = gameWeekStartMs(t);
      weeks.set(w, (weeks.get(w) ?? 0) + 1);
    }
    let best = null;
    for (const [w, n] of [...weeks].sort((a, b) => a[0] - b[0]))
      if (!best || n > best.battles) best = { week_start: iso(w), battles: n };
    out.busiest_week = best;
  }
  return out;
}

/** The modes played: a mode group by the game's name, an event by its own
 *  title (game_event.title; the group's name when it has none). Each with
 *  its battle count once it reaches FLOORS.mode_entry, else its name
 *  only. Most battles first, then by name. */
function modesPlayed(battles, titles) {
  const by = new Map();
  for (const b of battles) {
    const group = b.mode;
    const name =
      group === "event"
        ? (titles.get(b.event_tag) ?? MODE_NAMES.event)
        : (MODE_NAMES[group] ?? group);
    const key = `${group}\u0000${name}`;
    const m = by.get(key) ?? { mode: group, name, n: 0 };
    m.n += 1;
    by.set(key, m);
  }
  return [...by.values()]
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name))
    .map(({ mode, name, n }) =>
      n >= FLOORS.mode_entry ? { mode, name, battles: n } : { mode, name },
    );
}

/** Trophy Road: its battles, the trophies at the year's first read and
 *  the last, the best (a lifetime counter, so its first and last), the
 *  500 bands crossed (best_trophies_band) and the arenas reached. */
function trophyRoadOf(ladder, snapshots, events) {
  const out = {
    battles: ladder.length,
    since: iso(Math.min(...ladder.map((b) => ms(b.battle_time)))),
  };
  const trophies = firstLast(snapshots, "trophies");
  if (trophies)
    Object.assign(out, {
      start_trophies: trophies.from,
      end_trophies: trophies.to,
      trophies_since: trophies.since,
    });
  const best = firstLast(snapshots, "best_trophies");
  if (best) {
    out.best_trophies = best.to;
    if (best.to > best.from) out.best_trophies_start = best.from;
  }
  const bands = [
    ...new Set(
      events
        .filter((e) => e.event_type === "best_trophies_band" && e.step != null)
        .map((e) => e.step),
    ),
  ].sort((a, b) => a - b);
  if (bands.length) out.bands = bands;
  const arenas = new Map();
  for (const e of events)
    if (
      e.event_type === "arena_changed" &&
      e.arena_to != null &&
      (e.arena_from == null || e.arena_to > e.arena_from) &&
      !arenas.has(e.arena_to)
    )
      arenas.set(e.arena_to, {
        arena_id: e.arena_to,
        name: e.arena_to_name ?? null,
        at: iso(ms(e.at)),
      });
  if (arenas.size)
    out.arenas = [...arenas.values()].sort((a, b) => a.arena_id - b.arena_id);
  return out;
}

/** Clan Wars: war battles, river race duels (DUEL_TYPES) and those in a
 *  Colosseum week (the Colosseum duel type), and the war weeks played and
 *  decks used as weekly totals (war_participation; never by war day). */
function clanWarsOf(war, warWeeks) {
  const out = {
    battles: war.length,
    since: iso(Math.min(...war.map((b) => ms(b.battle_time)))),
  };
  const duels = war.filter((b) => DUEL_TYPES.includes(b.type));
  if (duels.length) {
    out.duels = duels.length;
    const colosseum = duels.filter(
      (b) => b.type === "riverRaceDuelColosseum",
    ).length;
    if (colosseum) out.colosseum_duels = colosseum;
  }
  if (warWeeks?.weeks > 0)
    out.weeks = {
      played: warWeeks.weeks,
      decks_used: warWeeks.decks_used,
      since: iso(ms(warWeeks.first_week)),
    };
  return out;
}

/** Path of Legends: each season of the year whose result names a league
 *  (player_pol_season, read the month after), and the best of them. */
function pathOfLegendsOf(polSeasons) {
  const seasons = polSeasons
    .map((s) => ({ s, l: seasonResultLeague(s) }))
    .filter((x) => x.l)
    .sort((a, b) => a.s.season_month.localeCompare(b.s.season_month))
    .map(({ s, l }) => ({
      season_month: s.season_month,
      league: l.league,
      league_name: l.name,
      ...(s.trophies > 0 ? { trophies: s.trophies } : {}),
      ...(s.rank != null ? { rank: s.rank } : {}),
    }));
  if (!seasons.length) return null;
  const best = seasons.reduce((a, s) =>
    s.league > a.league ||
    (s.league === a.league && (s.trophies ?? 0) > (a.trophies ?? 0))
      ? s
      : a,
  );
  return {
    seasons,
    best_league: best.league,
    best_league_name: best.league_name,
  };
}

/** 2v2 League, Merge Tactics and the seasonal Trophy Road: trophies only,
 *  from the profile's progress buckets, for a mode that rose in a bucket. */
function sideModesOf(progress) {
  const by = new Map();
  for (const p of progress) {
    const name = SIDE_MODE_NAMES[p.mode];
    if (!name) continue;
    const m = by.get(p.mode) ?? {
      mode: p.mode,
      name,
      buckets: 0,
      best_trophies: null,
      rose: false,
      since: null,
    };
    m.buckets += 1;
    const best = Math.max(p.max_trophies ?? 0, p.best_trophies ?? 0);
    if (m.best_trophies === null || best > m.best_trophies)
      m.best_trophies = best;
    if ((p.max_trophies ?? 0) > (p.first_trophies ?? 0)) m.rose = true;
    const first = day(p.first_day);
    if (!m.since || first < m.since) m.since = first;
    by.set(p.mode, m);
  }
  return [...by.values()]
    .filter((m) => m.rose && m.best_trophies > 0)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ mode, name, buckets, best_trophies, since }) => ({
      mode,
      name,
      best_trophies,
      seasons: buckets,
      since,
    }));
}

/** The badge case as it stands (player_badge), the badges Elixir saw
 *  arrive in the year (a dated badge_earned; never backfilled, so "new
 *  since" the year's first read), and Mastery. */
function badgesOf(badges, events, readsSince) {
  const mastery = badges.filter((b) => /^Mastery/.test(b.name));
  const rest = badges
    .filter((b) => !/^Mastery/.test(b.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((b) => ({
      name: b.name,
      level: b.level,
      ...(b.max_level != null ? { max_level: b.max_level } : {}),
      ...(b.progress != null ? { progress: b.progress } : {}),
    }));
  if (!rest.length && !mastery.length) return null;
  const out = {};
  if (rest.length) out.case = rest;
  const earned = new Map();
  for (const e of events) {
    if (!BADGE_EVENTS.includes(e.event_type) || !e.badge_name) continue;
    if (/^Mastery/.test(e.badge_name)) continue;
    const prev = earned.get(e.badge_name);
    if (!prev || (e.level ?? 0) > (prev.level ?? 0))
      earned.set(e.badge_name, {
        name: e.badge_name,
        ...(e.level != null ? { level: e.level } : {}),
        at: iso(ms(e.at)),
      });
  }
  if (earned.size)
    out.new = {
      since: readsSince,
      badges: [...earned.values()].sort((a, b) => a.at.localeCompare(b.at)),
    };
  if (mastery.length)
    out.mastery = {
      count: mastery.length,
      top: [...mastery]
        .sort(
          (a, b) =>
            (b.level ?? 0) - (a.level ?? 0) || a.name.localeCompare(b.name),
        )
        .slice(0, TOP_MASTERY)
        .map((b) => ({ name: b.name, level: b.level })),
    };
  return out;
}

/** Cards: the most-played deck in the mode with the most battles, the
 *  most-played cards (by the games each was in, over decks the record
 *  holds: a battle's deck, and each round's deck of a duel, whose whole
 *  row has none, as battles_cards counts games), the cards levelled,
 *  unlocked and maxed (player_event, never backfilled: each with its own
 *  earliest date), and Collection Level first to last. */
function cardsOf(battles, decks, events, snapshots) {
  const out = {};
  const byMode = new Map();
  for (const b of battles) byMode.set(b.mode, (byMode.get(b.mode) ?? 0) + 1);
  const topMode = [...byMode].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )[0]?.[0];
  const deckCount = new Map();
  for (const b of battles)
    if (b.mode === topMode && b.deck_hash)
      deckCount.set(b.deck_hash, (deckCount.get(b.deck_hash) ?? 0) + 1);
  const [topDeck] = [...deckCount].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  if (topDeck && topDeck[1] >= FLOORS.deck && decks.get(topDeck[0])) {
    const d = decks.get(topDeck[0]);
    out.deck = {
      mode: topMode,
      mode_name: MODE_NAMES[topMode] ?? topMode,
      deck_hash: topDeck[0],
      card_ids: d.card_ids,
      archetype_label: d.archetype_label ?? null,
      battles: topDeck[1],
      mode_battles: byMode.get(topMode),
    };
  }
  const cardCount = new Map();
  for (const b of battles)
    for (const hash of b.deck_hash ? [b.deck_hash] : (b.round_decks ?? [])) {
      const ids = hash ? decks.get(hash)?.card_ids : null;
      for (const id of new Set(ids ?? []))
        if (id != null) cardCount.set(id, (cardCount.get(id) ?? 0) + 1);
    }
  const top = [...cardCount]
    .filter(([, n]) => n >= FLOORS.card)
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, TOP_CARDS)
    .map(([card_id, n]) => ({ card_id, games: n }));
  if (top.length) out.most_played = top;
  for (const [type, key] of Object.entries(CARD_EVENTS)) {
    const mine = events.filter(
      (e) => e.event_type === type && e.card_id != null,
    );
    if (!mine.length) continue;
    out[key] = {
      count: new Set(mine.map((e) => e.card_id)).size,
      since: iso(Math.min(...mine.map((e) => ms(e.at)))),
    };
  }
  const level = counterRise(snapshots, "collection_level");
  if (level)
    out.collection_level = {
      from: level.from,
      to: level.to,
      since: level.since,
    };
  return Object.keys(out).length ? out : null;
}

/**
 * One player's recap facts for `year`, or null below the recap's floor.
 *
 * - `battles`: the player's own battles in the year (boat defenses never),
 *   each {battle_time, type, event_tag, deck_hash, round_decks?} (a
 *   duel: its rounds' decks; its battle counts once).
 * - `snapshots`: player_snapshot_daily rows around the year, each with
 *   `read_from` and `read_to` (its observation stamps' least and
 *   greatest; readWindow); only those observed wholly in the year count.
 * - `events`: player_event rows of EVENT_TYPES in the year, `at` the
 *   event's instant (occurred_at, else its window's end).
 * - `badges`: player_badge rows. `polSeasons`: player_pol_season rows of
 *   the year. `progress`: per progress bucket {mode, first_day,
 *   first_trophies, max_trophies, best_trophies}. `warWeeks`: {weeks,
 *   decks_used, first_week} or null. `decks`: deck_hash to {card_ids,
 *   archetype_label}. `titles`: event_tag to game_event.title.
 */
export function playerRecapFacts({
  year,
  battles = [],
  snapshots = [],
  events = [],
  badges = [],
  polSeasons = [],
  progress = [],
  warWeeks = null,
  decks = new Map(),
  titles = new Map(),
}) {
  const { fromMs, toMs } = yearBounds(year);
  const inYear = (t) => t >= fromMs && t < toMs;
  const own = battles
    .filter((b) => inYear(ms(b.battle_time)))
    .map((b) => ({ ...b, mode: modeGroupOf(b.type, b.event_tag) }));
  // A reading is in the year only when every value in it was observed in
  // the year (readWindow): never by its game day's date, which runs to
  // 10:00Z of the next UTC day.
  const reads = snapshots
    .map((s) => ({ s, w: readWindow(s) }))
    .filter(({ w }) => inYear(w.lo) && inYear(w.hi))
    .sort((a, b) => a.w.hi - b.w.hi)
    .map(({ s, w }) => ({ ...s, read_day: day(new Date(w.lo)) }));
  const recordedDays = new Set([
    ...own.map((b) => day(new Date(ms(b.battle_time)))),
    ...reads.map((s) => s.read_day),
  ]);
  if (own.length < RECAP_MIN_BATTLES || recordedDays.size < RECAP_MIN_DAYS)
    return null;
  const evs = events.filter((e) => inYear(ms(e.at)));
  const facts = {
    since: {
      battles: iso(Math.min(...own.map((b) => ms(b.battle_time)))),
      ...(reads.length ? { reads: reads[0].read_day } : {}),
    },
    recorded_days: recordedDays.size,
    activity: activityOf(own, reads),
  };
  const modes = { played: modesPlayed(own, titles) };
  const ladder = own.filter((b) => b.mode === "ladder");
  if (ladder.length >= FLOORS.mode_entry)
    modes.trophy_road = trophyRoadOf(ladder, reads, evs);
  const war = own.filter((b) => b.mode === "war");
  if (war.length >= FLOORS.mode_entry)
    modes.clan_wars = clanWarsOf(war, warWeeks);
  const pol = pathOfLegendsOf(
    polSeasons.filter((s) => s.season_month.startsWith(`${year}-`)),
  );
  if (pol) modes.path_of_legends = pol;
  const side = sideModesOf(progress);
  if (side.length) modes.side_modes = side;
  facts.modes = modes;
  const badgeFacts = badgesOf(
    badges,
    evs,
    facts.since.reads ?? day(facts.since.battles),
  );
  if (badgeFacts) facts.badges = badgeFacts;
  const cards = cardsOf(own, decks, evs, reads);
  if (cards) facts.cards = cards;
  const donated = counterRise(reads, "total_donations", FLOORS.giving);
  if (donated)
    facts.giving = {
      donated: donated.count,
      from: donated.from,
      to: donated.to,
      since: donated.since,
    };
  return facts;
}

// ---------------------------------------------------------------- SQL

const ts = (v) => `to_timestamp(${Math.floor(v)} / 1000.0)`;

/** A boat row's side, by key: the covering scan has no side, and only
 *  boat rows ask (the week_form store's lookup). */
const SIDE = `(select sp.side from battle_participant sp
   where sp.battle_id = bp.battle_id and sp.player_tag = bp.player_tag)`;

/** The batch's own battles in the year: the participant scan on its
 *  covering index (player_tag, battle_time), each battle read by key on
 *  battle_timeline_cover for its event tag and boat side. A row with no
 *  deck (a duel's whole row) reads its rounds' decks by the round table's
 *  key, in round order. A battle is one row, a duel once, as every
 *  battle count in Elixir reads it (duelGamesSql's round = 0). The
 *  heaviest statement of the run: a busy player's year is a few thousand
 *  rows. */
const battlesSql = (fromMs, toMs) =>
  `select bp.player_tag, bp.battle_time, bp.type, bp.deck_hash, b.event_tag,
          case when bp.deck_hash is null then
            (select array_agg(r.deck_hash order by r.round)
               from battle_participant_round r
              where r.battle_id = bp.battle_id and r.player_tag = bp.player_tag
                and r.deck_hash is not null) end as round_decks
     from unnest($1::text[]) as t(tag)
     cross join lateral (
       select x.battle_id, x.player_tag, x.battle_time, x.type, x.deck_hash
         from battle_participant x
        where x.player_tag = t.tag
          and x.battle_time >= ${ts(fromMs)} and x.battle_time < ${ts(toMs)}) bp
     cross join lateral (
       select b.event_tag, b.boat_battle_side from battle b
        where b.battle_id = bp.battle_id limit 1) b
    where ${notBoatDefenseOf("bp", "b", SIDE)}`;

/** The profile readings that may fall in the year: a row is keyed by its
 *  game day, which starts at 10:00Z, so the day before the year's first
 *  can hold a read of its first morning. Each row's observation stamps
 *  bound it (readWindow), and only rows wholly in the year count; least
 *  and greatest skip a null stamp. */
const SNAPSHOTS_SQL = `select s.player_tag, s.snapshot_date, s.trophies, s.best_trophies,
          s.wins, s.three_crown_wins, s.collection_level, s.total_donations,
          least(s.profile_observed_at, s.roster_observed_at, s.observed_at) as read_from,
          greatest(s.profile_observed_at, s.roster_observed_at, s.observed_at) as read_to
     from player_snapshot_daily s
    where s.player_tag = any($1::text[])
      and s.snapshot_date >= $2::date - 1 and s.snapshot_date < $3::date
    order by s.player_tag, s.snapshot_date, s.observed_at`;

/** Events by the window index (player_tag, window_end): an event's
 *  instant is at or before its window's end, which is at most a day past
 *  the year's end for an event in it. */
const EVENTS_SQL = `select e.player_tag, e.event_type, coalesce(e.occurred_at, e.window_end) as at,
          e.card_id, e.badge_name, e.level, e.arena_from, e.arena_to,
          e.arena_to_name, e.step
     from player_event e
    where e.player_tag = any($1::text[]) and e.event_type = any($4::text[])
      and e.window_end >= $2::timestamptz and e.window_end < $3::timestamptz + interval '1 day'
      and coalesce(e.occurred_at, e.window_end) >= $2::timestamptz
      and coalesce(e.occurred_at, e.window_end) < $3::timestamptz`;

const BADGES_SQL = `select player_tag, name, level, max_level, progress
     from player_badge where player_tag = any($1::text[])`;

const POL_SQL = `select player_tag, season_month, league, trophies, rank
     from player_pol_season
    where player_tag = any($1::text[]) and left(season_month, 4) = $2`;

const PROGRESS_SQL = `select p.player_tag, m.mode, p.progress_key, min(p.day) as first_day,
          (array_agg(p.trophies order by p.day))[1] as first_trophies,
          max(p.trophies) as max_trophies, max(p.best_trophies) as best_trophies
     from player_progress_daily p
     join mode_season m on m.progress_key = p.progress_key
    where p.player_tag = any($1::text[]) and p.snapshot_kind = 'daily'
      and p.day >= $2::date and p.day < $3::date
    group by p.player_tag, m.mode, p.progress_key`;

/** War weeks as weekly totals (war_participation by player): a week is
 *  in the year by when it closed (else when it was seen finished, else
 *  started), and only once it is over: the week being raced now has no
 *  close, no finish and no later week (clan-year-recap WEEK_OVER_SQL).
 *  Never by war day. */
const WAR_SQL = `select wp.player_tag,
          count(*) filter (where wp.decks_used > 0)::int as weeks,
          coalesce(sum(wp.decks_used), 0)::int as decks_used,
          min(coalesce(w.closed_at, w.finished_observed_at, w.started_observed_at))
            filter (where wp.decks_used > 0) as first_week
     from war_participation wp
     join war_week w on w.clan_tag = wp.clan_tag and w.season_id = wp.season_id
                    and w.section_index = wp.section_index
    where wp.player_tag = any($1::text[])
      and coalesce(w.closed_at, w.finished_observed_at, w.started_observed_at) >= $2::timestamptz
      and coalesce(w.closed_at, w.finished_observed_at, w.started_observed_at) < $3::timestamptz
      and (w.closed_at is not null or w.finished_observed_at is not null
           or exists (select 1 from war_week n
                       where n.clan_tag = w.clan_tag
                         and n.started_observed_at > w.started_observed_at))
    group by wp.player_tag`;

const DECKS_SQL = `select deck_hash, card_ids, archetype_label from deck where deck_hash = any($1::text[])`;
const TITLES_SQL = `select event_tag, title from game_event
    where event_tag = any($1::text[]) and title is not null and title <> ''`;

const groupBy = (rows) => {
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r.player_tag)) m.set(r.player_tag, []);
    m.get(r.player_tag).push(r);
  }
  return m;
};

/** Every batch player's facts for `year` (tag to facts, or null below the
 *  floor): at most nine statements for the batch, each bounded by its players
 *  and the year. */
export async function computePlayerRecaps(db, tags, year) {
  const { fromMs, toMs } = yearBounds(year);
  const from = iso(fromMs);
  const to = iso(toMs);
  // One statement at a time: one client is one connection.
  const q = async (sql, params) => (await db.query(sql, params)).rows;
  const fromDay = from.slice(0, 10);
  const toDay = to.slice(0, 10);
  const battles = await q(battlesSql(fromMs, toMs), [tags]);
  const snaps = await q(SNAPSHOTS_SQL, [tags, fromDay, toDay]);
  const events = await q(EVENTS_SQL, [tags, from, to, EVENT_TYPES]);
  const badges = await q(BADGES_SQL, [tags]);
  const pol = await q(POL_SQL, [tags, String(year)]);
  const progress = await q(PROGRESS_SQL, [tags, fromDay, toDay]);
  const war = await q(WAR_SQL, [tags, from, to]);
  const hashes = [
    ...new Set(
      battles
        .flatMap((b) => [b.deck_hash, ...(b.round_decks ?? [])])
        .filter(Boolean),
    ),
  ];
  const eventTags = [
    ...new Set(battles.map((b) => b.event_tag).filter(Boolean)),
  ];
  const deckRows = hashes.length ? await q(DECKS_SQL, [hashes]) : [];
  const titleRows = eventTags.length ? await q(TITLES_SQL, [eventTags]) : [];
  const decks = new Map(deckRows.map((d) => [d.deck_hash, d]));
  const titles = new Map(titleRows.map((t) => [t.event_tag, t.title]));
  const by = {
    battles: groupBy(battles),
    snaps: groupBy(snaps),
    events: groupBy(events),
    badges: groupBy(badges),
    pol: groupBy(pol),
    progress: groupBy(progress),
    war: groupBy(war),
  };
  const out = new Map();
  for (const tag of tags)
    out.set(
      tag,
      playerRecapFacts({
        year,
        battles: by.battles.get(tag) ?? [],
        snapshots: by.snaps.get(tag) ?? [],
        events: by.events.get(tag) ?? [],
        badges: by.badges.get(tag) ?? [],
        polSeasons: by.pol.get(tag) ?? [],
        progress: by.progress.get(tag) ?? [],
        warWeeks: by.war.get(tag)?.[0] ?? null,
        decks,
        titles,
      }),
    );
  return out;
}

/** The followed players (a claim is how a player is followed; the
 *  week_form run reads the same set) whose recap for the year is not
 *  frozen and that this run has not yet computed, stalest first: never
 *  computed (no year_recap_attempt row), then by their last attempt,
 *  oldest first, then by tag. $2 is the run's start: a player computed at
 *  or after it was done by this run. */
const STALEST = `from (select distinct c.player_tag from claim c) c
     left join year_recap_attempt a
       on a.subject_kind = 'player' and a.subject_tag = c.player_tag and a.year = $1
    where (a.attempted_at is null or a.attempted_at < $2)
      and not exists (select 1 from year_recap r
                       where r.subject_kind = 'player' and r.subject_tag = c.player_tag
                         and r.year = $1 and r.frozen_at is not null)`;
const PLAYERS_SQL = `select c.player_tag ${STALEST}
    order by a.attempted_at asc nulls first, c.player_tag limit $3`;
export const REMAINING_SQL = `select count(*)::int as n ${STALEST}`;

/** Stamp the batch as computed by the run that started at `at`, above the
 *  floor or not, so the next run starts with somebody else. */
async function markAttempted(db, year, tags, at, kind = "player") {
  await db.query(
    `insert into year_recap_attempt as a (subject_kind, subject_tag, year, attempted_at)
     select $4, t, $1, $3 from unnest($2::text[]) as t
     on conflict (subject_kind, subject_tag, year) do update
       set attempted_at = excluded.attempted_at`,
    [year, tags, at, kind],
  );
}

/** Upsert the batch's rows: a new recap or one whose facts changed is
 *  written (computed_at moves only then); a frozen row never is. A player
 *  below the floor writes nothing, and a row already written is kept. */
async function writeRecaps(db, year, recaps, kind = "player") {
  const fresh = [...recaps].filter(([, f]) => f);
  if (!fresh.length) return 0;
  const { rows } = await db.query(
    `insert into year_recap as r (subject_kind, subject_tag, year, version, facts)
     select $5, f.tag, $1, $2, f.facts
       from unnest($3::text[], $4::jsonb[]) as f(tag, facts)
     on conflict (subject_kind, subject_tag, year) do update set
       version = excluded.version, facts = excluded.facts, computed_at = now()
     where r.frozen_at is null
       and (r.version, r.facts) is distinct from (excluded.version, excluded.facts)
     returning 1`,
    [
      year,
      RECAP_VERSION,
      fresh.map(([t]) => t),
      fresh.map(([, f]) => JSON.stringify(f)),
      kind,
    ],
  );
  return rows.length;
}

/** Clans per batch: each clan is a few statements of its own. */
export const CLAN_RECAP_BATCH = 5;

/** Whether a subject's recap of the year is frozen (never written again). */
async function frozen(db, kind, tag, year) {
  const { rows } = await db.query(
    `select 1 from year_recap where subject_kind = $1 and subject_tag = $2
        and year = $3 and frozen_at is not null`,
    [kind, tag, year],
  );
  return rows.length > 0;
}

/** One clan's recap, computed and written: a map of one. */
async function clanRecaps(db, tags, year, nowMs) {
  const out = new Map();
  for (const tag of tags)
    out.set(tag, await computeClanRecap(db, tag, year, nowMs));
  return out;
}

/**
 * Store the year's recaps (`year`, default RECAP_YEAR): one named player
 * (`playerTag`) or clan (`clanTag`), on demand, whether or not anyone
 * follows them yet; or every followed player RECAP_BATCH at a time,
 * stalest first (PLAYERS_SQL), and every followed clan
 * (CLAN_RECAP_BATCH at a time, @elixir-mcp/record/clan-year-recap) under
 * the same deadline, the two kinds taking a batch each in turn so neither
 * can starve the other. Idempotent: unchanged facts are not rewritten.
 * `remainingMs` (a function) stops the run between batches once under
 * `reserveMs`; the answer says `incomplete` and how many subjects are
 * left (`remaining`, players and clans), and the next run starts with
 * them, because each subject computed is stamped (year_recap_attempt)
 * whatever came of it. A subject below the floor is stamped too, so it
 * waits its turn behind the rest rather than heading every night's
 * queue. `startedAt` is the run's start (default now), which a subject
 * stamped by this run is at or after. `since` (default `startedAt`) is
 * the stamp a subject needs to count as done: the freeze
 * (year-recap-freeze.mjs) passes the year's freeze time, so a subject
 * computed since then is not computed again.
 */
export async function storeYearRecaps(
  db,
  {
    year = RECAP_YEAR,
    playerTag = null,
    clanTag = null,
    batch = RECAP_BATCH,
    clanBatch = CLAN_RECAP_BATCH,
    remainingMs = null,
    reserveMs = 60_000,
    startedAt = new Date(),
    since = startedAt,
  } = {},
) {
  const out = {
    year,
    players: 0,
    recaps: 0,
    clans: 0,
    clan_recaps: 0,
    written: 0,
    incomplete: false,
    remaining: 0,
  };
  const nowMs = startedAt.getTime();
  if (playerTag) {
    if (await frozen(db, "player", playerTag, year))
      return { ...out, frozen: true };
    const recaps = await computePlayerRecaps(db, [playerTag], year);
    out.players = 1;
    out.recaps = recaps.get(playerTag) ? 1 : 0;
    out.written = await writeRecaps(db, year, recaps);
    await markAttempted(db, year, [playerTag], startedAt);
    return out;
  }
  if (clanTag) {
    if (await frozen(db, "clan", clanTag, year))
      return { ...out, frozen: true };
    const recaps = await clanRecaps(db, [clanTag], year, nowMs);
    out.clans = 1;
    out.clan_recaps = recaps.get(clanTag) ? 1 : 0;
    out.written = await writeRecaps(db, year, recaps, "clan");
    await markAttempted(db, year, [clanTag], startedAt, "clan");
    return out;
  }
  const stop = async () => {
    const left = remainingMs?.() ?? null;
    if (left === null || left >= reserveMs) return false;
    out.incomplete = true;
    const { rows: p } = await db.query(REMAINING_SQL, [year, since]);
    const { rows: c } = await db.query(CLANS_REMAINING_SQL, [year, since]);
    out.remaining = p[0].n + c[0].n;
    return true;
  };
  // Players and clans take turns, a batch each, so neither kind can use
  // up the deadline while the other waits (review of #1301, 2026-12-06:
  // players first and to the end left clans no turn on a long night).
  let playersLeft = true;
  let clansLeft = true;
  while (playersLeft || clansLeft) {
    if (playersLeft) {
      if (await stop()) return out;
      const { rows: players } = await db.query(PLAYERS_SQL, [
        year,
        since,
        batch,
      ]);
      if (players.length) {
        const tags = players.map((p) => p.player_tag);
        const recaps = await computePlayerRecaps(db, tags, year);
        out.players += tags.length;
        out.recaps += [...recaps.values()].filter(Boolean).length;
        out.written += await writeRecaps(db, year, recaps);
        await markAttempted(db, year, tags, startedAt);
      }
      if (players.length < batch) playersLeft = false;
    }
    if (clansLeft) {
      if (await stop()) return out;
      const { rows: clans } = await db.query(CLANS_SQL, [
        year,
        since,
        clanBatch,
      ]);
      if (clans.length) {
        const tags = clans.map((c) => c.clan_tag);
        const recaps = await clanRecaps(db, tags, year, nowMs);
        out.clans += tags.length;
        out.clan_recaps += [...recaps.values()].filter(Boolean).length;
        out.written += await writeRecaps(db, year, recaps, "clan");
        await markAttempted(db, year, tags, startedAt, "clan");
      }
      if (clans.length < clanBatch) clansLeft = false;
    }
  }
  return out;
}

/** Whether a subject has a recap of `year` this build serves: the player
 *  page's one key read, so its year tab shows only when the page behind
 *  it has something to show. */
export async function hasYearRecap(db, { kind = "player", tag, year }) {
  const { rows } = await db.query(
    `select 1 from year_recap where subject_kind = $1 and subject_tag = $2
        and year = $3 and version = $4`,
    [kind, tag, year, RECAP_VERSION],
  );
  return rows.length > 0;
}

/** A subject's stored recap of a year, or null: the readers' one
 *  primary-key read. */
export async function readYearRecap(db, { kind = "player", tag, year }) {
  const { rows } = await db.query(
    `select subject_kind, subject_tag, year, version, facts, computed_at, frozen_at
       from year_recap where subject_kind = $1 and subject_tag = $2 and year = $3`,
    [kind, tag, year],
  );
  return rows[0] ?? null;
}
