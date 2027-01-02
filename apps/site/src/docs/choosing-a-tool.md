---
slug: choosing-a-tool
title: "Choosing a tool"
description: "Which Elixir tool answers which question, four common sequences of calls, and the rules every tool shares."
section: connect
order: 4
navTitle: "Choosing a tool"
icon: compass
lede: "Find the question you're asking and the tool that answers it."
---

# Choosing a tool

Find the question, then call the tool. The [tool reference](/docs/tools) has every
argument.

## Question shape to tool

| The question sounds like | Call |
|---|---|
| How am I doing? Start here. | `players_summary` |
| Over a window, or since X compared with before | `battles_performance` (`from`/`to`, `before_after`, `group_by: "week"`; pass `mode`, or read the per-mode-group split, `modes`, it returns without one) |
| What decks do I play, and how do they do? | `battles_decks` (a page of decks, each one line of card names; `next_offset` for more), `battles_decks({ deck_hash })` for one deck's cards in full, `battles_query({ deck_hash })` for its battles |
| Show me the battles themselves; the workhorse | `battles_query` (filters, cursor, `verbosity: "compact"`) |
| A member link to one battle | the row's `url` from `battles_query`, [the battle's member page](/docs/battles#a-battles-page); `battles_query({ battle_id })` also takes the short id or the `url` |
| What day is it in the game? Season, war day, when it rolls | `game_clock` |
| My clan today: standings, who still has decks | `war_current` (`decks_today` can guide a nudge only while `race_finished_at` is null) |
| Every current member's W/L/D over a short window | `clans_standings({ days: 1, min_battles: 1 })`, or explicit `from`/`to`; each row carries the ladder `net_trophies` and the `current_streak` too, and one member's battle-by-battle detail is `battles_performance` |
| Which clanmates played this exact deck? | `battles_decks` for a `deck_hash`, then `battles_query({ deck_hash })` without `player_tag`, and compare the returned tags with `clans_roster` |
| Who has gone quiet? | `clans_roster`, reading `last_seen_in_game` beside `last_recorded_battle` |
| What is waiting for me in Clan, and how do I stand there? | `clans_my_view` (your own connection only: the policy summary, your own standing line and the Actions waiting for you, each with a link to decide it in Clan; never another member's line or a removal) |
| Who should be promoted, demoted or removed? | Elixir serves the facts and the clan decides: `clans_participation` (war decks, battles and donations per member per week), `clans_standings` (win rate and activity over a window, with who joined mid-window and whose battles were not recorded), and `clans_roster` (role, tenure, `last_seen_in_game`). A low count can mean missing battles. |
| What did every member do this week, and the weeks before? | `clans_participation` (battles, ranked battles and donations per member per week, and war decks used per race week, in one call) |
| How has the clan moved over the season: score, war trophies, members, the members' trophies? | `clans_series` (one point per game day, with the aggregates over the members' rows) |
| How has each member's trophies or rank moved day by day? | `clans_members_series` (every member's day series in one call; compact for first, last and delta) |
| Scout the bracket | `war_rivals`, then `war_current({ clan_tag, live: true })` or `clans_roster({ clan_tag, live: true })` for one rival |
| What does "LavaLoon" / "bridge spam" mean, or what is this deck called? | `cards_archetype` (`name`, or `cards`; nothing for the vocabulary) |
| A player's badges | `players_profile` |
| A name to a tag, or tags to names | `players_search`, `players_names` |
| What happened since I last looked? | `elixir_timeline` (items newest first and an entry per subject, then drill with the data tools) |
| How have I moved: trophies, rank, a lifetime counter, day by day? | `players_series` (one point per game day; `metrics` picks the series) |
| Which of my cards carry, which enemy cards beat me? | `battles_cards` (`perspective: "mine"` or `"opponent"`; `sort: "losses"` for the most battles lost first) |
| Who do I keep meeting, and how does it go? | `battles_opponents` (`sort: "losses"` for the opponents you lost to most first) |
| Two to four players side by side | `battles_compare` (`mode`, or read each player's per-mode-group split, `window.modes`) |
| Were my cards above or below my opponents' this window? | `players_summary` (`mean_level_gap` on each deck), `battles_decks`, `battles_cards` and `battles_opponents` rows (`mean_level_gap`); the record describes the gap and does not score it, see [Methodology](/docs/methodology#card-levels-described-not-adjusted-for) |
| How did this player play week by week? | `battles_performance` (`group_by: "week"`): `weekly[]` |
| Card facts and art | `cards_catalog` (`ids` or `query`; [Cards](/docs/cards)) |
| The profile, the collection, how complete the record is | `players_profile`, `players_collection`, `elixir_coverage` |
| Past war weeks: final ranks, boat fame, one member's points and decks | `war_history` (`seasons`, or `season_id` and `section_index` for one week's whole roster) |
| What was on in the game: events, challenges, side modes, by day | `game_events` |
| Follow someone, say who they are to you | `elixir_follow_player`, `elixir_follow_clan`, `elixir_my_players`, `elixir_nickname` |
| Who does this player follow, who follows them, and what have they posted about their battles? | `players_follows`, `players_highlights` |
| How did people react to my play and my posts? | `elixir_cheers` (counts by kind) |
| Which clans have saved their rules in Elixir? | `clans_directory` (the public part of each policy) |
| Something is missing or took too many calls | `elixir_send_feedback`; `elixir_my_feedback` says what happened to it |
| What the service holds and who fetches it | `elixir_collectors`; the service's own numbers are public at `/api/public/stats` and on the [Status and data](/data) page |
| How is this documented? | `elixir_docs`, `elixir_examples`, `elixir_updates` |

Read `comparable` before ranking: where a response carries it (`clans_standings`,
`battles_decks`), `false` means two rows were played in
different modes or against different level gaps, and the note names them.

Every recorded-data tool is unlimited within the daily call budget. The
tools that spend the live lane are `live_fetch` and the {{ tools.liveFlagCount }} with a `live`
flag; everything else reads the record.

## Four sequences

**How am I doing.** `players_summary`, then `battles_performance` for the window they
asked about, then `battles_decks` if it's about decks. Read `meta.freshness_seconds`
before you quote a number.

**Scout a bracket.** `game_clock` to see if it's a battle day, `war_current` for the
race, then `war_rivals` for each rival. For one rival, call
`war_current({ clan_tag, live: true })` or `clans_roster({ clan_tag, live: true })`.
If it isn't ready, `live_status.state` is `"pending"` and says when to call again. On
`not_recorded`, make the live call in the hint. On `live_pending`, wait
`retry_after_s` and repeat.

**Name to tag to drill.** `players_search({ query })` finds a name, and your nicknames
and clanmates come first. Then use any player tool with the tag. `players_names` turns
up to 100 tags into names. For a player Elixir has never seen, use
`players_profile({ live: true })`.

**How have I moved.** `players_series` for trophies, rank or a counter by day, then
`battles_performance({ group_by: "week" })` for the results behind it, and
`battles_decks` for `mean_level_gap`. Check `applied.window.crosses`: a new season
resets trophies, so don't compare across it.

## Conventions on one screen

- **Omit `player_tag`** to mean your main player. Omit `clan_tag` to mean that
  player's clan. If there isn't one on record, the call is refused and the hint says
  what to do.
- **Every read names a player or a clan.** No tool totals the whole record.
- **Windows are `from`/`to`**, as ISO instants or `YYYY-MM-DD` in the account's time
  zone. A date-only `to` covers the whole day. `days`, `weeks` and `season`
  (`current`, `previous`, `2026-08` or `135`) work too. `applied.window` says what was
  read, and `crosses` lists any season change inside it. See
  [Windows and timezones](/docs/clocks#windows-and-timezones) and
  [Seasons](/docs/clocks#seasons).
- **`verbosity: "compact"`** makes any answer smaller. `result_too_large` names the
  arguments that narrow it.
- **Repeat `notes[]`** with the numbers. `docs` names the page to read in
  `elixir_docs`.
- **`live: true`** asks for a fresh read on `players_profile`, `clans_roster`,
  `war_current` and `battles_query`. If it's queued, you get the recorded answer now.
  `live_fetch` is the last resort. It stores nothing and can't fetch a battle log.
- **`timezone`** sets the zone for one call.
- **Errors come with a `hint`** that names the next call. The codes are on the
  [Protocol reference](/docs/protocol#errors).
- **On `query_timeout`**, wait a few seconds or narrow `from`/`to`. A smaller `limit`
  doesn't help.

`clans_my_view` reads [your own view](/docs/clan-your-own-view#your-own-view) of your
clan, for a player you've verified. `clans_directory` reads the
[clan directory](/docs/clan-directory#agents).
