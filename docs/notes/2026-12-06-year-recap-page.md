# 2026-12-06 — The year recap's page, its shared link and two fixes to its record

The second slice of "Your 2026 in Elixir": the player's year as a page,
and a link to share it. It reads the row slice 1a stores
(`2026-12-06-year-recap-record.md`). No mail and no clan recap yet.

## What ships

- **The page**, `/home/player/<tag>/2026` (`apps/web/src/home/YearRecap.jsx`),
  and a **2026** tab on the player page, drawn only when the player page's
  read says the year has a recap (`year_recap`, one statement by key).
  Cards, each only when its fact is present: the opener, activity, the
  modes (an overview, then Trophy Road, Clan Wars, Path of Legends and
  each side mode), badges (the mirror's art, unaltered), cards (the deck
  by its archetype label with its art, the most-played cards when there is
  no deck, cards levelled, unlocked and maxed, Collection Level), giving,
  and a summary with Share. Under 720px one card at a time: swipe, Next and
  Back, the arrow keys, a progress strip; the slide-in only with motion
  allowed. Wider, the same cards in the same order as one long page. Dates
  through `useClock().whenDay`. Styles: `packages/design/src/components/year-recap.css`.
- **What the page reads.** `GET /api/player/year` adds the player's game
  name, the catalog's names for the cards the facts name, each badge's
  mirrored art path and each top Mastery badge's card
  (`services/web-api/src/year-recap-view.mjs`, four statements by key at
  most). The page, the shared link and the picture read through it.
- **The recap share kind.** Migration 0325 widens `timeline_share`: a
  source `'recap'`, which names its subject like a game share, and an item
  id `yr_<kind>_<tag>_<year>` (`@elixir-mcp/sharing/paths`
  `recapItemId`). `POST /api/me/item-shares` takes
  `{source: "recap", subject: {kind: "player", tag}, year}` from any signed-in
  person, the same audience as the page; it mints the link only when a
  recap of a served version exists. One recap is one link, whoever shares it.
- **The public projection**, `publicRecap`: the recap's facts, the
  player's game name, and the names and art paths of the cards and badges
  they draw. Nothing of any account. A test walks a full year's fact keys
  against the projection's private-key filter, so a fact named like
  `hold` or `note` cannot vanish from links without a failing test.
- **The signed-out page** draws the same cards with no links into the app;
  the sign-in, join and Follow offers are unchanged. Link preview: "<name>'s
  2026 in Elixir" and a line of the headline counts.
- **The picture**, 1200 by 630 (`drawRecap` in `share-image.mjs`): the
  name, "2026 in Elixir", up to four headline counts (battles, game modes,
  best trophies, cards donated: `@elixir-mcp/ui/year-recap`, which the
  summary card and the preview line share), the deck's unaltered art, the
  mark, "Since <date> · elixir.poapkings.com" and the notice.

Jamie, 2026-12-06: "we're fine sharing all this... It's the intention."
So there is no consent gate on a recap's link.

The page shows no ranking badge (LadderTop1000 and its tournament twin,
`UNTOLD_BADGES`) and no Path of Legends rank: Elixir rates no player. The
stored facts keep the rank, so the shared JSON carries it; nothing draws it.

## Two fixes to the record

- **A reading counts by when it was observed.** A `player_snapshot_daily`
  row is keyed by its game day (10:00Z to 10:00Z), so 2026-12-31's row can
  hold a read of 2027-01-01 06:00Z. The compute now places each row by its
  own stamps (the least and greatest of `profile_observed_at`,
  `roster_observed_at` and `observed_at`), counts it only when all of it was
  observed in the year, and dates "since" by the observation's UTC day.
- **The nightly run keeps its place.** Migration 0324 adds
  `year_recap_attempt`, one row per subject and year stamped each time the
  run computes it, above the floor or not (`computed_at` moves only when
  facts change, and a player below the floor has no row). The run takes
  never-computed players first, then the oldest attempt; running out of
  time is a normal partial result, logged as `year_recap_incomplete` with
  how many remain, and the next night carries on. The by-hand `after`
  option is gone. Trimmed a year after the last attempt.
