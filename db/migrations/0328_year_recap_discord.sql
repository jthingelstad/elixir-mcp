-- 0328: year_recap_discord, when a clan's year recap last went to the
-- clan's Discord (2026-12-06, docs/notes/2026-12-06-year-recap-leader.md).
--
-- A Leader or Co-Leader posts the clan's year to the clan's activity
-- channel by their own act, after a confirm. The server refuses a repeat
-- within the hour (the same leader's double tap, or two leaders at once):
-- one row per clan and year, moved forward only by a post outside the
-- window. A clan's fact, not a person's: no account, no player, no
-- webhook (the channel's own row keeps that, sealed). Kept with the
-- recap, for good; one row a clan a year. A new, empty table: nothing
-- existing is locked.
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table year_recap_discord (
  clan_tag   text not null,
  year       int not null check (year between 2025 and 2100),
  posted_at  timestamptz not null,
  primary key (clan_tag, year)
);

comment on table year_recap_discord is
  '0328: when a clan''s year recap last went to its Discord activity channel, by a leader''s act; a repeat within the hour is refused.';
