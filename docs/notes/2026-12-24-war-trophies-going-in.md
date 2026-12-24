# A Colosseum week's war trophies are the figure going in

`war_history` served two Colosseum weeks 100 high (S137 and S138: 1,480 and
1,660 where the clan went in with 1,380 and 1,560). The note beside them says
the week's own change is not included, so the numbers broke their own note,
and the clan year recap adds the change again.

**Cause.** After a race closes, the API serves a stand-by race until the reset:
still the closed week, with `clanScore` already carrying the week's
`trophyChange` (`cr-agent-api-docs` clans.md, the rollover table). A poll in
those minutes overwrote the good figure. A regular week is safe, because the
next race opens under a new section at once.

**The log was blamed for it before.** Migration 0165 and the importer (Gym
\#224) took the race log's `clanScore` to be the figure after the race and
subtracted the change. It is the figure going in: in every entry of the live
log and of the captured fixture, `clanScore` + `trophyChange` is the next
entry's `clanScore`. So a week filled only from the log was one change off.

**Now.** The log's figure is stored as it is and wins for a closed week, and a
race poll never moves a week that has its `trophy_change`. The log holds ten
weeks and is read again whenever it changes, so S137 and S138 correct
themselves at the next close. Weeks older than the log that were only ever
filled from it are left as they are.
