# 2026-11-29: net_trophies counts only real trophy standings

Settles #1242, which the change for feedback #391 left open
(`docs/notes/2026-11-25-net-trophies-unrated-ranked.md`).

`net_trophies` on `battles_performance` and `battles_compare` summed
every `trophy_change` a window's battles reported. That took in Ranked's
+30 a win below Ultimate Champion, where a loss reports nothing, and a
challenge's win counter (+1 a win): numbers that only go up, beside
Trophy Road's real changes. A Timeline sitting has left both out of its
nets since 2026-11-16, so one Ranked sitting read net 0 there and
`net_trophies: 390` from the tool.

Jamie, 2026-11-29: "Approved: change net_trophies on elixir-mcp
battles_performance and battles_compare to count only real trophy
standings (#1242)".

## What changed

This changes what an existing number means. A caller that read 390 for
that sitting now reads 0, with `unrated_ranked_trophies: 390` beside it.

- `net_trophies` sums only the changes to a real standing: Trophy Road,
  the seasonal Trophy Road past 14,000 (event content under the Ladder
  ruleset) and Ultimate Champion's rating. It does so on a window
  (`window`, `compare_window`, `before`, `after`), on each weekly row
  and on each `battles_compare` player.
- One SQL seam, `trophyStandingSql` in `packages/tools/src/controls.mjs`:
  `trophiesAreStanding`, less Ranked below Ultimate Champion
  (`unratedRankedSql`). A test pins it to the JS rule a sitting uses for
  every type, tag, game mode and league. A Ranked row with no league is
  read as rated, as before.
- `unrated_ranked_trophies` is unchanged and is now the only place the
  +30s are told. Its note says `net_trophies` leaves them out.
- A challenge's win counter and another event's number are in neither
  field. `mode: "challenge"` answers `net_trophies: 0`.
- A weekly row's `trophy_battles` is unchanged: it still counts every
  battle that reported a number, so it can be higher than the battles
  `net_trophies` sums. The weekly note says so.

`players_summary` and `clans_standings` already summed Trophy Road
alone and did not move.

## The app

Stats and the Timeline's week card read this number in Ranked. With the
tool's 0 they would have said "Net trophies 0" for a player who won
thirteen Ranked battles below Ultimate Champion. `standingNet` in
`packages/record/src/form.mjs` answers null for a window (or weekly row)
whose net is 0 and whose `unrated_ranked_trophies` is above 0, and every
surface reads the net through it: Stats' fourth tile falls back to
crowns, the week rows and the readings drop the net, and the week card
shows no Trophies tile. [engineering] A window that also holds rated
battles shows their net as before.

Nothing is stored: the week reading the Timeline posts (`week_form`)
carries no net.
