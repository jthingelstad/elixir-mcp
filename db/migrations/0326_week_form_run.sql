-- 0326: week_form_run, where the weekly week_form run (0311) has got to
-- in a game week (2026-12-06).
--
-- The run takes claimed players in tag order and kept its place only in
-- the invocation: a run out of time failed, and the async retry started
-- the week again from the first tag, so with enough players the same
-- first part was redone on every try and the end of the list never had
-- its reading. player_week_form cannot say who was done (a player with
-- no qualifying reading has no row), so the run keeps its cursor here:
-- one row per week, the last tag it finished, and when it finished the
-- week. A retry carries on from `after`; a run of a finished week (by
-- hand) starts again from the first tag.
--
-- Trimmed with the week's readings, a year after week_start
-- (retention.mjs). A new, empty table: nothing existing is locked.

set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table week_form_run (
  week_start  timestamptz primary key,
  after       text not null default '',
  done_at     timestamptz,
  updated_at  timestamptz not null default now()
);

comment on table week_form_run is
  '0326: the weekly week_form run''s place in a game week: the last player tag it finished (after) and when it finished the week (done_at); a retry carries on from after.';
