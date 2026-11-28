# 2026-11-28 — The stored Timeline, step 2 of the rest: every product reader off the stored weeks

Step 1 (`docs/notes/2026-11-28-timeline-story-home-read.md`) served Home's
feed from `timeline_story` rows at request time. The bell, the New pill,
own-refresh, RSS, the clan feed and cheers still read `home_feed` or
`bell_week`, or built from the record alone. This step moves each of them
behind the same switch, so with `TimelineStoryHome` on (and both stored
builds on) no product reader reads `home_feed` or `bell_week`. Both are
still written; step 3 deletes the writers and the tables.

## The switch and the seams

`packages/tools/src/activity/story-reads.mjs` holds what every moved reader
shares:

- **One switch, no new parameter.** `homeReadsDirect({storyHome,
  storyBuild, storyClans})`: on only when all three say `on`. The web door
  passes it explicitly to the bell, RSS and refresh routes; readers with no
  route options (clan feed, cheers) and the jobs Lambda use
  `setStoryReads`, set once at each Lambda's edge from its environment
  (`storyReadsOfEnv`). The jobs function now gets the three env vars from
  the existing parameters (`infra/template.yaml`).
- **`storySeams`** gives `buildTimeline` its two seams with what each
  reader serves as written (`asWritten`). A reader a person waits on serves
  `budget` (and a clan's `news`) as written and wakes the write (at most
  five a read); a reader nobody waits on builds every refused subject.
- **`readOrFallback`** runs the read with every statement under 2 s. On any
  failure it logs one `<name>_story_read_failed` line (door and the error's
  class) and serves the reader's old path. Off, it is the old path alone.
- **`buildFromStories`** is the same for a plain `buildTimeline` caller:
  its own options, unchanged, plus the seams. It logs one
  `<name>_story_read` line of counts and ms.

No line carries a tag, a name, an account, a token or item content.
Visibility stays the builder's own: these only choose where a subject's
stories come from.

## Per reader

| Reader | On | Off |
| --- | --- | --- |
| Bell (`readBellWeek`, `/api/me/bell`) | `readBellStories`: buildBellWeek's options with the players seam (`budget` and `news` as written, woken, so an open never builds a player: the stage 7 yardstick is tens of ms, the stored read's 49 ms), then the same live layer (`bellOver`); no `bell_week` row is read or written; `bell_story_read` | the stored week, as before |
| Activity mail and push (`readAwayActivity`) | the same read with `asWritten: []` and the store's own budget: every refused player is built, so the mail is the build's; pinned equal on and off | as before |
| New pill (`/api/me/home/feed/new`) | `countHomeStoriesNew`: one marker statement; a count through Home's build only for subjects that moved; `feed_new_story_read`; never wakes | `countHomeNew` |
| Own refresh (`feed_current`) | always current (the feed is read at request time); wakes own players whose marker is older than the refresh's read; `own_refresh_story_read` | `weekCurrent` against `home_feed` |
| RSS (`/api/rss/<token>.xml`) | a marker probe validator, a 304 with no read, else `readFeedStories` (`budget` and `news` as written, woken); `rss_story_read` | `readFeedWeek` and the body ETag |
| Clan feed | `buildFromStories`, clans `budget` and `news` as written; a member's own view (`memberTag`) always builds its clan | the build from the record |
| Cheers (a cheer's check, cheers received) | `buildFromStories`, players `budget` as written (clans `budget` and `news` for the check) | as before |
| Discord (Clan Activity, leader Actions, Timeline cross-post) and the digest mail | unchanged: build from the record | the same |

**Discord and the digest stay on builds.** Their windows start at a
pointer (a cursor or a last-sent time) or end in the past, and the stored
mix differs from a build near `from` (stage 4's `window`, `said_gate`,
`observed_basis` and `cap_edge`). Moving them would change what is posted
or mailed; the brief says it must not. The digest also reads player
entries, which stored players do not carry. A source test pins that
`syndication` sync, clan-sync and story-facts and the jobs digest name no
seam. No `buildTimeline` caller was found for leader Actions; they are
inferred to build no timeline items.

## The New pill's honesty

It counts only what the feed will show on a tap, by the feed's own builder
and news instant (`feedNewsAt`, live items left out). It can under-count:

- news the record holds that no write tells yet, until the write: about
  two minutes after the admission's wake, the five-minute sweep otherwise,
  plus the minute between polls;
- a subject with no stored stories, and people items (a verified player, a
  Stamp, a place), until the next read of the feed.

It can over-count an item that the whole feed merges with an unmoved
subject's copy, or cuts at the feed's cap. Both are rare, and a tap shows
the feed as it is. `built_at` is the newest moved marker, or null.

## RSS's bound

A poll costs one marker statement. Its validator, `"s1-<hash>"`, hashes
the subjects (with scope and nickname), their write markers, whether posts
are on and the hour. Nothing moved: 304, no read. Cache-Control is
`public, max-age=300, s-maxage=300` (was an hour at the edge), so a new
write reaches a reader within about five minutes; posts, edits, removals
and hidden posts move the validator at the hour, as before. The token is
never logged or echoed; the 60-an-hour limit is unchanged.

## `home_feed` and `bell_week` references

- `packages/tools/src/activity/home-feed.mjs`: the stored readers, writers
  and upkeep, now each a fallback or a writer only.
- `services/web-api/src/own-refresh.mjs` `weekCurrent`: fallback.
- `packages/auth/src/account-remove.mjs`, `packages/record/src/retention.mjs`:
  deletion and retention, kept while the tables exist.
- `services/jobs/src/index.mjs` and `db.mjs` (`home_feeds`),
  `infra/template.yaml` (its schedule), `services/timeline-sync/src/handler.mjs`
  (`home_feed` messages): writers, kept.
- Comments only: `entries.mjs`, `story-store.mjs`, web-api `bell.mjs`,
  `circle.mjs`, `handler.mjs`, `product-updates.mjs`, `routes/home.mjs`.
- `.claude/skills/ops/ops.md`, `docs/DECISIONS.md`, `db/migrations.sha256`:
  text and hashes.

## What step 3 removes

Writers of `home_feed` and `bell_week`: `buildHomeWeek`, `refreshHomeWeek`,
`buildBellWeek` and `storedBellWeek`'s write, `homeUpkeep`, the jobs
`home_feeds` run and its schedule (keep its `storiesToWake` sweep), the
timeline-sync `homeFeed` message handler and the handler's `homeWake`,
`homeWeeksToWake`, `homeWeekWake`, `buildOnce`'s users.

Readers that become dead: `readHomeWeek`, `storedWeek`, `countHomeNew`,
`readFeedWeek`, `storedBellRead`, `weekCurrent`, the RSS `storedHeaders`
and body `feedEtag` path, and each `readOrFallback` fallback that names
them.

The shadow and compare modes: `compareWeeks`, `compareClanWeeks`,
`logStoryBuild`, `logStoryClans`, `storyBuildOf`, `storyClansBuildOf`,
`storyClansOf`, and their log lines. Parameters `TimelineStoryShadow`,
`TimelineStoryClans`, `TimelineStoryRead`, `TimelineStoryBuild`,
`TimelineStoryBuildClans`, `TimelineStoryHome` with their env vars on
web-api, timeline-sync and jobs, their `parameters.mjs` classes, and the
switch in `story-reads.mjs` once there is one path.

Then the tables (a new migration dropping `home_feed` and `bell_week`,
0245 and 0247), their account-remove and retention entries, the ops skill
mention and the DECISIONS lines that name them.

## Not done

- **Circle reusing the feed's read.** Home asks for the feed and the
  circle as two parallel requests (`/api/me/home/feed`,
  `/api/me/home/circle`), which can land on different Lambda instances,
  so sharing one read needs a shared cache or one combined request. Not
  simple; left as it is (stage 7 live: 443 ms beside the feed's 416 ms).

## Product questions (not decided)

- Should the New pill count a new verified player or Stamp (people items)?
  It does not, on or off.
- RSS now refreshes at the edge every five minutes rather than every hour.
  Is that the promise we want for a feed link?
