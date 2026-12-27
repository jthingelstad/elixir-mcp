/**
 * Home's week, and the bell's, read from the stored stories at request
 * time (docs/notes/2026-11-28-timeline-story-home-read.md,
 * docs/notes/2026-11-28-timeline-story-readers.md,
 * docs/notes/2026-11-28-timeline-stored-weeks-removed.md).
 *
 * Every read is the week ending now: the timeline builder with both
 * seams (buildTimeline's storedPlayers and storedClans; story-reads.mjs),
 * so a followed player or clan whose rows are proved current is not built,
 * then the live layer (highlights, attested facts, Clan's own telling).
 * Nothing is stored. A stored read that fails is logged and served the
 * build from the record with no seams.
 *
 * Nothing here changes what an item says or who may see it: the items are
 * the builder's, for the same reader.
 */
import { createHash } from "node:crypto";
import {
  buildTimeline,
  clanStoriesFor,
  followedAccountIds,
  shownAt,
  subjectsFor,
  windowFacts,
  windowHighlights,
} from "./entries.mjs";
import { TIMELINE_LOOKBACK_MS } from "./lookback.mjs";
import { withStatementTimeout } from "./story-store.mjs";
import {
  STORY_READ_PROBES_MS,
  STORY_READ_STATEMENT_MS,
  logStoryLine,
  readOrFallback,
  storyCounts,
  storySeams,
  wakeBehind,
} from "./story-reads.mjs";

/** The week Home shows: the Timeline's one look-back (lookback.mjs). */
export const HOME_WEEK_MS = TIMELINE_LOOKBACK_MS;
/** How long a read waits for another build of the same account's row to
 *  finish before its last attempt to reuse a valid stored row. */
const BUILD_WAIT_MS = 12_000;

/**
 * One build of an account's stored row at a time. Two cold reads of one
 * account (two panels, two tabs, a read and the background lane) used to
 * build the same row side by side, each holding a pool client and the
 * database for seconds. `build` runs under a session advisory lock keyed
 * by `name` and the account; a second caller waits for it (at most
 * BUILD_WAIT_MS). Callers have already checked the row. A caller that
 * waited checks again under the lock before starting a replacement build.
 * One still waiting at the end throws `cache_build_busy`. Home's clan card
 * is the only caller, and its panel answers that as a panel that could not
 * be read (web-api routes/home.mjs `panel`), never as a failed request.
 */
export async function buildOnce(
  db,
  name,
  accountId,
  { build, reuse, waitMs = BUILD_WAIT_MS },
) {
  const key = [name, String(accountId)];
  const until = Date.now() + waitMs;
  let waited = false;
  for (let pause = 100; ; pause = Math.min(pause * 2, 800)) {
    const { rows } = await db.query(
      `select pg_try_advisory_lock(hashtext($1), hashtext($2)) as ok`,
      key,
    );
    if (rows[0].ok) {
      try {
        if (waited) {
          const kept = await reuse();
          if (kept != null) return kept;
        }
        return await build();
      } finally {
        await db.query(
          `select pg_advisory_unlock(hashtext($1), hashtext($2))`,
          key,
        );
      }
    }
    waited = true;
    const remaining = until - Date.now();
    if (remaining <= 0) {
      // The builder can commit its row before it releases the lock.
      const kept = await reuse();
      if (kept != null) return kept;
      throw Object.assign(new Error("Cache build is still running"), {
        code: "cache_build_busy",
      });
    }
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(pause, remaining)),
    );
  }
}

/** The account's time zone and seen marker, as the feed reads them. */
export async function homeAccount(db, accountId) {
  const { rows } = await db.query(
    `select console_timeline_seen_at, timezone from account
      where account_id = $1`,
    [accountId],
  );
  return {
    timezone: rows[0]?.timezone ?? "UTC",
    seenTo: rows[0]?.console_timeline_seen_at?.toISOString() ?? null,
  };
}

/** The builder's options for Home's week, one place for the read and its
 *  way back, so the two tell one week. */
const homeOptions = ({ fromMs, now, timezone, accountId, accounts, perf }) => ({
  fromMs,
  toMs: now,
  timezone,
  accountId,
  interactive: true,
  accountLines: false,
  // Items only (Home serves no entry), so no late count to read, as the
  // bell's week and cheers.
  lateCounts: false,
  // The account-level news of the accounts you follow and of the
  // players you follow: a verified player, a Stamp, a place (0277).
  people: { accounts, players: true },
  perf,
});

/** The instant an item last changed for a reader: the later of when it
 *  sorts (a sitting's last battle) and when Elixir learned it. A battle
 *  learned late sorts below the feed's top but is still news (Codex on
 *  #1038). */
export const changedAt = (it) =>
  Math.max(
    Date.parse(it.sort_at ?? it.at) || 0,
    Date.parse(it.observed_at ?? it.at) || 0,
  );

/** The app's New policy: a post counts once at creation; game stories
 * can become new when they grow or are learned later. Both the mark and
 * count use this instant, so an edit cannot advance past an unread post.
 */
export const feedNewsAt = (it) =>
  it.kind === "post" ? Date.parse(it.at) || 0 : changedAt(it);

/** Items read live over the week, never stored or counted. */
export const liveItem = (it) =>
  it.kind === "battle_highlight" || it.section === "attested";

/** The newest change among a week's stored items, as an ISO instant, or
 *  null: the mark the feed's first page hands the pill to count from. */
export function feedWatermark(items) {
  let best = 0;
  for (const it of items)
    if (!liveItem(it)) best = Math.max(best, feedNewsAt(it));
  return best > 0 ? new Date(best).toISOString() : null;
}

/**
 * Home's "N new" pill from the stored stories
 * (docs/notes/2026-11-28-timeline-story-readers.md), polled once a minute
 * by an open Home. Two steps, so a poll that finds nothing costs one
 * statement:
 *
 *  1. The probe: the followed players' and clans' write markers
 *     (timeline_story_subject) written after `sinceMs`, the first page's
 *     watermark. None moved: nothing stored can be newer than the page,
 *     and the count is 0.
 *  2. Only when some moved: those subjects alone, through Home's own build
 *     with both seams (homeOptions, rows served as written with no news
 *     probe), counting the items whose news instant (feedNewsAt) is after
 *     `sinceMs`, highlights and attested facts left out as before. A
 *     moved subject the rows cannot answer (`stale`, `open`, `span`) is
 *     built, as the feed would.
 *
 * What it can miss (an under-count), for how long:
 *  - news the record has and no write yet tells: until the subject's
 *    write, which the admission's wake makes within about two minutes and
 *    the five-minute sweep otherwise (the feed itself builds such a
 *    player, so a tap shows it);
 *  - a subject with no stored stories at all, and people items (a
 *    verified player, a Stamp, a place), which the stories never hold:
 *    until the next read of the feed.
 * What it can over-count: an item of a moved subject that the whole
 *  feed merges with an unmoved subject's copy under another id, or cuts
 *  at the feed's cap. Both are rare, and a tap shows the merged item.
 *
 * Logs one `feed_new_story_read` line (counts and ms). Never wakes a
 * write: the feed's read and the sweep do. The caller's way back, when
 * this read fails, is a count of 0 (routes/home.mjs): a poll never builds.
 */
export async function countHomeNew(
  db,
  accountId,
  sinceMs,
  {
    timezone = "UTC",
    now = Date.now(),
    storyNow = Date.now(),
    log = console.info,
  } = {},
) {
  const started = Date.now();
  const subjects = await subjectsFor(db, accountId);
  const { rows } = subjects.length
    ? await db.query(
        `select subject_kind, subject_tag, written_at
           from timeline_story_subject
          where (subject_kind = 'player' and subject_tag = any($1::text[])
                 or subject_kind = 'clan' and subject_tag = any($2::text[]))
            and written_at > $3`,
        [
          subjects.filter((s) => s.kind !== "clan").map((s) => s.tag),
          subjects.filter((s) => s.kind === "clan").map((s) => s.tag),
          new Date(sinceMs),
        ],
      )
    : { rows: [] };
  const keyOf = (kind, tag) => `${kind === "clan" ? "clan" : "player"}:${tag}`;
  const moved = new Set(rows.map((r) => keyOf(r.subject_kind, r.subject_tag)));
  const movedSubjects = subjects.filter((s) => moved.has(keyOf(s.kind, s.tag)));
  const newest = rows.reduce(
    (m, r) => Math.max(m, new Date(r.written_at).getTime()),
    0,
  );
  let fresh = 0;
  let counts = {};
  if (movedSubjects.length) {
    const fromMs = now - HOME_WEEK_MS;
    const built = await buildTimeline(db, movedSubjects, {
      ...homeOptions({
        fromMs,
        now,
        timezone,
        accountId,
        accounts: [],
        perf: null,
      }),
      people: null,
      // No news probe: a moved subject's rows are what it counts.
      ...storySeams({
        players: ["budget"],
        clans: ["budget"],
        probesMs: 0,
        now: storyNow,
      }),
    });
    fresh = new Set(
      (built.timeline ?? [])
        .filter((it) => !liveItem(it) && feedNewsAt(it) > sinceMs)
        .map((it) => it.id),
    ).size;
    counts = storyCounts(built);
  }
  logStoryLine(log, "feed_new_story_read", {
    door: "feed_new",
    subjects: subjects.length,
    moved: movedSubjects.length,
    ...counts,
    total_ms: Date.now() - started,
    fresh,
  });
  // `builtAt`: the newest write the count read, or null when none moved.
  return { fresh, builtAt: newest ? new Date(newest) : null };
}

/**
 * A week's items as Home serves them. Read live over the week's items, a
 * statement each: highlights, so a post, an edit or a removal shows at
 * once; attested facts, because who may see a clan or leaders' fact is
 * decided at the read (factItems), and a reader who left the clan or
 * lost the role must stop seeing it now, not at the next build (Codex on
 * #818). Then Clan's own telling over them (clanStoriesFor), newest
 * first. One function for the read and its way back.
 */
async function liveOver(db, week, subjects, { accountId, now, timezone }) {
  const live = { fromMs: week.fromMs, toMs: Math.max(now, week.toMs) };
  const highlights = await windowHighlights(db, subjects, {
    accountId,
    ...live,
    timezone,
  });
  const facts = await windowFacts(db, subjects, {
    accountId,
    ...live,
    timezone,
  });
  return (
    await clanStoriesFor(
      db,
      [...week.items.filter((it) => !liveItem(it)), ...highlights, ...facts],
      subjects,
      { accountId, ...live, timezone },
    )
  ).sort(feedOrder);
}

/**
 * Home's week read from `timeline_story` rows at request time: the week
 * ending `now`, by the builder with both seams and Home's own options
 * (homeOptions), then the live layer (liveOver).
 *
 * When a subject's rows cannot answer:
 *  - built: a player refused for any reason (`news` included: a friend's
 *    battle learned a minute ago is what Home is for, and a player's
 *    build is one batched prefetch), and a clan refused `unwritten`,
 *    `stale`, `span` or `open`;
 *  - served as written and woken: a clan with `news`, and any subject past
 *    the probes' budget (`budget`). Its rows are at most one write behind,
 *    and the wake rewrites them within about two minutes; a clan's build
 *    is most of a week's cost.
 *
 * Every statement runs under `statementMs`. Logs one `home_story_read`
 * line of counts and ms. Throws on any failure: the caller (readHomeFeed)
 * builds the week from the record then.
 */
export async function readHomeStories(
  db,
  accountId,
  {
    timezone,
    now = Date.now(),
    // (tag, now) => a player's stories wake (story-wake.mjs storyWake),
    // and a clan's (storyClanWake); undefined = the Lambda's
    // (setStoryWakes), null = none (the sweep finds them).
    wakeStory = undefined,
    wakeClan = undefined,
    door = "feed",
    log = console.info,
    // The wall clock the rows are judged against (tests pin it).
    storyNow = Date.now(),
    statementMs = STORY_READ_STATEMENT_MS,
    probesMs = STORY_READ_PROBES_MS,
    perf = null,
  },
) {
  const started = Date.now();
  const subjects = await subjectsFor(db, accountId);
  const accounts = await followedAccountIds(db, accountId);
  const fromMs = now - HOME_WEEK_MS;
  const buildStarted = Date.now();
  const built = await withStatementTimeout(db, statementMs, () =>
    buildTimeline(db, subjects, {
      ...homeOptions({ fromMs, now, timezone, accountId, accounts, perf }),
      ...storySeams({
        players: ["budget"],
        clans: ["budget", "news"],
        probesMs,
        now: storyNow,
      }),
    }),
  );
  const buildMs = Date.now() - buildStarted;
  const week = {
    fromMs,
    toMs: now,
    items: built.timeline ?? [],
    more: built.timeline_more ?? 0,
  };
  const items = await withStatementTimeout(db, statementMs, () =>
    liveOver(db, week, subjects, { accountId, now, timezone }),
  );
  const wakes = await wakeBehind(built, {
    now: storyNow,
    ...(wakeStory === undefined ? {} : { wakeStory }),
    ...(wakeClan === undefined ? {} : { wakeClan }),
  });
  logStoryLine(log, "home_story_read", {
    door,
    ...storyCounts(built),
    wakes,
    build_ms: buildMs,
    total_ms: Date.now() - started,
    items: items.length,
    more: week.more,
  });
  return { subjects, fromMs, toMs: now, items, more: week.more };
}

/**
 * Home's week for a read (the feed, More, evidence, the circle): the read
 * from the stored stories (readHomeStories). One that fails is logged
 * (`home_story_read_failed`, the error's class and the door) and the
 * request is served the same week built from the record with no seams,
 * the live layer over it. The week ends now whatever window a page names:
 * the caller pages it by its keyed place (feedAfter) or finds the item by
 * id.
 */
export async function readHomeFeed(
  db,
  accountId,
  {
    timezone,
    now = Date.now(),
    door = "feed",
    wakeStory = undefined,
    wakeClan = undefined,
    log = console.info,
    // The read's budgets (readHomeStories); tests lower them.
    statementMs = STORY_READ_STATEMENT_MS,
    probesMs = STORY_READ_PROBES_MS,
    storyNow = undefined,
    perf = null,
  },
) {
  try {
    return await readHomeStories(db, accountId, {
      timezone,
      now,
      perf,
      ...(storyNow === undefined ? {} : { storyNow }),
      wakeStory,
      wakeClan,
      door,
      log,
      statementMs,
      probesMs,
    });
  } catch (err) {
    logStoryLine(console.error, "home_story_read_failed", {
      door,
      error: err?.code ?? err?.name ?? "error",
    });
  }
  const subjects = await subjectsFor(db, accountId);
  const accounts = await followedAccountIds(db, accountId);
  const fromMs = now - HOME_WEEK_MS;
  const built = await buildTimeline(
    db,
    subjects,
    homeOptions({ fromMs, now, timezone, accountId, accounts, perf }),
  );
  const week = {
    fromMs,
    toMs: now,
    items: built.timeline ?? [],
    more: built.timeline_more ?? 0,
  };
  const items = await liveOver(db, week, subjects, {
    accountId,
    now,
    timezone,
  });
  return { subjects, fromMs, toMs: now, items, more: week.more, built: true };
}

/** How long a validator from the probe (feedProbeTag) may stand for what
 *  the write markers do not show: posts, highlights, attested facts, a
 *  subject with no stored stories, names. */
export const FEED_PROBE_BUCKET_MS = 3_600_000;

/**
 * The RSS feed's validator from the stored stories (2026-11-28),
 * one statement: a hash of the followed subjects (and their scopes and
 * nicknames), each one's write marker (timeline_story_subject), whether
 * posts are on, and the hour (FEED_PROBE_BUCKET_MS). The same value means
 * no followed subject's stories were written since, inside the same hour,
 * so a poll holding it is answered 304 with no read. Never the token, a
 * tag or an account in what is returned: a hash.
 */
export async function feedProbeTag(
  db,
  subjects,
  { now = Date.now(), posts = false } = {},
) {
  const players = subjects.filter((s) => s.kind !== "clan").map((s) => s.tag);
  const clans = subjects.filter((s) => s.kind === "clan").map((s) => s.tag);
  const { rows } = subjects.length
    ? await db.query(
        `select subject_kind, subject_tag, written_at
           from timeline_story_subject
          where subject_kind = 'player' and subject_tag = any($1::text[])
             or subject_kind = 'clan' and subject_tag = any($2::text[])
          order by subject_kind, subject_tag`,
        [players, clans],
      )
    : { rows: [] };
  const h = createHash("sha256");
  h.update(
    JSON.stringify({
      v: 1,
      subjects: subjects.map((s) => [
        s.kind,
        s.tag,
        s.scope ?? null,
        s.nickname ?? null,
      ]),
      written: rows.map((r) => [
        r.subject_kind,
        r.subject_tag,
        new Date(r.written_at).getTime(),
      ]),
      posts: Boolean(posts),
      hour: Math.floor(now / FEED_PROBE_BUCKET_MS),
    }),
  );
  return `"s1-${h.digest("base64url").slice(0, 27)}"`;
}

/**
 * The RSS feed's week from the stored stories at the poll (2026-11-28):
 * the feed's own build (no people line, no leaders-only fact, no
 * administration, no Clan telling: rssOptions) with both seams. Nobody waits on a poll, and a feed
 * reader polls on its own clock, so a player's or a clan's `budget` or
 * `news` is served as written and woken: the poll never builds a subject
 * because of news, and the feed is at most one write behind (about two
 * minutes after the wake). A subject the rows cannot answer otherwise
 * (`unwritten`, `stale`, `span`, `open`) is built. Logs one
 * `rss_story_read` line of counts and ms, never the token. Throws on any
 * failure: the caller builds rssOptions' week from the record then
 * (readFeedBuilt).
 */
export async function readFeedStories(
  db,
  accountId,
  {
    timezone,
    now = Date.now(),
    subjects = null,
    probesMs = STORY_READ_PROBES_MS,
    storyNow = Date.now(),
    wakeStory = undefined,
    wakeClan = undefined,
    log = console.info,
  },
) {
  const started = Date.now();
  const subjectList = subjects ?? (await subjectsFor(db, accountId));
  const fromMs = now - HOME_WEEK_MS;
  const built = await buildTimeline(db, subjectList, {
    ...rssOptions({ fromMs, now, timezone, accountId }),
    ...storySeams({
      players: ["budget", "news"],
      clans: ["budget", "news"],
      probesMs,
      now: storyNow,
    }),
  });
  const wakes = await wakeBehind(built, {
    now: storyNow,
    ...(wakeStory === undefined ? {} : { wakeStory }),
    ...(wakeClan === undefined ? {} : { wakeClan }),
  });
  const items = built.timeline ?? [];
  logStoryLine(log, "rss_story_read", {
    door: "rss",
    ...storyCounts(built),
    wakes,
    total_ms: Date.now() - started,
    items: items.length,
  });
  return {
    subjects: subjectList,
    fromMs,
    toMs: now,
    items,
    direct: true,
  };
}

/** The RSS feed's own build options: the reader's items, no account
 *  lines, no people line (no `people`), not interactive, so no
 *  leaders-only fact. One place for the read and its way back. */
const rssOptions = ({ fromMs, now, timezone, accountId }) => ({
  fromMs,
  toMs: now,
  timezone,
  accountId,
  accountLines: false,
  lateCounts: false,
});

/** The RSS feed's week built from the record with no seams: the way back
 *  when the read from the stories fails. */
export async function readFeedBuilt(
  db,
  accountId,
  { timezone, now = Date.now(), subjects = null },
) {
  const subjectList = subjects ?? (await subjectsFor(db, accountId));
  const fromMs = now - HOME_WEEK_MS;
  const built = await buildTimeline(
    db,
    subjectList,
    rssOptions({ fromMs, now, timezone, accountId }),
  );
  return {
    subjects: subjectList,
    fromMs,
    toMs: now,
    items: built.timeline ?? [],
    direct: false,
  };
}

/** Newest first by the instant shown, then by id: one total order, so a
 *  page's place can be the last item it served (feedAfter). */
export function feedOrder(a, b) {
  return (
    Date.parse(shownAt(b)) - Date.parse(shownAt(a)) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/** Whether `it` comes after the item a page ended on ({ at: ms, id }) in
 *  feedOrder. */
export const feedAfter = (it, last) => {
  const ms = Date.parse(shownAt(it));
  return ms < last.at || (ms === last.at && it.id > last.id);
};

/** Your own players that you verified: the only players the bell speaks
 *  of, primary first. */
export async function ownVerifiedPlayers(db, accountId) {
  const { rows } = await db.query(
    `select c.player_tag, p.name
       from claim c left join player p using (player_tag)
      where c.account_id = $1 and c.status = 'verified'
        and (c.is_primary or c.relationship in ('primary', 'alt'))
      order by c.is_primary desc, c.player_tag`,
    [accountId],
  );
  return rows.map((r) => ({ tag: r.player_tag, name: r.name ?? null }));
}

/** The subjects the bell's week is read for: each own player as your
 *  own, whatever Home calls an alt. */
const ownSubjects = (own) =>
  own.map((p) => ({
    kind: "player",
    tag: p.tag,
    relationship: "primary",
    nickname: null,
  }));

/** Items another person can cheer: an id, and never your account's own
 *  lines. */
export const cheerable = (it) =>
  Boolean(it?.id) && it.section !== "account" && it.section !== "people";

/** The bell's build options: your own players' seven days ending `now`,
 *  the items another person can cheer. One place for the read and its
 *  way back. */
const bellOptions = ({ fromMs, now, accountId }) => ({
  fromMs,
  toMs: now,
  accountId,
  interactive: true,
  // Your account's own lines take no cheers.
  accountLines: false,
  // Items only: no entry, so no late count to read.
  lateCounts: false,
});

/**
 * The bell's week for a read: from the own players' stored stories
 * (readBellStories), and on any failure one `bell_story_read_failed` line
 * and the same week built from the record with no seams. Highlights and
 * attested facts are read live over it, as Home reads them. Returns
 * cheerable items, newest first. `story` is readBellStories' options (the
 * door, what is served as written, the probes' time, the wakes).
 */
export async function readBellWeek(
  db,
  accountId,
  { own, now = Date.now(), story = null },
) {
  if (own.length === 0) return { items: [] };
  const { statementMs, ...how } = story ?? {};
  return readOrFallback({
    name: "bell",
    door: how.door ?? "bell",
    db,
    ...(statementMs === undefined ? {} : { statementMs }),
    read: () => readBellStories(db, accountId, { own, now, ...how }),
    fallback: () => builtBellWeek(db, accountId, { own, now }),
  });
}

/** The bell's week built from the record with no seams: the way back. */
async function builtBellWeek(db, accountId, { own, now }) {
  const subjects = ownSubjects(own);
  const fromMs = now - HOME_WEEK_MS;
  const built = await buildTimeline(
    db,
    subjects,
    bellOptions({ fromMs, now, accountId }),
  );
  const week = {
    fromMs,
    toMs: now,
    items: (built.timeline ?? []).filter(cheerable),
  };
  return { items: await bellOver(db, week, subjects, { accountId, now }) };
}

/** The bell's items as a read serves them: highlights and attested facts
 *  read live over the week's items, Clan's telling over them, the
 *  cheerable ones newest first. One function for the read and its way
 *  back. */
async function bellOver(db, week, subjects, { accountId, now }) {
  const live = { fromMs: week.fromMs, toMs: Math.max(now, week.toMs) };
  const highlights = await windowHighlights(db, subjects, {
    accountId,
    ...live,
  });
  const facts = await windowFacts(db, subjects, { accountId, ...live });
  return (
    await clanStoriesFor(
      db,
      [
        ...week.items.filter(
          (it) => it.kind !== "battle_highlight" && it.section !== "attested",
        ),
        ...highlights,
        ...facts,
      ],
      subjects,
      { accountId, ...live },
    )
  )
    .filter(cheerable)
    .sort(feedOrder);
}

/**
 * The bell's week from the own players' stored stories at the read
 * (2026-11-28): the bell's own build (bellOptions) with the players' seam,
 * so a player whose rows are proved current is not built, then the live
 * layer (bellOver). Nothing is stored. `asWritten` is the refusals served
 * as written and woken: the bell's own read, opened often and kept to
 * tens of ms, serves `budget` and `news` (a battle since the write shows
 * once its write lands, about two minutes after the wake) and never
 * builds a player for news; the activity mail and push (`[]`) build every
 * refused player, so an item made since is in them. Logs one
 * `bell_story_read` line of counts and ms.
 */
export async function readBellStories(
  db,
  accountId,
  {
    own,
    now = Date.now(),
    door = "bell",
    asWritten = ["budget", "news"],
    probesMs = STORY_READ_PROBES_MS,
    storyNow = Date.now(),
    // (tag, now) => the outbox wakes (story-wake.mjs); undefined = the
    // Lambda's (setStoryWakes), null = none.
    wakeStory = undefined,
    wakeClan = undefined,
    log = console.info,
  },
) {
  const started = Date.now();
  const subjects = ownSubjects(own);
  const fromMs = now - HOME_WEEK_MS;
  const built = await buildTimeline(db, subjects, {
    ...bellOptions({ fromMs, now, accountId }),
    storedPlayers: storySeams({
      players: asWritten,
      probesMs,
      now: storyNow,
    }).storedPlayers,
  });
  const week = {
    fromMs,
    toMs: now,
    items: (built.timeline ?? []).filter(cheerable),
  };
  const items = await bellOver(db, week, subjects, { accountId, now });
  const wakes = await wakeBehind(built, {
    now: storyNow,
    ...(wakeStory === undefined ? {} : { wakeStory }),
    ...(wakeClan === undefined ? {} : { wakeClan }),
  });
  const counts = storyCounts(built);
  logStoryLine(log, "bell_story_read", {
    door,
    ...counts,
    wakes,
    total_ms: Date.now() - started,
    items: items.length,
  });
  return { items, direct: true };
}
