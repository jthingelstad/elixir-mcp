# 2026-12-06 — The year recap's record: a player's 2026, stored

The first slice of "Your 2026 in Elixir": the stored facts of a
player's year and a signed-in read of them. No page, mail or clan recap
yet; those read this row.

## What ships

- **Migration 0323**, expand only: `year_recap`, keyed
  (`subject_kind` 'player' or 'clan', `subject_tag`, `year`), with
  `facts` jsonb, `version`, `computed_at` and a nullable `frozen_at`.
  Retention keeps it for good (KEPT), since a recap is meant to outlive
  the year-trimmed facts it was made from (Jamie, 2026-12-06).
- **The compute**, `@elixir-mcp/record/year-recap`: a pure
  `playerRecapFacts` over the year's rows, and `storeYearRecaps`, which
  reads a batch of 20 players in nine statements (the battle scan on
  `battle_participant_player_time_cover`, the rest by primary key or the
  player's own index) and upserts. Unchanged facts are not rewritten, so
  `computed_at` says when the facts last changed. A frozen row is never
  read or written again.
- **The run**, `{year_recap: true}` on the jobs function, nightly at
  06:35Z (after the 05:30Z archetype stamp it reads labels from), over
  every claimed player, the week_form run's set. By hand,
  `{year_recap: {player_tag}}` computes one player now, followed or not.
- **The read**, `GET /api/player/year?tag=&year=`: signed in, one charge
  on the website's hourly bucket, 404 when there is no row (below the
  floor, or never computed) or the row's version is not this build's;
  200 with the facts and the unofficiality notice.
- **One session rule**: `SESSION_GAP_MS` and `startsSession` moved from
  the Timeline's entries to `@elixir-mcp/record/sessions`, which the
  Timeline and the recap both read.

## The facts

Facts only, each with the date the record holds it from (`since`):
battles, wins and three-crown wins (the profile's counters, first read to
last), days played, sessions, the biggest session, the busiest game week;
the modes played by the game's names (an event by its own title); Trophy
Road's trophies, best, 500 bands crossed and arenas reached; Clan Wars
battles, duels, Colosseum duels and war weeks (weekly totals only);
Path of Legends season results; 2v2 League, Merge Tactics and the
seasonal Trophy Road's best; the badge case, badges seen arrive, Mastery;
the most-played deck in the most-played mode by its stamped archetype
label, the most-played cards, cards levelled, unlocked and maxed,
Collection Level; cards donated. Never an opponent, a time of day, deck
switching, a rate or anything of the account's.

Duels follow "A duel counts as its rounds" the way the rest of Elixir
already reads it (`duelGamesSql` in contracts): a count of battles takes
a duel once, as `battles_performance`, the daily rollup and Stats do, so
the recap's battle counts match what a player sees elsewhere; a count of
cards takes games, as `battles_cards` does, so each round's deck of a
duel counts toward the most-played cards (`games`). `duels` and
`colosseum_duels` count duels.

## Floors

No recap below 50 battles or 30 recorded days in the year. A fact below
its own floor is left out (`FLOORS` in the module; DECISIONS).
