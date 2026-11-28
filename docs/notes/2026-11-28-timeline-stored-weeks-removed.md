# 2026-11-28 — The stored Timeline, step 9: Home's and the bell's stored weeks removed

Stages 1 to 8 moved every Timeline reader onto the stored stories
(`timeline_story`, `timeline_story_subject`) with a switch each, a shadow
build compared beside it, and the old stored weeks (`home_feed`, 0245;
`bell_week`, 0247) kept as the way back. Jamie, 2026-11-28: "Approved:
drop the home_feed and bell_week tables once nothing reads or writes
them". This change is the expand half's end: nothing reads or writes
either table any more, and every switch and comparison is gone. The
tables themselves drop in a second change, migration 0322, once this one
is live.

## What was removed

- **The stored weeks' writers and readers.** `buildHomeWeek`,
  `readHomeWeek`, `buildBellWeek` and their upkeep (`homeUpkeep`, the
  fifteen-minute FRESH test, the hourly `read_at`), the timeline-sync
  `{ v: 1, home_feed }` build, and the jobs sweep's Home half (the
  accounts that read Home in the last three days).
- **The six stack parameters and their variables:** `TimelineStoryShadow`,
  `TimelineStoryRead`, `TimelineStoryBuild`, `TimelineStoryBuildClans`,
  `TimelineStoryHome`, `TimelineStoryClans`, with
  `TIMELINE_STORY_SHADOW`, `_READ`, `_BUILD`, `_BUILD_CLANS`, `_HOME` and
  `_CLANS` on web-api, timeline-sync and jobs. The stored stories are
  always built, for players and clans, and always read.
- **The shadows and their comparison:** the player page's and the clan
  feed's shadow builds and `compareStories` beside them. The tests keep
  their own yardstick (`packages/tools/test/story-compare.mjs`) where a
  test still compares a subject's rows with a computed timeline.

## What a read does now

- **Each reader reads the stored stories,** as stages 6 to 8 left them on:
  Home's feed, More and evidence reads, the circle, the bell, the New
  pill, own-refresh, RSS, the clan feed, the player page, cheers.
- **A failed stored read falls back to a build from the record with no
  seams** (`readOrFallback`), logging one `<name>_story_read_failed` line
  (`home`, `bell`, `feed_new`, `own_refresh`, `rss`, `clan_feed`,
  `cheer`, `cheers_received`); the player page logs `timeline_story_read`
  with `source: "computed"` and its reason. The New count falls back to 0
  with `built_at` null. No reader that fell back before returns a 500
  now.
- **Own-refresh** wakes the player's own write (`story_player` with
  `since`) and answers `feed_current: true`: Home reads the stories at
  request time, so there is no stored week to wait for. The app's wait
  on `feed_current: false` stays as a guard for a reply that never comes.
- **A cold Home with a busy clan builder** is the clan panel's failure
  (`clan: { ok: false }`, logged `home_panel_failed` with its code) in a
  200, as every other panel; the door's 503 with Retry-After for
  `cache_build_busy` is no longer reached by Home.
- **RSS** has one set of headers, the stories' (`max-age=300,
  s-maxage=300`, revalidated at the edge with the probe's validator). A
  fallback build is served under them too, where the stored week's copy
  was kept at the edge an hour (`s-maxage=3600`).

## The sweep's rename

The jobs function's five-minute input is `{ "story_sweep": true }`
(`StorySweepRule`, `elixir-mcp-story-sweep`), replacing `HomeFeedsRule`
and its `{ "home_feeds": true }`. The jobs function still accepts
`home_feeds` as an alias, so the old rule's last firings during the
stack update run the sweep; the alias goes with migration 0322's change.
timeline-sync still accepts a `{ v: 1, home_feed }` object already in
flight: one `home_feed_retired` line, its object deleted, nothing built.

## What a deploy does with the removed parameters

The template changed, so the deploy takes the platform lane (migrations,
then the stack). `buildParameters` sends only REQUIRED, PRESERVED and
SECRET keys; the six are in neither the template nor PRESERVED, so the
update carries none of them and CloudFormation removes them from the
stack with their live values. Nothing reads them after the flip. The new
rule and permission are created before the old ones are deleted (new
logical ids).

## The statement budgets

`services/web-api/test/signed-in-budget.test.mjs` and
`clan-landing-budget.test.mjs` re-measured each read with no stored week:

| Read | Before | Now |
| --- | --- | --- |
| `/api/player` | 43 | 46 (the stories probe under its timeout) |
| The bell, built | 40 | 46 |
| The bell, stored | 14 statements, 400 buffers | 29, 500 |
| RSS, stored poll | 11 over `home_feed`'s row | 21 plus one news probe a followed subject |
| Home's feed, built | timeline + 9 | timeline + 20 |
| The New count, nothing moved | (over `home_feed`) | 10 statements, 80 buffers |
| The clan feed | 31 | 42 |

The stored reads probe news once a followed subject, inside
`STORY_PROBES_MS` (1.5 s); a read over many follows costs more statements
than one row of a stored week did, and is bounded in time, not count.

## Ships with

No migration in this change; no MCP fingerprint change
(`tools.df90252054f2` before and after); no What's new entry (nothing a
player sees changes); `apps/site/src/docs/timeline.md` already describes
the stories and the five-minute edge. The contract half is migration
0322: `drop table if exists home_feed; drop table if exists bell_week;`,
with the retention and account-removal entries, the `home_feeds` alias
and the `home_feed_retired` clause removed beside it.
