/**
 * The readers that take their players and clans from the stored stories
 * (stage 8 of the stored Timeline, 2026-11-28;
 * docs/notes/2026-11-28-timeline-story-readers.md): the one switch, the two
 * seams and their counts line, shared by every reader that moved off a
 * stored week or off a build from the record.
 *
 * The switch is TIMELINE_STORY_HOME with both stored builds `on`
 * (homeReadsDirect): `on` reads stories, anything else is the reader's old
 * path, exactly. Each Lambda sets it once at its edge (setStoryReads, from
 * its environment); unset, as in tests and local runs, it is off. Home's
 * own feed (stage 7) carries the same three values through its routes.
 *
 * What a reader may serve as written (`asWritten`) is its own choice: a
 * person waiting serves a refusal for the probes' budget (and a clan's
 * `news`) as written and wakes its write; a reader nobody waits for (mail,
 * Discord, a cheer's check) builds every refused subject, as before.
 * Visibility is the builder's: these only choose where a subject's
 * stories come from.
 */
import {
  readClansStories,
  readPlayersStories,
  withStatementTimeout,
} from "./story-store.mjs";

/** TIMELINE_STORY_HOME as a mode: `on` only when it says so. */
export const storyHomeOf = (v) => (v === "on" ? "on" : "off");

/** Whether a read goes to the stories: TimelineStoryHome on, and both
 *  stored builds on (players and clans from rows). Switching either build
 *  back off puts every reader back on its old path too. */
export const homeReadsDirect = ({ storyHome, storyBuild, storyClans } = {}) =>
  storyHome === "on" && storyBuild === "on" && storyClans === "on";

let switched = { storyHome: "off", storyBuild: "off", storyClans: "off" };
let wakes = { wakeStory: null, wakeClan: null };

/**
 * Set the switch and the wakes at a Lambda's edge: `{ storyHome,
 * storyBuild, storyClans }` as the environment says them, and the outbox
 * wakes (story-wake.mjs storyWake, storyClanWake; null = none, the sweep
 * finds them). Tests set it and put it back.
 */
export function setStoryReads({
  storyHome = "off",
  storyBuild = "off",
  storyClans = "off",
  wakeStory = null,
  wakeClan = null,
} = {}) {
  switched = {
    storyHome: storyHomeOf(storyHome),
    storyBuild: storyBuild === "on" ? "on" : "off",
    storyClans: storyClans === "on" ? "on" : "off",
  };
  wakes = { wakeStory, wakeClan };
}

/** The three values from a Lambda's environment. */
export const storyReadsOfEnv = (env = process.env) => ({
  storyHome: env.TIMELINE_STORY_HOME,
  storyBuild: env.TIMELINE_STORY_BUILD,
  storyClans: env.TIMELINE_STORY_BUILD_CLANS,
});

/** Whether the readers of this stage read stories now. */
export const storyReadsOn = () => homeReadsDirect(switched);

/** Every statement of a reader's stored read stops here; past it the
 *  reader serves its old path. */
export const STORY_READ_STATEMENT_MS = 2_000;
/** The news probes' time for a reader a person waits on, each kind. */
export const STORY_READ_PROBES_MS = 500;
/** Subjects one read wakes at most. */
const STORY_READ_WAKES = 5;

/**
 * buildTimeline's two seams for a reader: players and clans from their
 * rows, with what each kind may serve as written. `players` and `clans`
 * are the refusals served as written (`[]`: build every refused one).
 * `probesMs` null keeps the store's own budget.
 */
export function storySeams({
  players = [],
  clans = [],
  probesMs = null,
  now = Date.now(),
} = {}) {
  const probe = probesMs === null ? {} : { probesMs };
  return {
    storedPlayers: {
      read: readPlayersStories,
      now,
      ...probe,
      asWritten: players,
    },
    storedClans: { read: readClansStories, now, ...probe, asWritten: clans },
  };
}

const sum = (counts) => Object.values(counts ?? {}).reduce((a, n) => a + n, 0);

/** A built timeline's stored counts as one line's fields: counts and ms,
 *  never a tag. */
export function storyCounts(built) {
  const p = built?.stored_players ?? {};
  const c = built?.stored_clans ?? {};
  return {
    players_stored: (p.stored ?? 0) - sum(p.as_written),
    players_as_written: p.as_written ?? {},
    players_built: p.computed ?? {},
    clans_stored: (c.stored ?? 0) - sum(c.as_written),
    clans_as_written: c.as_written ?? {},
    clans_built: c.computed ?? {},
    ...(p.error ? { players_error: p.error } : {}),
    ...(c.error ? { clans_error: c.error } : {}),
    read_ms: (p.ms ?? 0) + (c.ms ?? 0),
  };
}

/** Wake the writes of the subjects a read served as written, at most
 *  STORY_READ_WAKES; a failed wake is a count, never the read's failure.
 *  `{ sent, failed, cut }`, or 0 when there was nothing to wake. */
export async function wakeBehind(
  built,
  {
    wakeStory = wakes.wakeStory,
    wakeClan = wakes.wakeClan,
    now = Date.now(),
  } = {},
) {
  const due = [
    ...(built?.stored_behind ?? []).map((tag) => [wakeStory, tag]),
    ...(built?.stored_clans_behind ?? []).map((tag) => [wakeClan, tag]),
  ].filter(([wake]) => wake);
  if (!due.length) return 0;
  const sent = await Promise.allSettled(
    due.slice(0, STORY_READ_WAKES).map(([wake, tag]) => wake(tag, now)),
  );
  return {
    sent: sent.filter((r) => r.status === "fulfilled").length,
    failed: sent.filter((r) => r.status === "rejected").length,
    cut: Math.max(0, due.length - STORY_READ_WAKES),
  };
}

/** One counts-and-ms line; a log that fails never fails the read. */
export function logStoryLine(log, at, line) {
  try {
    log(JSON.stringify({ at, ...line }));
  } catch {
    // Never the read's failure.
  }
}

/**
 * A reader's stored read with its way back: `read()` under
 * STORY_READ_STATEMENT_MS (every statement), and on any failure one
 * `<name>_story_read_failed` line (the door and the error's class) and
 * `fallback()`, the reader's old path. Off, it is `fallback()` alone.
 */
export async function readOrFallback({
  name,
  door,
  read,
  fallback,
  db,
  statementMs = STORY_READ_STATEMENT_MS,
  on = storyReadsOn(),
}) {
  if (!on) return fallback();
  try {
    return db
      ? await withStatementTimeout(db, statementMs, read)
      : await read();
  } catch (err) {
    logStoryLine(console.error, `${name}_story_read_failed`, {
      door,
      error: err?.code ?? err?.name ?? "error",
    });
    return fallback();
  }
}

/**
 * A reader's buildTimeline with its subjects from their stored stories
 * when the switch is on: `options` are the reader's own, unchanged, plus
 * the two seams with what it serves as written (`players`, `clans`). Wakes
 * what was served as written, logs one `<name>_story_read` line (counts
 * and ms) and, on any failure, the build from the record alone, as off.
 * `build` is buildTimeline (passed in: this module does not import the
 * builder that imports the store).
 */
export function buildFromStories({
  db,
  build,
  subjects,
  options,
  name,
  door = name,
  players = [],
  clans = [],
  probesMs = null,
  on = storyReadsOn(),
  log = console.info,
}) {
  return readOrFallback({
    name,
    door,
    db,
    on,
    read: async () => {
      const started = Date.now();
      const built = await build(db, subjects, {
        ...options,
        ...storySeams({ players, clans, probesMs }),
      });
      const woken = await wakeBehind(built);
      logStoryLine(log, `${name}_story_read`, {
        door,
        ...storyCounts(built),
        wakes: woken,
        total_ms: Date.now() - started,
        items: built.timeline?.length ?? 0,
      });
      return built;
    },
    fallback: () => build(db, subjects, options),
  });
}
