/**
 * Stats: your season, read back (design canvas, 2026-10-01; Ladder, at
 * /ladder, until 2026-11-12). A section of Elixir itself at STATS, in the
 * same app and the same shell. A scope
 * bar (player, season, mode, freshness) and four tabs replaced its rail
 * (redesign step 5, 2026-11-06).
 *
 * Everything on a Stats page is a fact a tool returned: the record
 * over the season, in one mode at a time. Stats never computes a
 * verdict, a pace or a coaching line (docs/DECISIONS.md: facts, never
 * judgments; no branded or derived player metric). The functions here
 * route and shape; they never rate.
 *
 * MODES ARE DIFFERENT GAMES. Every read passes one `mode`, and nothing
 * on a page pools across modes: Trophy Road and Ranked match
 * by different rules, and war draws opponents from the racing clans.
 */
import { clockAt, monthDayAt, seasonWeek, zoneShort } from "@elixir-mcp/ui";
import { standingNet } from "@elixir-mcp/record/form";
import { logRead } from "../lib/record-journey.js";
import { tagPath } from "../lib/tag-url.js";
import { STATS, STATS_PAGES } from "./paths.js";

// Stats' address and pages live in paths.js, which imports nothing, so the
// site's tests can read them.
export { STATS, STATS_PAGES } from "./paths.js";

/** The mode groups a Stats page reads, one at a time, in chip order.
 *  `key` is the tools' `mode` argument. */
export const MODES = [
  { key: "ladder", label: "Trophy Road" },
  { key: "ranked", label: "Ranked" },
  { key: "war", label: "War" },
  { key: "event", label: "Events" },
  { key: "casual", label: "Casual" },
];

/** The chip that holds Challenge and Tournament (2026-11-05, Q7), shown only
 *  to a player with battles in either this season. It is not a mode the tools
 *  know: a page reads each of the two on its own and never adds them up. */
export const OTHER = { key: "other", label: "Other" };
const OTHER_GROUPS = ["challenge", "tournament"];

const GROUP_LABELS = { challenge: "Challenge", tournament: "Tournament" };
export const modeLabel = (key) =>
  key === OTHER.key
    ? OTHER.label
    : (GROUP_LABELS[key] ?? MODES.find((m) => m.key === key)?.label ?? key);

/** The tools' `mode` arguments a chip reads: one, or Other's two. */
export const readModes = (mode) => (mode === OTHER.key ? OTHER_GROUPS : [mode]);

/** A chip as a sentence names what it reads. */
export const modeWords = (mode) =>
  mode === OTHER.key ? "Challenge and Tournament" : modeLabel(mode);

/** The chips a season shows: the five, then Other when `modes` (a no-mode
 *  battles_performance's window.modes) holds a Challenge or Tournament battle,
 *  or when the address already stands on it. */
export function modeChips(modes, current) {
  const other = OTHER_GROUPS.some((k) => Number(modes?.[k]?.battles ?? 0) > 0);
  return other || current === OTHER.key ? [...MODES, OTHER] : MODES;
}

/** True for a path this section owns. */
export const isStats = (path) =>
  path === STATS || String(path ?? "").startsWith(`${STATS}/`);

/** A Stats path's segments after STATS: ["", page, ...rest]. */
const after = (path) =>
  String(path ?? "")
    .slice(STATS.length)
    .split("/");

/** The page slug a Stats path names, "season" for the bare one. */
export function statsSlug(path) {
  if (!isStats(path)) return "season";
  const [, page] = after(path);
  return STATS_PAGES.some((p) => p.slug === page) ? page : "season";
}

/** A Stats path resolved to one this section serves: the bare STATS
 *  is the season home; a known page is itself; a stale or unknown one,
 *  or anything deeper than a page, falls back to the nearest real one
 *  rather than an empty main. Null for a path that is not Stats'. */
export function statsLegal(path) {
  if (!isStats(path)) return null;
  if (path === STATS) return path;
  const [, page = "", ...rest] = after(path);
  if (page === "" || page === "season") return STATS;
  if (!STATS_PAGES.some((p) => p.slug === page)) return STATS;
  return rest.length ? `${STATS}/${page}` : path;
}

/** Where a Stats path sits in the tabs and in the docs strip. */
export function statsHere(path) {
  const key = statsSlug(path);
  return { key, product: "stats", doc: `stats:${key}` };
}

/** Tab title: the page first, because a tab truncates from the right. */
export function statsTitle(path, site = "Elixir") {
  const page = STATS_PAGES.find((p) => p.slug === statsSlug(path));
  return `${page?.label ?? "Season"} - Stats - ${site}`;
}

/** A Stats address: the page, then the player (no hash, as every tag
 *  in a path or query travels), the mode and the season. Omitted params
 *  stay off; no season is the current one (or the last one with battles,
 *  pickSeason). */
export function statsHref(slug, { player, mode, season } = {}) {
  const path = !slug || slug === "season" ? STATS : `${STATS}/${slug}`;
  const q = new URLSearchParams();
  if (player) q.set("player", tagPath(player));
  if (mode) q.set("mode", mode);
  if (season != null && season !== "") q.set("season", String(season));
  const qs = q.toString();
  return qs ? `${path}?${qs}` : path;
}

/** An address from this page's, with what changes: whose season, which game,
 *  and which season stay unless `over` names them. */
export function scopeHref(slug, search, { slug: to = slug, ...over } = {}) {
  const keep = {
    player: search.player,
    mode: search.mode,
    season: search.season,
    ...over,
  };
  return statsHref(to, { ...keep, player: keep.player ?? undefined });
}

/* --------------------------------------------------------- the season
   Stats reads one season at a time (2026-10-08), named in the address
   (`?season=136`) so a link, a reload or a mail lands on the season it
   meant. The tools take the season themselves ('current', 'previous',
   the month the API names it by, or the river race season number), so
   the page only chooses which one to ask for. */

/** The tools' `season` argument for a `?season=`: a river race season
 *  number (136; the router may hand it over as a number), the month the
 *  API names it by ("2026-09"), "previous", and "current" for nothing or
 *  anything else. */
export function seasonArg(param) {
  if (param == null) return "current";
  const s = String(param).trim();
  if (/^\d{1,4}$/.test(s)) return Number(s);
  if (/^\d{4}-\d{2}$/.test(s)) return s;
  if (s === "previous") return "previous";
  return "current";
}

/** A season as Elixir names it everywhere (the mail, Clan,
 *  Explore's war weeks): "Season 136". A season row with no river race
 *  number yet falls back to its month. */
export function seasonName(season) {
  if (season?.war != null) return `Season ${season.war}`;
  if (season?.month) return `${monthName(season.month)} season`;
  return "This season";
}

/** The key a season travels by in an address: its number, else its month. */
const seasonKey = (s) =>
  s?.war != null ? String(s.war) : String(s?.month ?? "");

/**
 * The seasons a player has on record, newest first, from one
 * battles_performance read that starts at the player's first recorded
 * battle (meta.recorded_since): applied.window.season is the season it
 * starts in and crosses every roll since, the last of which is the
 * season now running. Each comes as the tool named it, with the instant
 * it began (the season's own `starts_at`, or the roll's `at`); nothing
 * here counts or rates them.
 */
export function recordedSeasons(applied) {
  const w = applied?.window;
  const list = [
    w?.season
      ? {
          month: w.season.month,
          war: w.season.war,
          startsAt: w.season.starts_at ?? null,
        }
      : null,
    ...(w?.crosses ?? []).map((c) =>
      c?.to_season ? { ...c.to_season, startsAt: c.at ?? null } : null,
    ),
  ].filter((s) => s && (s.war != null || s.month));
  const seen = new Set();
  const out = [];
  for (const s of list.reverse()) {
    const key = seasonKey(s);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      key,
      war: s.war ?? null,
      month: s.month ?? null,
      startsAt: s.startsAt ?? null,
    });
  }
  return out.map((s, i) => ({ ...s, name: seasonName(s), current: i === 0 }));
}

/**
 * The season on record before the one a page reads (2026-10-20: this
 * season beside the last), the next entry of `seasons` (recordedSeasons,
 * newest first), with `arg`, the tools' `season` argument for it: its
 * number, as an address names it, so the read is the one the season
 * home makes for that season. Undefined while the list is read; null
 * when the record holds no season before it (it is the first on record,
 * or older than the record).
 */
export function previousSeason(seasons, season) {
  if (seasons === undefined) return undefined;
  const list = seasons ?? [];
  const i = list.findIndex((s) => s.key === season?.key);
  const prev = i >= 0 ? (list[i + 1] ?? null) : null;
  return prev ? { ...prev, arg: prev.war ?? prev.month } : null;
}

/**
 * Which season a page reads, from the address and two reads StatsPage
 * makes: `seasons` (recordedSeasons, newest first) and `currentBattles`
 * (the current season's battles over every mode; undefined while it is
 * read, null when it could not be).
 *
 * An address that names a season gets that season, even an empty one.
 * With none, the page reads the current season, unless it has no
 * recorded battle yet and an earlier season is on record: then it reads
 * the one before, and `fallback` names the empty current season, so the
 * page says so and offers it one click away. The first days of every
 * season would otherwise open on an empty page. A refused read falls
 * back to the current season, never a guess.
 */
export function pickSeason(param, { seasons, currentBattles } = {}) {
  const list = seasons ?? [];
  const asked = param != null && String(param).trim() !== "";
  const arg = seasonArg(param);
  const find = (a) =>
    a === "current"
      ? list[0]
      : a === "previous"
        ? list[1]
        : list.find((s) =>
            typeof a === "number" ? s.war === a : s.month === String(a),
          );
  const shape = (a, fallback = null) => {
    const s = find(a) ?? null;
    return {
      arg: a,
      key: s?.key ?? String(a),
      name:
        s?.name ??
        (typeof a === "number"
          ? `Season ${a}`
          : /^\d{4}-\d{2}$/.test(String(a))
            ? `${monthName(a)} season`
            : a === "previous"
              ? "Last season"
              : "This season"),
      current: a === "current" || Boolean(s?.current),
      fallback,
      ready: true,
    };
  };
  if (asked) return shape(arg);
  if (currentBattles === undefined)
    return { ...shape("current"), ready: false };
  if (currentBattles !== 0) return shape("current");
  if (seasons === undefined) return { ...shape("current"), ready: false };
  if (list.length > 1) {
    const prev = list[1];
    return shape(prev.war ?? prev.month, list[0]);
  }
  return shape("current");
}

/** The words a page uses for the season it reads: "this season" for
 *  the one running, "in Season 136" for any other. */
export const seasonWords = (season) =>
  !season || season.current ? "this season" : `in ${season.name}`;

/** A claim that is the reader's own player: the primary or an alt. */
export const isOwnClaim = (c) =>
  Boolean(
    c?.is_primary || c?.relationship === "primary" || c?.relationship === "alt",
  );

/** A claim on a player the reader follows (Follow means Friend). */
export const isFollowedClaim = (c) =>
  Boolean(c && !isOwnClaim(c) && c.relationship === "friend");

/** The players Stats can show: the reader's own, primary first, then alts,
 *  and, when `?player=` names one, a player the reader follows (Jamie,
 *  2026-11-12: "Stats opens for the players you follow", from their player
 *  page). A followed player or a stranger is never listed, and the server
 *  refuses their reads (`POST /api/me/stats`). */
export function statsPlayers(claims, param) {
  const own = (claims ?? []).filter((c) => c?.player_tag && isOwnClaim(c));
  const sorted = [...own].sort(
    (a, b) => Number(Boolean(b.is_primary)) - Number(Boolean(a.is_primary)),
  );
  const want = param == null ? "" : tagPath(String(param)).toUpperCase();
  const followed = want
    ? (claims ?? []).find(
        (c) =>
          c?.player_tag &&
          isFollowedClaim(c) &&
          tagPath(c.player_tag).toUpperCase() === want,
      )
    : null;
  return followed ? [...sorted, followed] : sorted;
}

/** The player a `?player=` names, when it is listed; otherwise the
 *  primary. A tag that is neither yours nor followed never reads a season. */
export function pickPlayer(players, param) {
  const want = param == null ? "" : tagPath(String(param)).toUpperCase();
  return (
    players.find((p) => tagPath(p.player_tag).toUpperCase() === want) ??
    players[0] ??
    null
  );
}

/** The mode a page opens on: the one asked for, when it is one; else
 *  the mode with the most recorded battles in the last 30 days
 *  (the Ladder brief: the default is the mode
 *  played most). `modes` is the season's own, from the scope bar's no-mode
 *  battles_performance read. */
export function pickMode(param, modes) {
  if (param === OTHER.key || MODES.some((m) => m.key === param)) return param;
  const n = (k) => Number(modes?.[k]?.battles ?? 0);
  return MODES.reduce(
    (best, m) => (n(m.key) > n(best) ? m.key : best),
    "ladder",
  );
}

/**
 * The first capture has not landed yet (2026-10-08). A player just added
 * has nothing to read back, and an empty mode or a refusal would read as
 * a fault, so StatsPage shows Pending instead. Taken from the
 * players_summary read the page already makes.
 *
 * The two reads of a first capture land in either order, seconds or
 * minutes apart, and Pending holds until the battle log is in:
 *   * battle log first: the summary refuses `not_recorded` until the
 *     profile lands (it answers from the profile), so pending;
 *   * profile first (the usual order, within seconds of the add): the
 *     summary answers with the profile and no battles, and its meta
 *     already carries recorded_since (the profile snapshot). That is not
 *     a capture yet: pending until the battle log has been read
 *     (source_polls.player_battlelog.observed_at), with battles or with
 *     none (an inactive real player: an empty record is the answer, so
 *     the page never spins forever).
 * A typo'd tag never gets a profile (Clash Royale answers 404, and its
 * battle log for an unknown tag is an empty 200), so it stays pending and
 * Pending says "Tag not found". History older than the summary's 30 days
 * (recorded_since before its window) is a record to show, read or not.
 */
export function capturePending(summary) {
  if (summary?.isError) return summary.error?.code === "not_recorded";
  const data = summary?.data;
  const meta = data?.meta;
  if (!meta) return false;
  if (meta.source_polls?.player_battlelog?.observed_at != null) return false;
  // A battle on record is not the read: a tag Elixir knew as an opponent has
  // one from someone else's log (2026-11-09), so only older history (below)
  // is a record to show before the player's own log is in.
  const since = Date.parse(meta.recorded_since ?? "");
  const from = Date.parse(
    data.applied?.window?.from ??
      (meta.as_of
        ? new Date(Date.parse(meta.as_of) - 30 * 86_400_000).toISOString()
        : ""),
  );
  return !(Number.isFinite(since) && Number.isFinite(from) && since < from);
}

/**
 * Pending's side of the same rule, from the app's first-answer
 * status: the capture has landed once the profile is in and the player's
 * own battle log has been read (with battles, or none for an inactive
 * player). A battle on record is not that read (an opponent stub's, from
 * someone else's log, 2026-11-09). A
 * battle log alone is not enough: the summary still refuses until the
 * profile lands, and one refresh spent then would leave the page pending.
 */
export function captureLanded(player) {
  return Boolean(player?.profile_available && logRead(player));
}

/** A player as the page names them: nickname, name, or the tag. */
export const playerName = (p) => p?.nickname ?? p?.name ?? p?.player_tag ?? "";

/* ---------------------------------------------------------------- time
   The one format lives in the kit (`whenAt`, `useClock`); these names are
   the pieces Stats' ranges and night rows use. */

export { clockAt as clockTime, monthDayAt as shortDay, zoneShort };

/** A date-only string ("2026-09-07", an ISO week's Monday) as "Sep 7",
 *  read as the calendar date it names rather than an instant. */
export function dateLabel(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd ?? ""));
  if (!m) return "";
  return monthDayAt(`${m[1]}-${m[2]}-${m[3]}T12:00:00Z`, "UTC");
}

/** "September" from a season's month, "2026-09". */
export function monthName(ym) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(ym ?? ""));
  if (!m) return "";
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${m[1]}-${m[2]}-15T12:00:00Z`));
}

/* ------------------------------------------------------------- numbers */

const NF = new Intl.NumberFormat("en-US");
export const fmt = (n) => (n == null ? "—" : NF.format(n));

/** A rate the tool returned (0..1) as a whole percent. */
export const pct = (r) => (r == null ? "—" : `${Math.round(r * 100)}%`);

/** A signed number with a true minus: "+29", "−6", "0". */
export function signed(n, digits = 0) {
  if (n == null) return "—";
  const s = Math.abs(n).toFixed(digits);
  if (Number(s) === 0) return digits ? Number(0).toFixed(digits) : "0";
  return `${n > 0 ? "+" : "−"}${Number(s).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

/* ---------------------------------------------------------- the season */

/** The season home's header facts, from battles_performance's applied
 *  window: "Season 136", the days in, and when it ends. */
export function seasonHead(applied) {
  const season = applied?.window?.season ?? null;
  return {
    month: season?.month ?? null,
    name: seasonName(season),
    war: season?.war ?? null,
    age: applied?.window?.season_age_days ?? null,
    startsAt: season?.starts_at ?? null,
    endsAt: season?.ends_at ?? null,
    // A season still running is read to now: its window has no end.
    running: Boolean(season) && applied?.window?.to == null,
  };
}

/** The fourth tile: the trophy range when the tool returned one (the
 *  trophies landed on after each Trophy Road battle), net trophies in
 *  a trophy mode without one, and crowns elsewhere, where trophies do
 *  not move. Each is a number the tool returned, never a blend. */
export function fourthTile(mode, window, floor) {
  const range = floor?.trophy_range;
  if (range && range.lowest != null && range.highest != null)
    return {
      label: "Trophy range",
      value:
        range.lowest === range.highest
          ? fmt(range.lowest)
          : `${fmt(range.lowest)}–${fmt(range.highest)}`,
    };
  // Ranked below Ultimate Champion moves no standing: no net to show.
  const net = standingNet(window);
  if ((mode === "ladder" || mode === "ranked") && net != null)
    return { label: "Net trophies", value: signed(net) };
  if (window?.crowns_for != null && window?.crowns_against != null)
    return {
      label: "Crowns",
      value: `${fmt(window.crowns_for)}–${fmt(window.crowns_against)}`,
    };
  return null;
}

/** The floor callout, from trophy_floor: where the player stood and how
 *  many losses there cost nothing. The tool's own note says why net
 *  trophies mislead there; this is that note, in the page's words. */
export function floorNote(floor, when = "this season") {
  if (!floor?.floored || floor.floor == null) return null;
  const arena = floor.arena?.name ? ` (${floor.arena.name})` : "";
  const n = Number(floor.on_floor_losses ?? 0);
  const losses =
    n === 0
      ? ""
      : ` ${n === 1 ? "One loss" : `${spell(n)} losses`} there cost nothing, so net trophies say more about how recently you played than how well: read the range and the win rate.`;
  return `You stood on the ${fmt(floor.floor)} floor${arena} ${when}.${losses}`;
}

const WORDS = [
  "Zero",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
];
/** Small counts as a word at the start of a sentence, the rest as digits. */
const spell = (n) => WORDS[n] ?? fmt(n);

/** The week-by-week rows from battles_performance group_by week, newest
 *  first. Each is a record, its rate and, in a mode where trophies move, its
 *  net trophies; the bar's share is the row's own win rate (decided wins over
 *  decided battles, the server's one definition), never a second division
 *  here. A partial week still running says "so far". */
export function weekRows(weekly, { net = true, running = false } = {}) {
  const rows = weekly ?? [];
  return rows
    .map((w, i) => {
      const wins = Number(w.wins ?? 0);
      const losses = Number(w.losses ?? 0);
      const open = running && i === rows.length - 1 && Boolean(w.partial);
      return {
        key: w.iso_week ?? w.week_of,
        label: `Week of ${dateLabel(w.week_of)}${
          open ? " (so far)" : w.partial ? " (part of a week)" : ""
        }`,
        wins,
        losses,
        winShare: w.win_rate != null ? Math.round(w.win_rate * 100) : 0,
        note: [
          `${fmt(wins)}–${fmt(losses)}`,
          w.win_rate != null ? `${pct(w.win_rate)} won` : null,
          net && standingNet(w) != null ? signed(standingNet(w)) : null,
        ]
          .filter(Boolean)
          .join(" · "),
      };
    })
    .reverse();
}

/**
 * The line on War's pages (2026-11-05, Q5): this race week's decks and points
 * as the clan war week counts them, beside a war battle list that stays battle
 * by battle. `current` is war_current, `weeks` war_history's member_weeks,
 * `seasonWar` the season the page reads. No "of N": no tool returns the decks
 * possible, and a week still open has no such number. Null when there is
 * nothing to say.
 */
export function warLine({ current, weeks, seasonWar }) {
  if (!current) return null;
  const at = current.period?.source_observed_at ?? null;
  const note =
    current.season_id != null
      ? seasonWeek(
          current.season_id,
          current.section_index != null ? current.section_index + 1 : null,
        )
      : null;
  if (
    (seasonWar != null && current.season_id !== seasonWar) ||
    !(current.standings?.length > 0)
  )
    return { line: "The game hasn't drawn this week's race yet.", note: null };
  if (current.day_kind === "training")
    return {
      line: "This week: training days, so no war decks count yet.",
      note,
    };
  const row = (weeks ?? []).find(
    (w) =>
      w.season_id === current.season_id &&
      w.section_index === current.section_index,
  );
  const decks = Number(row?.decks_used ?? 0);
  if (!decks) return { line: "No war decks used yet this week.", note };
  const points = row?.points != null ? `, ${fmt(row.points)} points` : "";
  return {
    line: `This week: ${fmt(decks)} war ${decks === 1 ? "deck" : "decks"} used${points}.`,
    at,
    note,
    finished: Boolean(current.race_finished_at),
  };
}

/* ---------------------------------------------------------------- form
   "Am I improving?" read back (2026-10-08): two stretches of one mode's
   record side by side, as @elixir-mcp/record/form shaped them from
   battles_performance. The rows only lay the tool's numbers out, each
   beside the battles it is over; no arrow, colour or word says which
   side is the better one. */

const battlesWord = (n) => `${fmt(n)} ${n === 1 ? "battle" : "battles"}`;

/** The 15.2.0 rows both tables share (2026-11-22): close games
 *  (won–lost by exactly one crown, over the head-to-head battles),
 *  how often the player was three-crowned (over the same count) and
 *  the longest win streak (over the tool's streak_battles: every won
 *  and lost battle, boat battles included). A row shows only
 *  when every side carries its number; an older answer carries none. */
function moreRows(list) {
  const rows = [];
  if (list.every((s) => s.close_wins != null && s.close_losses != null))
    rows.push({
      key: "close_games",
      label: "Close games (one crown)",
      cells: list.map((s) => ({
        value: `${fmt(s.close_wins)}–${fmt(s.close_losses)}`,
        said: `${fmt(s.close_wins)} won and ${fmt(s.close_losses)} lost by one crown`,
        count: battlesWord(s.head_to_head_battles),
      })),
    });
  if (list.every((s) => s.three_crowned_against_rate != null))
    rows.push({
      key: "three_crowned_against_rate",
      label: "Three-crowned against",
      cells: list.map((s) => ({
        value: pct(s.three_crowned_against_rate),
        count: battlesWord(s.head_to_head_battles),
      })),
    });
  if (
    list.every((s) => s.longest_win_streak != null && s.streak_battles != null)
  )
    rows.push({
      key: "longest_win_streak",
      label: "Longest win streak",
      cells: list.map((s) => ({
        value: fmt(s.longest_win_streak),
        said: `${fmt(s.longest_win_streak)} ${s.longest_win_streak === 1 ? "win" : "wins"} in a row`,
        count: battlesWord(s.streak_battles),
      })),
    });
  return rows;
}

/** The rows of a form table: win rate, three-crown rate and (in a mode
 *  where trophies move) net trophies, each side's value and count. A
 *  number the shaping dropped (null on both sides) has no row. */
export function formRows(a, b) {
  if (!a || !b) return [];
  const rows = [
    {
      key: "win_rate",
      label: "Win rate",
      cells: [a, b].map((s) => ({
        value: pct(s.win_rate),
        count: battlesWord(s.decided_battles),
      })),
    },
  ];
  if (a.three_crown_rate != null && b.three_crown_rate != null)
    rows.push({
      key: "three_crown_rate",
      label: "Three-crown rate",
      cells: [a, b].map((s) => ({
        value: pct(s.three_crown_rate),
        count: battlesWord(s.head_to_head_battles),
      })),
    });
  if (a.net_trophies != null && b.net_trophies != null)
    rows.push({
      key: "net_trophies",
      label: "Net trophies",
      cells: [a, b].map((s) => ({
        value: signed(s.net_trophies),
        count: battlesWord(s.battles),
      })),
    });
  rows.push(...moreRows([a, b]));
  return rows;
}

/** The rows of the season table (2026-10-20), one cell per side as
 *  @elixir-mcp/record/form's seasonSide shaped it (each at the minimum
 *  or over): won–lost over the battles, the win rate over the decided
 *  battles, net trophies where every side has them, and the decks
 *  played over the battles that had one. Each cell is the tool's number
 *  beside its count; no cell says which side is ahead. */
export function seasonRows(sides) {
  const list = (sides ?? []).filter(Boolean);
  if (list.length < 2) return [];
  const rows = [
    {
      key: "record",
      label: "Won–lost",
      cells: list.map((s) => ({
        value: `${fmt(s.wins)}–${fmt(s.losses)}${s.draws ? `–${fmt(s.draws)}` : ""}`,
        said: `${fmt(s.wins)} won, ${fmt(s.losses)} lost${s.draws ? `, ${fmt(s.draws)} drawn` : ""}`,
        count: battlesWord(s.battles),
      })),
    },
    {
      key: "win_rate",
      label: "Win rate",
      cells: list.map((s) => ({
        value: pct(s.win_rate),
        count: battlesWord(s.decided_battles),
      })),
    },
  ];
  if (list.every((s) => s.net_trophies != null))
    rows.push({
      key: "net_trophies",
      label: "Net trophies",
      cells: list.map((s) => ({
        value: signed(s.net_trophies),
        count: battlesWord(s.battles),
      })),
    });
  rows.push(...moreRows(list));
  rows.push({
    key: "decks",
    label: "Decks played",
    cells: list.map((s) =>
      s.decks == null
        ? { value: "—", count: "not read" }
        : { value: fmt(s.decks), count: battlesWord(s.deck_battles) },
    ),
  });
  return rows;
}

/** How long a record counts as young: the season home offers one next
 *  step until the player's recording is this many days old. 28 is
 *  engineering's default (2026-10-12), four game weeks: by then "This
 *  week vs your last 4" has its weeks to read. One line to change. */
export const YOUNG_RECORD_DAYS = 28;

/**
 * The season home's next step while the record is young (2026-10-12):
 * the record's age in whole days from the recording's start
 * (`recording_active_since`, the tools' meta) and one step, in this
 * order: not verified, Verify (Clan's role powers wait for it);
 * verified and in a recorded clan, open Clan; otherwise, follow a
 * friend. The order is engineering's default, not a ranking of the
 * player. `clanRecorded` null means not known yet, which shows nothing
 * rather than a step that may change on the next read. Null when
 * there is nothing to show.
 */
export function youngRecord({ activeSince, now, verified, clanRecorded }) {
  const start = Date.parse(activeSince ?? "");
  if (!Number.isFinite(start)) return null;
  const days = Math.max(0, Math.floor((now - start) / 86_400_000));
  if (days >= YOUNG_RECORD_DAYS) return null;
  if (!verified) return { days, step: "verify" };
  if (clanRecorded == null) return null;
  return { days, step: clanRecorded ? "clan" : "follow" };
}
