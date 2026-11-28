-- 0322: the contract half of the stored Timeline's step 9: home_feed
-- (0245) and bell_week (0247) go.
--
-- Home's and the bell's stored weeks were the way back while every
-- Timeline reader moved onto the stored stories (timeline_story, 0314;
-- timeline_story_subject, 0315). Since the deploy before this one nothing
-- reads or writes either table (docs/notes/2026-11-28-timeline-stored-weeks-removed.md).
-- Jamie, 2026-11-28: "Approved: drop the home_feed and bell_week tables
-- once nothing reads or writes them".
--
-- Both hold only a cached week per account, rebuilt in place, never a
-- fact: nothing is carried over. `if exists`, so a database that never
-- had them (none should) still applies the ladder.
--
-- Each drop takes an ACCESS EXCLUSIVE lock on its table, which nothing
-- live touches, and, because each table's account_id references
-- account, an ACCESS EXCLUSIVE lock on account too (measured on a
-- scratch database, 2026-11-28), held until the file commits. The work
-- under it is catalog-only, so the hold is milliseconds; the risk is the
-- wait to take it, behind any open transaction that read account, while
-- every new account read queues behind the drop. lock_timeout bounds
-- that to 5 s; a timeout fails the deploy before the flip, and running
-- it again is the fix.

set local lock_timeout = '5s';
set local statement_timeout = '30s';

drop table if exists home_feed;
drop table if exists bell_week;
