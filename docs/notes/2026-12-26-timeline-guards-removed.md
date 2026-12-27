# 2026-12-26 — Timeline guards that could not fire are gone

Closes the last two parts of #1269. The first two (one probe per batch of
subjects, one week for the feed and the circle) shipped on 2026-12-12.

- **`feed_current` is removed.** It was `true` in every follow-up read
  since Home's stored week went (2026-11-28), so the app's short waits on
  `false` never ran. The field, the waits and their tests go together. An
  app still open from before this change only looked for `false`, so it
  reads a missing field as it read `true`. The follow-up read still wakes
  the stories of a player read since they were written (`wakeBehind`).
- **The handler's `cache_build_busy` 503 is removed.** Only Home's clan
  card builds through `buildOnce`, and its panel catches the error and
  answers `{ ok: false }`, so the handler never saw it. The lock itself
  stays: a cold card is several record reads, and two tabs would run them
  side by side.
- **RSS keeps the validator from the write markers.** The question was
  whether a hash of the rendered body would answer more polls with a 304.
  The access log has 225 full answers in a row to one feed reader,
  2026-11-27 to 2026-11-30. Of the 224 that follow another, 7 were the
  same size as the one before and 59 were within 5 bytes. Size only
  approximates sameness, but it says the feed had changed on most polls. A
  body hash would save about 5 KB on the few that had not, after the whole
  read, and would lose the 304 that needs no read. No feed has been polled
  since 2026-11-30.
