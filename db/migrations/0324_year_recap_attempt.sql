-- 0324: year_recap_attempt, when the nightly run last computed a subject's
-- recap of a year (2026-12-06).
--
-- The year_recap run (0323) took followed players in tag order and kept
-- its place only in the invocation: a run out of time failed, and the
-- retry and every later night started again from the first tag, so a
-- player past the night's cutoff could go without a recap for good. The
-- run now takes the stalest players first and a short run is a normal
-- partial result, so each night carries on where the last one stopped.
--
-- "Stalest" needs when a player was last computed, whatever came of it.
-- year_recap.computed_at cannot say it: it moves only when the facts
-- change (a quiet player's stays put), and a player below the floor has
-- no row at all (no row means no recap, for every reader). So this table
-- holds one row per subject and year, stamped each time the run computes
-- it, above the floor or not. Never-computed players (no row here) go
-- first, then by attempted_at, oldest first. It holds no facts.
--
-- Trimmed a year after its last attempt (retention.mjs), like any other
-- record of a run. A new, empty table: nothing existing is locked.

set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table year_recap_attempt (
  subject_kind  text not null check (subject_kind in ('player', 'clan')),
  subject_tag   text not null,
  year          integer not null check (year >= 2026),
  attempted_at  timestamptz not null,
  primary key (subject_kind, subject_tag, year)
);

comment on table year_recap_attempt is
  '0324: when the year_recap run last computed a subject''s recap of a year, above its floor or not; the run takes the oldest first, never-computed before all.';
comment on column year_recap_attempt.attempted_at is
  'the run''s start when it last computed this subject''s year; year_recap.computed_at is when the facts last changed';
