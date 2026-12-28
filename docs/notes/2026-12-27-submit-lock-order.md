# 2026-12-27 — The other shared rows a submit writes, in one order

The `badge_art` deadlock of the same day (see the badge art note) had four
siblings, found by reading every multi-row upsert a submit makes. None was
seen to fail. All now write in key order and leave alone a row they would not
change:

- the players a battle log names, and the arena names, were written in the
  payload's order;
- a race log wrote its rivals' badges once per week, so one submit took locks
  in several rounds. It is one call now, after the weeks, and a rival met
  twice keeps the badge of the newest week (the oldest won before);
- every profile rewrote its clan's row, so clanmates' submits queued on it.
  That statement also sat in a `try` that swallowed its error, which hid a
  deadlock from the door's retry.

Also: the daily cap on client registrations counts the clients it makes. It
counted refused requests too, so refusals used up everyone's day.
