# 2026-12-27 — Badge art no longer deadlocks submits

At 5:13pm Central two profile submits got a 500 from the collector door. Both
were Postgres deadlocks on `badge_art`, and the door's one retry met a second
one (the Postgres log names the statement on both sides).

Every profile names many of the same badges, each in its own order. The
upsert's `on conflict do update` locks a row even when its `where` changes
nothing, and holds it to commit, so two submits could each hold a row the
other wanted. `recordBadgeArt` now leaves out the rows it would not change, as
the arena and player upserts have since 2026-10-21, and writes the rest in key
order. What is written is what was written before.
