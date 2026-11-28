# 2026-11-28 — The stored Timeline, step 1 of the rest: Home read directly from stored stories

Stage 6 (`docs/notes/2026-11-27-timeline-story-home-clans.md`) let Home's
stored week (`home_feed`) take its followed players and clans from
`timeline_story` rows. A person was still served that stored week, up to
fifteen minutes old (and up to three hours when the lane falls behind).
This step serves Home's feed from the rows at request time: every read is
the week ending now. Jamie, 2026-11-28: "I think we are being overly
conservative. Can we accelerate this plan through completion today?" So it
ships `on` by default, and the switch is the way back.

## What changed

- **One read, the lane's own builder.** `readHomeStories` in
  `packages/tools/src/activity/home-feed.mjs` runs `buildTimeline` with
  both seams (`storedPlayers`, `storedClans`) and Home's options
  (`homeOptions`, now shared with `buildHomeWeek`), then the same live
  layer as the stored week (`liveOver`: highlights, attested facts and
  Clan's own telling, read live). So it tells what a `home_feed` row built
  at that instant would tell, and visibility is the builder's, unchanged.
  Nothing is written but the upkeep's `read_at`.
- **`readHomeFeed` chooses.** With the switch on it reads directly; else,
  or when the direct read throws, it is `readHomeWeek`, exactly as before.
  The web door's feed, More pages, evidence reads and the circle call it
  (`services/web-api/src/routes/home.mjs`, `circle.mjs`).
- **Rows served as written.** `readStories` takes `asWritten`: refusals
  whose rows are served anyway, the subject reported back as `behind`.
  `storedSubjectStories` counts them (`as_written`) and `buildTimeline`
  returns their tags (`stored_behind`, `stored_clans_behind`), which are
  never logged.
- **Wakes.** A subject served as written gets its write woken (the
  existing `storyWake` and `storyClanWake` outbox objects, one per tag per
  minute), at most five a read, so its rows are rewritten within the
  lane's next pass. A failed wake is a count, never the read's failure.
- **The stored week is still kept.** RSS, the bell, the New pill and
  own-refresh still read `home_feed`, so a direct read does that row's
  upkeep: `read_at` once an hour and a wake past FRESH (`homeUpkeep`, one
  select of the row's two instants). The lane builds the row as before.
- **Paging.** The first page, More and an evidence read each read the week
  ending now. More continues after its cursor's keyed item (`feedAfter`),
  so an item that arrives between pages is above the place and neither
  repeats nor skips one; its window moves with now. An evidence read finds
  its item by id and answers `evidence_changed` as before.
- **Bounded.** Every statement of the read runs under 2 s
  (`HOME_STORY_STATEMENT_MS`, `withStatementTimeout`); the stored reads keep
  their 500 ms statement budget; the news probes get 500 ms a kind
  (`HOME_STORY_PROBES_MS`, against the lane's 1.5 s), since a person is
  waiting.

## When a subject is built

| Kind | Refusal | At a direct read |
| --- | --- | --- |
| player | `unwritten`, `stale`, `span`, `open` | built, as the lane builds it |
| player | `news` | built: a friend's battle learned a minute ago is what Home is for, and players are one batched prefetch |
| player | `budget` | served as written, woken |
| clan | `unwritten`, `stale`, `span`, `open` | built |
| clan | `news` | served as written, woken |
| clan | `budget` | served as written, woken |
| clan | `member` | never: Home is not a member's own view |

A clan built at a read is most of the read's cost (the lane: 824 ms a
week with clans from rows against 1423 ms with clans built). In the lane's
last day `news` refused about a third of clan reads, because Home's build
runs in the same five-minute pass as the clan's rewrite. Served as
written, a clan refused `news` is one write behind: its rewrite is woken
at the read and lands within the lane's next pass (about two minutes; at
worst the five-minute sweep). So a request builds a clan only for `open`
(4 in 214 builds), `unwritten` or `stale`: expected about 2% of clan
reads, against about a third before.

## The switch

Stack parameter `TimelineStoryHome` (`on`, `off`; default `on`, classed
PRESERVED in `infra/scripts/parameters.mjs`) sets `TIMELINE_STORY_HOME` on
the web API only. `storyHomeOf` reads it; anything but `on` is `off`. It
takes effect only while `TimelineStoryBuild` and `TimelineStoryBuildClans`
are both `on`: switching either back puts Home on its stored week too.

```
AWS_PROFILE=cloud-engineer node infra/scripts/deploy.mjs --param=TimelineStoryHome=off
```

## The log line

One `home_story_read` line per direct read; a failed one logs
`home_story_read_failed` with the error's class and is served the stored
week. Made-up values:

```json
{"at":"home_story_read","door":"feed","players_stored":6,"players_as_written":{},"players_built":{"news":1},"clans_stored":1,"clans_as_written":{"news":1},"clans_built":{},"wakes":{"sent":1,"failed":0,"cut":0},"read_ms":96,"build_ms":310,"total_ms":402,"items":118,"more":0}
{"at":"home_story_read","door":"feed_more","players_stored":0,"players_as_written":{"budget":7},"players_built":{},"clans_stored":0,"clans_as_written":{"budget":2},"clans_built":{"open":1},"wakes":{"sent":5,"failed":0,"cut":4},"read_ms":540,"build_ms":1180,"total_ms":1290,"items":150,"more":12}
{"at":"home_story_read_failed","door":"circle","error":"57014"}
```

`door` is `feed`, `feed_more`, `evidence` or `circle`. No tag, account,
name or item content: counts and ms.

What a read costs, by door:

```
filter @message like /"home_story_read"/
| stats count(*) as reads, pct(total_ms, 50) as p50, pct(total_ms, 95) as p95,
        pct(read_ms, 95) as rows_p95
  by door
```

How often a clan is still built at a read, and why:

```
filter @message like /"home_story_read"/
| stats sum(clans_stored) as stored, sum(clans_as_written.news) as news_written,
        sum(clans_as_written.budget) as budget_written,
        sum(clans_built.open) as open, sum(clans_built.unwritten) as unwritten,
        sum(clans_built.stale) as stale, sum(clans_built.error) as errors
```

Failures, by class:

```
filter @message like /home_story_read_failed/
| stats count(*) by error, door
```

## What is not in this stage

`home_feed` is still built by the lane and read by RSS (`readFeedWeek`),
the bell (`readBellWeek`), the New pill (`countHomeNew`) and own-refresh's
`feed_current`; the New pill lights at the row's rebuild cadence. MCP
`elixir_timeline` stays on `buildTimeline`, a member's own view never
reads clan rows, and the digest, cheers and Discord webhooks are
unchanged. No migration, and no MCP or `/api/v1` contract change (the tool
fingerprint does not move). One new stack parameter and environment
variable; no new IAM (the web API already writes the timeline-sync
outbox).
