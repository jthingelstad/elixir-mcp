# 2026-11-30 — the database goes back to db.t4g.micro

Jamie, 2026-11-30, answering the Monday cost review:

> Approved: move elixir-mcp-enc back to db.t4g.micro through the
> elixir-mcp stack deploy

The small was to stay "a few days while we settle the pivot" from the
evening of 2026-11-13. It stayed 17. The reserved instance (All Upfront,
db.t4g.micro, to 2027-09-07) covers a micro in full and half of a small,
so the small cost $0.38 a day over it, $11.52 in a 30-day month.

## What the small was doing

CloudWatch, hourly, the 14 days to 2026-11-30:

- CPU 5.1% on average, 10.6% in the busiest hour.
- EBS byte balance and EBS IO balance 99% throughout.
- CPU credit balance full, 576.
- 12 connections at most; swap 16 MB at most.
- Freeable memory 575 to 660 MB of 2 GB.

The micro has 1 GB, so the memory reading does not carry over: the micro
ran with about 180 MB of shared buffers before, and the database is the
0.8 GB the 2026-11-13 refactor left, not the 2.4 GB it was.

## What to watch

The micro's limit is `EBSByteBalance%`. Seven deploy gates in a day drew
it to 42% on 2026-11-13, under the whole suite's 50% floor, which is why
the small came back that evening. The gate has not run the Gym's
regression pass since that day, and its own cost on the micro is still
unmeasured: each acceptance run prints an `acceptance cost:` line and
the deploy record keeps it, so the first gates on the micro are the
measurement. Space heavy batches and full gates as before
(`docs/OPERATIONS.md`, "The database").

The resize restarts the instance: a few minutes with the doors
answering 503 and recording paused, and CPU credits start again at 0
(T4g unlimited, so that is a line on the bill, never a refusal).
