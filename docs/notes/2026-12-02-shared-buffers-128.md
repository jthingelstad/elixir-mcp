# 2026-12-02 — shared_buffers is pinned at 128 MB on the micro

Jamie, 2026-12-02, answering the evening assessment (#1285):

> Approved: pin shared_buffers to 128 MB on elixir-mcp-enc through the
> elixir-mcp stack deploy, with its restart

## What was wrong

On 2026-12-02, the second full day back on db.t4g.micro, 19 requests
failed to reach the database: 16 of the web door's 649 (13
`db_connect_failed` 503s and 3 504s at 18.5 s) and 3 of the collector's
lease calls. They came in four bursts of a minute or two, at 6:06am,
7:10am, 7:21am and 9:20am Central, each as a device opened the app
after a quiet stretch. 2026-12-01 had 1. The five days read on the
small, 2026-11-25 to 11-29, had 0.

It was memory, and nothing else:

- The data volume was idle: read latency under 2 ms, queue depth under
  0.14, 140 read IOPS at most. Both EBS balances were full.
- CPU credits were 279 and rising. Connections were 10 at most of 79.
- Enhanced Monitoring (`RDSOSMetrics`, 60 s) in the burst minutes: swap
  in 919 to 1,178 KB/s and swap out about 1,190 KB/s, against 5 to 7
  KB/s the minute before; 28 to 29% of CPU waiting on I/O with 2% in
  user time; load 2.1 to 2.2 on two cores.
- CloudWatch's `SwapUsage` shows the same minutes only as a rise of 4
  to 25 MB on its usual 55 MB or so, and `FreeableMemory` stays near
  100 MB throughout, so neither would have named it.

A cold open asks for the app's first reads at once, on new Lambda
environments with empty pools, so six to ten backends start in a few
seconds. In the door's log their `connect_ms` ran from 645 to 2,409 ms
against a 2,500 ms limit. Two connections never opened inside it, the
one retry included (`db_connect_retry`, then a failure at 5,005 ms).
Three more requests waited out the limit on a full pool behind reads
that took 5 to 11 s while the instance swapped, and three reads ran
into the 18 s statement limit.

## What changed

`shared_buffers: 16384` in the stack's parameter group: 16,384 pages of
8 kB, 128 MB. RDS's own value is a quarter of the class's memory,
23,081 pages (180 MB) on the micro, and nothing had pinned it since the
88 MB pin of 2026-09-12 came out on 2026-10-08. The pin gives the
operating system 52 MB back, which is more than the swap grew in any of
the four bursts.

It costs nothing. It is a static parameter: the deploy queues it and
one reboot of the instance applies it, a minute or two with the doors
answering 503 and recording paused.

## It is a trial

A smaller cache means more of the database's reads come from the
operating system's page cache or the volume. The database is 0.7 GB
and the volume was idle, so that should not show, but it is not
measured. What decides it is a week of the same counts: the web door's
`db_connect_failed`, the collector's 503s on `lease`, and swap in and
out in the minute of any burst. #1285 stays open for that week. If
failures continue, the next step is db.t4g.small, which Jamie has
already seen the cost of ($0.38 a day over the reserved micro, $11.52
in a 30-day month) and where this did not happen.

The number is sized for 1 GB. A move to a larger class takes the line
out, or the instance runs with a cache far smaller than RDS would give
it.
