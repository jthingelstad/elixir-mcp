# 2026-12-06 — The year recap's fifth slice: the invite, a leader shares, the freeze

The invite loop on a shared clan year, a Leader's chat line and Discord
post, the year's freeze, and the What's new entry for Every email (#1302).
With it, two fixes to the clan's year. Migration 0328.

## What ships

- **Which one is you?** On a shared clan year a signed-out reader sees it
  under the member lines; each line links to
  `/signin?signup&return_to=/clan/<tag>/<year>?me=<player>`. No referral id
  or invite code. Back on the clan's year signed in, `JoinOffer` offers that
  player through the ordinary claim (`claimAction`, unchanged rules; primary
  only when the account has none), then `YourYearLine` says what is true:
  a link when the recap row exists; else "ready by tomorrow if Elixir
  already holds 50 of your battles over 30 days this year", else recording
  starts today; "final" after the freeze. The brief's "Elixir has your
  trophies, donations and war weeks" is not what the code does: the
  player's recap needs RECAP_MIN_BATTLES and RECAP_MIN_DAYS, and the
  nightly run takes never-computed followed players first, so a member
  above the floor has one by the next morning and a late joiner below it
  may never get one before the freeze.
- **Copy for clan chat** (Leader, Co-Leader): `clanYearChatLine`
  (`packages/syndication/src/clan-year-post.mjs`), at most 200
  characters through clan-engine's `chatSafe`; facts give way first, then
  the name is clipped, the close stays. No link: the game's chat rules
  forbid them (the brief asked for one).
- **Post to the clan's Discord**: `POST /api/clan/clans/<tag>/year/discord`,
  leaders only, after a confirm in the page. Only while the clan's
  activity channel is connected and on; its categories do not gate a
  leader's own act. One statement claims the post in `year_recap_discord`
  (0328), so two at once post once and a repeat within an hour is a 429
  `too_soon` with `again_at`; after the hour another post is allowed
  (the year moves nightly, then "Final"). The message is the public
  projection's headline facts and one masked link to the clan's shared
  year, as a `clan_activity` outbox object, embeds suppressed. **No
  picture**: the relay posts JSON, and a file would need the outbox
  object, `validateTimelineDiscordMessage`, the relay and the webhook
  client to take multipart. The ready mail's leader box names the chat
  line and the Discord button, with no Discord link.
- **The freeze**: `{year_recap_freeze: {year: 2026, dry_run}}` on the jobs
  function and `YearRecapFreezeRule`, `cron(0 10-15 1 1 ? 2027)`.
  `freezeYearRecaps` (`packages/record/src/year-recap-freeze.mjs`) waits
  for 10:00Z January 1 (game day December 31 closed), recomputes every
  followed subject not computed since then, then any unfrozen row nobody
  follows, then sets `frozen_at` 500 rows a statement, only on rows
  recomputed since the freeze time. Each step resumes; `incomplete` throws
  so the retry and the next hourly firing carry on; a rerun finds nothing.
  The nightly run skips the year from the freeze time (`year_over`).
  `docs/OPERATIONS.md`, "Year recap freeze".
- **Final**: the public projections carry `final: true` once `frozen_at`
  is set; the opener says **Final**, else **Updates nightly until
  January 1**.

## Fixes to the clan's year

- War weeks count by `coalesce(closed_at, finished_observed_at,
  started_observed_at)`, as the player's recap dates them; weeks older
  than `closed_at` (0105) were dropped.
- `full_from` is the first day of a seven-day run of daily readings at 50,
  never one stray reading.
- No version bump: the nightly upsert rewrites an unfrozen row whose facts
  differ, stalest first, so the fix reaches every clan within the run's
  rotation.

## Product questions

- The Discord post's repeat window is an hour ([engineering]); a once-a-year
  rule would block a post after "Final".
