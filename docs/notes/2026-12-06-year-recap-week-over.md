# The year recap counts a war week only once it is over

2026-12-06. Codex on #1303: dating a week by
`coalesce(closed_at, finished_observed_at, started_observed_at)` let the
week being raced now into a clan's and a player's year through its start
alone. It has a live `clan_score`, so it counted as a raced week, and the
January 1 freeze could keep a week that ends in January.

A week now counts when it closed, was seen finished, or (the weeks older
than migration 0105, which have neither stamp) a later week of the clan's
exists. The current week has none of the three. One predicate,
`WEEK_OVER_SQL` in `packages/record/src/clan-year-recap.mjs`, on the
clan's weeks, the members' participation and a member's part; the
player's `WAR_SQL` carries the same condition.
