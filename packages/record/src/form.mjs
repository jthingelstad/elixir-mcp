/**
 * Form: "am I improving?" read back as numbers (2026-10-08).
 *
 * Elixir says what happened; this sets one stretch of a player's own
 * record beside another, in one mode, and stops there. Two readings:
 *
 *  - the week: one game week against the four before it (Stats'
 *    "This week vs your last 4" strip, and the line in Tuesday's Arena
 *    mail);
 *  - the deck change: the season before and since the first battle on
 *    the deck the player has played most this season (Stats);
 *  - the season: the season beside the one before it (Stats, Jamie
 *    2026-10-20), a running one also beside last season to the same
 *    point; each side is shaped alone (seasonSide), under the same
 *    minimum.
 *
 * Every number is battles_performance's own (`window`/`compare_window`,
 * or `before`/`after`), one call, one mode: modes are different games,
 * so nothing here pools them, and nothing here computes a rate. The
 * shaping only decides what may be shown: a side under
 * FORM_MIN_BATTLES is too few to set beside another, and then nothing
 * is shown. No verdict, no score, no "better" (docs/DECISIONS.md).
 *
 * Pure and browser-safe: the Stats page and the jobs Lambda's mail
 * builder both import it, so the windows, the minimum and the shape
 * are one function, not two.
 */

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/** The fewest battles each side needs before it is set beside the
 *  other: decided battles for the win rate, head-to-head battles for
 *  the three-crown rate, the mode's battles for net trophies. Below it
 *  on either side, that number is not shown; below it for the win rate,
 *  nothing is. Ten is a week of a few short sessions. */
export const FORM_MIN_BATTLES = 10;

/** How many game weeks the week is set beside. */
export const FORM_PREVIOUS_WEEKS = 4;

/** The modes whose battles move trophies (Trophy Road) or the Path of
 *  Legends rating and league trophies: net_trophies means something
 *  only there. */
const TROPHY_MODES = new Set(["ladder", "ranked"]);

const iso = (ms) => new Date(ms).toISOString();

/** The start of the game week holding `atMs`: the most recent Monday
 *  10:00Z at or before it, the policy grid every clan shares (docs
 *  clocks.md) and the week the Arena mail reports. UTC throughout; a
 *  time zone only names it on a page. */
export function gameWeekStartMs(atMs = Date.now()) {
  const d = new Date(atMs);
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  let monday = Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate() - dow,
    10,
  );
  if (monday > atMs) monday -= WEEK_MS;
  return monday;
}

/** The two windows: the game week starting at `weekStartMs` (to its
 *  end, or open to now while it runs) and the four whole game weeks
 *  before it. */
export function formWindows(weekStartMs, { running = false } = {}) {
  return {
    week: {
      from: iso(weekStartMs),
      to: running ? null : iso(weekStartMs + WEEK_MS),
    },
    previous: {
      from: iso(weekStartMs - FORM_PREVIOUS_WEEKS * WEEK_MS),
      to: iso(weekStartMs),
    },
  };
}

/** battles_performance's arguments for the week reading: the week as
 *  the window, the four before as compare_window, in one mode. */
export function formArgs(windows, mode, base = {}) {
  return {
    ...base,
    from: windows.week.from,
    ...(windows.week.to ? { to: windows.week.to } : {}),
    compare_from: windows.previous.from,
    compare_to: windows.previous.to,
    mode,
  };
}

const count = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const rate = (v) => (v == null || !Number.isFinite(Number(v)) ? null : v);

/**
 * A window's net trophies as a page shows them: battles_performance's
 * `net_trophies`, or null when the window's only trophy numbers were
 * Ranked wins below Ultimate Champion (`unrated_ranked_trophies` above
 * 0 and no net). Those move no standing, so the tool leaves them out of
 * the net (Jamie, 2026-11-29, #1242) and there is none to show: a 0
 * there would read as breaking even. The same holds for a weekly row.
 */
export function standingNet(w) {
  const net = w?.net_trophies;
  if (net == null) return null;
  return net === 0 && count(w.unrated_ranked_trophies) > 0 ? null : net;
}

/** One side's numbers, each beside the count it is over. */
function side(w) {
  if (!w) return null;
  return {
    battles: count(w.battles),
    wins: count(w.wins),
    losses: count(w.losses),
    draws: count(w.draws),
    decided_battles: count(w.decided_battles),
    win_rate: rate(w.win_rate),
    head_to_head_battles: count(w.head_to_head_battles),
    three_crown_rate: rate(w.three_crown_rate),
    three_crowned_against_rate: rate(w.three_crowned_against_rate),
    close_wins: w.close_wins == null ? null : count(w.close_wins),
    close_losses: w.close_losses == null ? null : count(w.close_losses),
    longest_win_streak:
      w.longest_win_streak == null ? null : count(w.longest_win_streak),
    streak_battles: w.streak_battles == null ? null : count(w.streak_battles),
    net_trophies: standingNet(w),
  };
}

/** Two sides of one mode, or null when either is too few to set beside
 *  the other. A number whose own count is under the minimum on either
 *  side is dropped from both (null), so a pair is always like for like. */
function pair(a, b, mode) {
  const x = side(a);
  const y = side(b);
  const enough = (k) =>
    x && y && x[k] >= FORM_MIN_BATTLES && y[k] >= FORM_MIN_BATTLES;
  if (!enough("decided_battles") || x.win_rate == null || y.win_rate == null)
    return null;
  const crowns =
    enough("head_to_head_battles") &&
    x.three_crown_rate != null &&
    y.three_crown_rate != null;
  const trophies =
    TROPHY_MODES.has(mode) &&
    enough("battles") &&
    x.net_trophies != null &&
    y.net_trophies != null;
  // The tool's 15.2.0 numbers: three-crowned against shares the
  // three-crown rate's count; close games and the longest win streak
  // are counts over the decided battles, already at the minimum here.
  // Each shows only when both sides carry it (an older answer has none).
  const against =
    enough("head_to_head_battles") &&
    x.three_crowned_against_rate != null &&
    y.three_crowned_against_rate != null;
  const both = (k) => x[k] != null && y[k] != null;
  const close = both("close_wins") && both("close_losses");
  const streak = both("longest_win_streak") && both("streak_battles");
  const keep = (s) => ({
    ...s,
    three_crown_rate: crowns ? s.three_crown_rate : null,
    three_crowned_against_rate: against ? s.three_crowned_against_rate : null,
    close_wins: close ? s.close_wins : null,
    close_losses: close ? s.close_losses : null,
    longest_win_streak: streak ? s.longest_win_streak : null,
    streak_battles: streak ? s.streak_battles : null,
    net_trophies: trophies ? s.net_trophies : null,
  });
  return { mode, a: keep(x), b: keep(y) };
}

/** The week reading from battles_performance's answer to formArgs:
 *  `{mode, week, previous}`, or null below the minimum. */
export function weekForm(perf, mode) {
  const p = pair(perf?.window, perf?.compare_window, mode);
  return p ? { mode, week: p.a, previous: p.b } : null;
}

/** How far a closed game week's win rate must sit above the four weeks
 *  before it for the Timeline to say so (week_form, 2026-11-22): ten
 *  percentage points, as battles_performance rounds its rates.
 *  [engineering default] */
export const WEEK_FORM_RISE = 0.1;

/** The week reading the Timeline posts (week_form): weekForm's reading
 *  when the week's win rate is at least WEEK_FORM_RISE above the four
 *  weeks', else null. Only a rise: a step down is not put in front of
 *  friends. Compared in thousandths, the rates' own precision, so 0.62
 *  beside 0.52 is a rise of exactly ten points. */
export function weekFormRise(perf, mode) {
  const f = weekForm(perf, mode);
  if (!f) return null;
  const rise =
    Math.round(f.week.win_rate * 1000) - Math.round(f.previous.win_rate * 1000);
  return rise >= Math.round(WEEK_FORM_RISE * 1000) ? f : null;
}

/**
 * The deck change in one mode's season, from battles_decks' answer for
 * that season and mode sorted by battles (its first row is the deck
 * played most). It changed when that deck's first battle in the window
 * came after the window opened and other decks were played before it:
 * the split is that first battle. Null otherwise. The deck is named by
 * its archetype label, as battles_decks names it; a label is vocabulary,
 * never a verdict.
 */
export function deckChange(decks) {
  const top = decks?.decks?.[0];
  const opened = Date.parse(decks?.applied?.window?.from ?? "");
  const first = Date.parse(top?.first_used ?? "");
  if (!top || !Number.isFinite(first) || !Number.isFinite(opened)) return null;
  if (first <= opened) return null;
  if (count(decks.total_battles_in_window) <= count(top.battles)) return null;
  return {
    deck_hash: top.deck_hash,
    label: top.archetype_label ?? null,
    battles: count(top.battles),
    wins: count(top.wins),
    losses: count(top.losses),
    since: top.first_used,
  };
}

/** The deck reading from battles_performance's before_after answer
 *  (before_after = deckChange's `since`): `{mode, before, since}`, or
 *  null below the minimum. */
export function deckForm(perf, mode) {
  const p = pair(perf?.before, perf?.after, mode);
  return p ? { mode, before: p.a, since: p.b } : null;
}

const HOUR_MS = 3_600_000;

/**
 * The season reading's same-point window (2026-10-20): last season from
 * its start to as far into it as the running season is now, to the
 * whole hour, so a page left open keeps one window and a reload within
 * the hour reads the same one. `startsAt` is the running season's start,
 * `previousStartsAt`/`previousEndsAt` last season's bounds, as the tools
 * named them. Null when the season is under an hour old, or when it has
 * run as long as last season did: then last season in full is the same
 * point, and the page sets that beside it instead.
 */
export function samePointWindow({
  startsAt,
  previousStartsAt,
  previousEndsAt,
  nowMs,
}) {
  const start = Date.parse(startsAt ?? "");
  const prevStart = Date.parse(previousStartsAt ?? "");
  const prevEnd = Date.parse(previousEndsAt ?? "");
  if (![start, prevStart, prevEnd, nowMs].every(Number.isFinite)) return null;
  const elapsed = Math.floor((nowMs - start) / HOUR_MS) * HOUR_MS;
  if (elapsed < HOUR_MS) return null;
  const to = prevStart + elapsed;
  if (to >= prevEnd) return null;
  return { from: iso(prevStart), to: iso(to) };
}

/**
 * One side of the season reading: a battles_performance window (its
 * `window` or `compare_window`) and, when it was read, battles_decks'
 * answer over the same stretch. Null when the side is under
 * FORM_MIN_BATTLES decided battles, as a side of the other two
 * readings is: then it is not set beside another. Otherwise its counts,
 * its win rate, net trophies where trophies move, and decks played, the
 * tool's `total_decks` over the battles that had one (null when that
 * read was not made or failed).
 */
export function seasonSide(window, mode, decks = null) {
  const s = side(window);
  if (!s || s.decided_battles < FORM_MIN_BATTLES || s.win_rate == null)
    return null;
  return {
    battles: s.battles,
    wins: s.wins,
    losses: s.losses,
    draws: s.draws,
    decided_battles: s.decided_battles,
    win_rate: s.win_rate,
    net_trophies: TROPHY_MODES.has(mode) ? s.net_trophies : null,
    // 15.2.0: close games and the longest win streak over the decided
    // battles; three-crowned against over head-to-head battles, shown
    // only at the minimum. Null where the answer predates them.
    close_wins: s.close_wins,
    close_losses: s.close_losses,
    longest_win_streak: s.streak_battles == null ? null : s.longest_win_streak,
    streak_battles: s.streak_battles,
    head_to_head_battles: s.head_to_head_battles,
    three_crowned_against_rate:
      s.head_to_head_battles >= FORM_MIN_BATTLES
        ? s.three_crowned_against_rate
        : null,
    decks: decks ? count(decks.total_decks) : null,
    deck_battles: decks ? count(decks.total_battles_in_window) : 0,
  };
}
