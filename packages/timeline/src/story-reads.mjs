/**
 * What every reader of the stored stories shares
 * (docs/notes/2026-11-28-timeline-story-readers.md,
 * docs/notes/2026-11-28-timeline-stored-weeks-removed.md): the two seams,
 * their counts line, the wakes, and the way back.
 *
 * What a reader may serve as written (`asWritten`) is its own choice: a
 * person waiting serves a refusal for the probes' budget (and a clan's
 * `news`) as written and wakes its write; a reader nobody waits for (mail,
 * a cheer's check) builds every refused subject.
 * Visibility is the builder's: these only choose where a subject's
 * stories come from.
 *
 * The way back: a reader's stored read that fails (a statement past
 * STORY_READ_STATEMENT_MS, any error) logs one `<name>_story_read_failed`
 * line and is served the build from the record with no seams, as every
 * read was before the stories.
 */
import {
  readClansStories,
  readPlayersStories,
  withStatementTimeout,
} from "./story-store.mjs";

let wakes = { wakeStory: null, wakeClan: null };

/**
 * Set the outbox wakes at a Lambda's edge (story-wake.mjs storyWake,
 * storyClanWake; null = none, the sweep finds them), for the readers that
 * take none from their routes. Tests set it and put it back.
 */
export function setStoryWakes({ wakeStory = null, wakeClan = null } = {}) {
  wakes = { wakeStory, wakeClan };
}

/** Every statement of a reader's stored read stops here; past it the
 *  reader is served the build from the record. */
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
 * `fallback()`, the build from the record.
 */
export async function readOrFallback({
  name,
  door,
  read,
  fallback,
  db,
  statementMs = STORY_READ_STATEMENT_MS,
}) {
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
 * A reader's buildTimeline with its subjects from their stored stories:
 * `options` are the reader's own, unchanged, plus the two seams with what
 * it serves as written (`players`, `clans`). Wakes what was served as
 * written, logs one `<name>_story_read` line (counts and ms) and, on any
 * failure, the build from the record alone. `build` is buildTimeline
 * (passed in: this module does not import the builder that imports the
 * store).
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
  log = console.info,
}) {
  return readOrFallback({
    name,
    door,
    db,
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
