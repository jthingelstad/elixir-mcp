import {
  ULTIMATE_CHAMPION,
  rankedLeagueName,
} from "@elixir-mcp/record/ranked-leagues";
import { startsSession, SESSION_GAP_MS } from "@elixir-mcp/record/sessions";
import { modeGroupOf } from "@elixir-mcp/contracts";
import { trophiesAreStanding } from "@elixir-mcp/record/battle-values";
import { SESSION_RUNGS, iso } from "./identity.mjs";
import { deckIdentities, deckCardsWithCost } from "./deck-identity.mjs";
import { durationOf } from "@elixir-mcp/record/battle-values";
import { ts } from "./sources.mjs";

/* ------------------------------------------------------------------ */
/* Sessions                                                            */
/* ------------------------------------------------------------------ */

/** Deck selections where the player did not bring their own deck (a
 *  draft, a pick, a preset or an undisclosed deck): an archetype label
 *  would name a deck nobody chose (cr-agent-api-docs players.md, "Deck
 *  selection values"; 2026-11-16). */
const DRAWN_DECKS = new Set([
  "draft",
  "draftCompetitive",
  "pick",
  "predefined",
  "unknown",
]);

/** An event title as one line: titles come from /events as the game
 *  wrote them, and one carried a newline ("King of Cards\nQuick Wit
 *  Challenge", 2026-11). */
export const cleanEventName = (t) =>
  typeof t === "string" ? t.replace(/\s+/g, " ").trim() || null : null;

/** A Ranked battle's rating, when it has one: only Ultimate Champion is
 *  rated, and only its battles carry startingTrophies; below it a win's
 *  +30 moves no standing (cr-agent-api-docs game-modes.md). */
const rankedRating = (b) =>
  typeof b.starting_trophies === "number" &&
  (b.league_number === null ||
    b.league_number === undefined ||
    b.league_number === ULTIMATE_CHAMPION)
    ? b.starting_trophies
    : null;

/**
 * Battle sessions: a run of one player's battles where no two consecutive
 * battles are SESSION_GAP_MS or more apart. Individual battles are never
 * items; a session is the unit a player would speak of.
 */
export function sessionsOf(battles, toMs, { learned = () => true } = {}) {
  const sorted = [...battles].sort(
    (a, b) => a.battle_time.getTime() - b.battle_time.getTime(),
  );
  const sessions = [];
  let cur = null;
  for (const b of sorted) {
    const t = b.battle_time.getTime();
    if (!cur || startsSession(cur.endMs, t)) {
      cur = {
        startMs: t,
        endMs: t,
        battles: 0,
        won: 0,
        lost: 0,
        drawn: 0,
        by_mode: {},
        trophy_net: 0,
        // The running ladder net furthest from zero, signed: a rung on
        // the net is crossed by how far it moved, which the final net
        // need not show (#373: crossed 150, ended at +117).
        trophy_net_peak: 0,
        // Every trophy-bearing mode's own net (feedback #381, #382):
        // trophy_net is Trophy Road's alone, while Path of Legends and the
        // seasonal Trophy Road (event content) report a trophy_change too,
        // which battles_performance's net_trophies sums. Keyed by mode
        // group, only for modes whose battles reported a delta. A
        // challenge's +1 a win moves its win counter, not a standing, and
        // is left out (#384).
        trophy_net_by_mode: {},
        run: 0,
        won_in_a_row: 0,
        // Rungs crossed so far, and which of those crossings this window
        // learned (the battle that crossed it, for the item's instant).
        crossed: [],
        crossings: [],
        newly: [],
        // Every crossing with when it was played and learned, whatever
        // the window: what a clan's stored standout keeps (SUPERSET).
        every: [],
        decks: new Map(),
        events: new Map(),
        // Ranked as the game tells it (2026-11-16): the league each
        // battle started in, the climbs the sitting's own battles show,
        // and Ultimate Champion's rating.
        ranked: null,
        // The recorded players met in the sitting: 2v2 partners, and
        // opponents in friendly and clanmate battles. Named after, by
        // nameSessions, only when the record follows them.
        partners: new Map(),
        // Wins that took the King Tower, and wins the tiebreaker decided
        // at 5:00 (2026-11-17): winsOf says which.
        three_crown_wins: 0,
        overtime_wins: 0,
        spark: [],
        // When the record LEARNED this session (Gym #162): the latest
        // commit of a battle this window learned, the instant that
        // selects the session into a window.
        learnedMs: null,
      };
      sessions.push(cur);
    }
    cur.endMs = t;
    if (b.created_at && learned(b)) {
      const c = b.created_at.getTime();
      if (cur.learnedMs === null || c > cur.learnedMs) cur.learnedMs = c;
    }
    cur.battles += 1;
    // Server-only (SPARK): the website's sparkline and Home's sitting
    // line ("best win 3-0", "two 3-crown wins"), never MCP's facts.
    const scored =
      typeof b.crowns === "number" && typeof b.crowns_against === "number";
    const how = winOf(b);
    if (how.three) cur.three_crown_wins += 1;
    if (how.overtime) cur.overtime_wins += 1;
    cur.spark.push({
      outcome: b.outcome ?? null,
      margin: scored ? b.crowns - b.crowns_against : null,
      ...(scored ? { crowns: b.crowns, against: b.crowns_against } : {}),
      three: how.three === true,
      overtime: how.overtime === true,
    });
    if (b.outcome === "win") {
      cur.won += 1;
      cur.run += 1;
      if (cur.run > cur.won_in_a_row) cur.won_in_a_row = cur.run;
    } else {
      if (b.outcome === "loss") cur.lost += 1;
      else cur.drawn += 1;
      cur.run = 0;
    }
    const g = modeGroupOf(b.type, b.event_tag);
    cur.by_mode[g] = (cur.by_mode[g] ?? 0) + 1;
    // Ranked's +30 a win below Ultimate Champion moves no standing
    // (2026-11-16): only a rated battle's change is a net.
    if (
      typeof b.trophy_change === "number" &&
      trophiesAreStanding(b.type, b.event_tag, b.game_mode_name) &&
      (g !== "ranked" || rankedRating(b) !== null)
    )
      cur.trophy_net_by_mode[g] =
        (cur.trophy_net_by_mode[g] ?? 0) + b.trophy_change;
    if (g === "ranked") rankedStep(cur, b, t);
    for (const p of b.mates ?? []) partnerStep(cur, p, "with");
    if (g === "casual")
      for (const p of b.foes ?? []) partnerStep(cur, p, "against");
    if (g === "ladder") {
      cur.trophy_net += b.trophy_change ?? 0;
      if (Math.abs(cur.trophy_net) > Math.abs(cur.trophy_net_peak))
        cur.trophy_net_peak = cur.trophy_net;
    }
    if (b.deck_hash && !DRAWN_DECKS.has(b.deck_selection))
      cur.decks.set(b.deck_hash, (cur.decks.get(b.deck_hash) ?? 0) + 1);
    if (b.event_tag && g === "event") eventStep(cur, b);
    for (const [key, rungs] of Object.entries(SESSION_RUNGS)) {
      // The value the rung is judged on, signed: a trophy rung is crossed
      // by the net's distance from zero, up or down.
      const value = cur[key];
      for (const rung of rungs) {
        const label = `${key}>=${rung}`;
        const reached =
          key === "trophy_net" ? Math.abs(value) >= rung : value >= rung;
        if (reached && !cur.crossed.includes(label)) {
          cur.crossed.push(label);
          const crossing = {
            rung: label,
            key,
            threshold: rung,
            value,
            at: iso(t),
            // The battle that crossed it (2026-10-11): the how, by id.
            battle_id: b.battle_id ?? null,
          };
          cur.crossings.push(crossing);
          cur.every.push({
            label,
            at: iso(t),
            learned_at: b.created_at ? iso(b.created_at.getTime()) : null,
          });
          if (learned(b))
            cur.newly.push({
              label,
              at: t,
              learnedAt: b.created_at ? b.created_at.getTime() : t,
            });
        }
      }
    }
  }
  return sessions.map((s) => ({
    started_at: iso(s.startMs),
    ended_at: iso(s.endMs),
    duration_s: Math.round((s.endMs - s.startMs) / 1000),
    battles: s.battles,
    won: s.won,
    lost: s.lost,
    drawn: s.drawn,
    by_mode: s.by_mode,
    trophy_net: s.trophy_net,
    trophy_net_peak: s.trophy_net_peak,
    trophy_net_by_mode: s.trophy_net_by_mode,
    won_in_a_row: s.won_in_a_row,
    ...(s.three_crown_wins > 0 ? { three_crown_wins: s.three_crown_wins } : {}),
    ...(s.overtime_wins > 0 ? { overtime_wins: s.overtime_wins } : {}),
    open: toMs - s.endMs < SESSION_GAP_MS,
    crossed: s.crossed,
    crossings: s.crossings,
    newly: s.newly,
    every: s.every,
    ...(s.ranked ? { ranked: rankedFacts(s.ranked) } : {}),
    deckCounts: s.decks,
    eventCounts: s.events,
    partnerCounts: s.partners,
    spark: s.spark,
    learned_at: s.learnedMs === null ? null : iso(s.learnedMs),
  }));
}

/** One Ranked battle into its sitting's ranked facts. */
function rankedStep(cur, b, t) {
  const r = (cur.ranked ??= {
    battles: 0,
    won: 0,
    lost: 0,
    leagues: [],
    promotions: [],
    last: null,
    rating: null,
  });
  r.battles += 1;
  if (b.outcome === "win") r.won += 1;
  else if (b.outcome === "loss") r.lost += 1;
  const league = Number.isInteger(b.league_number) ? b.league_number : null;
  if (league !== null) {
    // A climb inside the sitting: the league rose between two stamped
    // battles and the last battle at the lower league was a win, the
    // promoting battle (a battle's league is the one it started in).
    // A rise after a loss is not told: the record missed a battle.
    const prev = r.last;
    if (prev && league > prev.league && prev.outcome === "win")
      r.promotions.push({
        from: prev.league,
        to: league,
        from_name: rankedLeagueName(prev.league),
        to_name: rankedLeagueName(league),
        battle_id: prev.battle_id ?? null,
        at: iso(prev.t),
      });
    if (!r.leagues.includes(league)) r.leagues.push(league);
    r.last = { league, outcome: b.outcome, battle_id: b.battle_id, t };
  }
  const rating = rankedRating(b);
  if (rating !== null) {
    r.rating ??= { from: rating, to: null };
    r.rating.to =
      typeof b.trophy_change === "number" ? rating + b.trophy_change : rating;
  }
}

/** A sitting's ranked facts on the wire. */
function rankedFacts(r) {
  const first = r.leagues[0] ?? null;
  const last = r.last?.league ?? null;
  return {
    battles: r.battles,
    won: r.won,
    lost: r.lost,
    league_from: first,
    league_from_name: rankedLeagueName(first),
    league_to: last,
    league_to_name: rankedLeagueName(last),
    promotions: r.promotions,
    ...(r.rating ? { rating: r.rating } : {}),
  };
}

/** One recorded meeting with another player. */
function partnerStep(cur, tag, how) {
  if (!tag) return;
  const p = cur.partners.get(tag) ?? { with: 0, against: 0 };
  p[how] += 1;
  cur.partners.set(tag, p);
}

/** One event battle into its event's run. A challenge's counter is its
 *  wins so far (startingTrophies, absent at 0) and +1 a win, nothing on
 *  a loss (cr-agent-api-docs challenges.md); an event whose battles move
 *  anything else keeps its own standing and has no run counter. */
function eventStep(cur, b) {
  const e = cur.events.get(b.event_tag) ?? {
    battles: 0,
    won: 0,
    lost: 0,
    game_mode: null,
    drawn_decks: false,
    counter: true,
    run_wins: null,
  };
  e.battles += 1;
  if (b.outcome === "win") e.won += 1;
  else if (b.outcome === "loss") e.lost += 1;
  e.game_mode ??= b.game_mode_name ?? null;
  if (DRAWN_DECKS.has(b.deck_selection)) e.drawn_decks = true;
  const change = b.trophy_change ?? null;
  const counts =
    (b.outcome === "win" && (change === 1 || change === null)) ||
    (b.outcome !== "win" && change === null);
  if (!counts || trophiesAreStanding(b.type, b.event_tag, b.game_mode_name))
    e.counter = false;
  else if (typeof b.starting_trophies === "number" || change === 1) {
    const reached = (b.starting_trophies ?? 0) + (change === 1 ? 1 : 0);
    if (e.run_wins === null || reached > e.run_wins) e.run_wins = reached;
  }
  cur.events.set(b.event_tag, e);
}

/** The decks and named events a sitting was played with (#375): each
 *  deck by its archetype label, most played first, and each in-game
 *  event by the title /events gave it. Labels come from the record
 *  (deckIdentities, game_event), never a hand list. */
const SESSION_DECKS_CAP = 3;
export async function nameSessions(db, sessions, named = null) {
  const hashes = sessions.flatMap((s) => [...s.deckCounts.keys()]);
  const tags = [...new Set(sessions.flatMap((s) => [...s.eventCounts.keys()]))];
  const partnerTags = [
    ...new Set(sessions.flatMap((s) => [...(s.partnerCounts?.keys() ?? [])])),
  ];
  // A batch read (prefetchPlayers) named every deck and event its battles
  // carry, so a session drawn from them asks nothing more.
  const ids = named
    ? named.ids
    : hashes.length
      ? await deckIdentities(db, hashes)
      : new Map();
  const titles = named ? named.titles : await eventTitles(db, tags);
  const people = named?.partners ?? (await recordedPartners(db, partnerTags));
  for (const s of sessions) {
    // Deck labels merge: two forms of one archetype are one deck to say.
    const byLabel = new Map();
    for (const [hash, n] of s.deckCounts) {
      // A deck with no card costs recorded has no shape to name.
      const archetype = ids.get(hash)?.archetype;
      if (!archetype?.label || archetype.family === "unclassified") continue;
      byLabel.set(archetype.label, (byLabel.get(archetype.label) ?? 0) + n);
    }
    s.decks = [...byLabel.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, SESSION_DECKS_CAP)
      .map(([label, battles]) => ({ label, battles }));
    // The top label's most played deck, its eight cards with their costs,
    // for the website's deck row: from the same identities, no read.
    const top = s.decks[0]?.label ?? null;
    let topHash = null;
    for (const [hash, n] of s.deckCounts)
      if (
        ids.get(hash)?.archetype?.label === top &&
        (topHash === null || n > s.deckCounts.get(topHash))
      )
        topHash = hash;
    const cards = topHash ? deckCardsWithCost(ids.get(topHash)) : null;
    s.deckRow = cards?.length ? { label: top, cards } : null;
    s.events = [...s.eventCounts.entries()]
      .sort((a, b) => b[1].battles - a[1].battles)
      .map(([event_tag, e]) => ({
        event_tag,
        name: cleanEventName(titles.get(event_tag)),
        battles: e.battles,
        won: e.won,
        lost: e.lost,
        game_mode: e.game_mode,
        ...(e.drawn_decks ? { drawn_decks: true } : {}),
        ...(e.counter && e.run_wins !== null ? { run_wins: e.run_wins } : {}),
      }));
    // Who the sitting was played with or against, among the players the
    // record follows: a stranger met in a battle is never named here.
    const together = [...(s.partnerCounts ?? new Map()).entries()]
      .filter(([tag]) => people.has(tag))
      .map(([player_tag, p]) => ({
        player_tag,
        name: people.get(player_tag),
        with: p.with,
        against: p.against,
      }))
      .sort(
        (a, b) =>
          b.with + b.against - (a.with + a.against) ||
          a.player_tag.localeCompare(b.player_tag),
      )
      .slice(0, SESSION_PARTNERS_CAP);
    if (together.length) s.together = together;
  }
  return sessions;
}

const SESSION_PARTNERS_CAP = 3;
/** The partners the record follows, by in-game name (the public game
 *  name, never a nickname): a player with an active recording, or a
 *  current member of a clan with one. */
export async function recordedPartners(db, tags) {
  if (tags.length === 0) return new Map();
  const { rows } = await db.query(
    `select p.player_tag, p.name
       from player p
      where p.player_tag = any($1::text[])
        and (exists (select 1 from recording r
                      where r.subject_type = 'player'
                        and r.subject_tag = p.player_tag
                        and r.status = 'active')
             or exists (select 1 from clan_membership cm
                          join recording r on r.subject_type = 'clan'
                           and r.subject_tag = cm.clan_tag
                           and r.status = 'active'
                         where cm.player_tag = p.player_tag
                           and cm.left_observed_at is null))`,
    [tags],
  );
  return new Map(rows.map((r) => [r.player_tag, r.name ?? null]));
}

export async function eventTitles(db, tags) {
  if (tags.length === 0) return new Map();
  const { rows } = await db.query(
    `select event_tag, title from game_event where event_tag = any($1::text[])`,
    [tags],
  );
  return new Map(rows.map((r) => [r.event_tag, r.title]));
}

/**
 * Whether a clan entry's war line tallies decks: only the war day IN
 * PROGRESS of the week in progress (Jamie 2026-09-25: a closed day's
 * per-member decks would place the game's counter on a day the record
 * cannot place reliably), and only until the race finishes, since decks
 * count against four a war day up to the finish (DECISIONS; #376: a
 * 09:48 finish, then "war day 4: 49 untouched" read from the next day).
 */
export function warDeckTallyOpen({
  period,
  sameWeek,
  finishedAt,
  toMs,
  nowMs,
}) {
  if (!period || !sameWeek) return false;
  if (nowMs < period.startMs || nowMs >= period.endMs) return false;
  const finishedBy =
    finishedAt !== null &&
    finishedAt !== undefined &&
    Date.parse(finishedAt) <= Math.min(toMs, nowMs);
  return !finishedBy;
}

/**
 * How a win was won, as far as its crowns prove (2026-11-17, the owner's
 * "interesting and already collecting"): `three` when it took the King
 * Tower (three crowns in a battle that is one game, never a duel's summed
 * games or a boat battle), `overtime` when the crowns were level in a
 * head-to-head battle, so overtime ran out and the tiebreaker decided it
 * at exactly 5:00 (durationOf). A win in overtime by a tower is not
 * provable from the log and is never said.
 */
const SUMMED_OR_BOAT = /^(riverRaceDuel|boatBattle)/;
function winOf(b) {
  if (b.outcome !== "win" || typeof b.crowns !== "number") return {};
  return {
    three: b.crowns >= 3 && !SUMMED_OR_BOAT.test(String(b.type ?? "")),
    overtime:
      durationOf(
        { crowns: b.crowns },
        typeof b.crowns_against === "number"
          ? { crowns: b.crowns_against }
          : null,
        b.type,
      )?.basis === "overtime_expired",
  };
}

/** The wire shape of a session: the bookkeeping fields stay here. */
export function sessionFacts({
  crossed: _c,
  crossings: _x,
  newly: _n,
  every: _v,
  learned_at: _l,
  deckCounts: _d,
  eventCounts: _e,
  partnerCounts: _p,
  spark: _s,
  deckRow: _r,
  ...rest
}) {
  return rest;
}

/* ------------------------------------------------------------------ */
/* Player entry                                                        */
/* ------------------------------------------------------------------ */

/** A player's last profile at or before an instant: `tagSql` names the
 *  player (`$1`, or a batch's lateral column). One probe of
 *  player_snapshot_daily_profile_time (0262); without it the read took
 *  every day row of the player from the heap and sorted them
 *  (cold-read-plan.test.mjs). */
export const snapshotSql = (tagSql, atMs) =>
  `select profile_observed_at as observed_at, trophies, best_trophies, arena_id,
          collection_level, wins, battle_count,
          donations,
          pol_league as league, pol_trophies as rating, pol_rank as rank
     from player_snapshot_daily
    where player_tag = ${tagSql} and profile_observed_at is not null
      and profile_observed_at <= ${ts(atMs)}
    order by profile_observed_at desc limit 1`;

export async function snapshotAt(db, tag, atMs) {
  const { rows } = await db.query(snapshotSql("$1", atMs), [tag]);
  return rows[0] ?? null;
}
