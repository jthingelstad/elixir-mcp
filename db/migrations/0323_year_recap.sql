-- 0323: year_recap, one stored recap of a subject's year (2026-12-06).
--
-- "Your 2026 in Elixir": a celebration of one player's year (and, in a
-- later slice, a clan's), made for people without their asking. Computed
-- at read time it would read a year of a player's battles, snapshots and
-- events on every page, picture and mail; on a db.t4g.small that stays
-- small, it is computed once by the jobs Lambda's nightly year_recap run
-- and stored as one row of JSON that every reader takes by key
-- (docs/notes/2026-12-06-year-recap-record.md).
--
-- One row per subject and year: subject_kind 'player' (this slice) or
-- 'clan' (the clan's year, a later slice; the kind is here so that slice
-- needs no migration). facts is the recap's JSON, shaped by `version`
-- (@elixir-mcp/record/year-recap RECAP_VERSION); a fact below its floor
-- is absent, never zero. A subject below the recap's own floor has no
-- row. frozen_at, once set, means the row is final: the run never
-- rewrites it (the freeze itself is a later slice).
--
-- Kept for good, unlike the year-trimmed facts it is computed from: the
-- recap is meant to outlive them (Jamie, 2026-12-06: keep recap rows;
-- packages/record/src/retention.mjs KEPT). No foreign key: a recap
-- stands on its own once written.
--
-- A new, empty table: nothing existing is locked or rewritten.

set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table year_recap (
  subject_kind  text not null check (subject_kind in ('player', 'clan')),
  subject_tag   text not null,
  year          integer not null check (year >= 2026),
  version       integer not null,
  facts         jsonb not null,
  computed_at   timestamptz not null default now(),
  frozen_at     timestamptz,
  primary key (subject_kind, subject_tag, year)
);

comment on table year_recap is
  '0323: one subject''s recap of one year (UTC), computed by the jobs year_recap run and stored as JSON; kept for good (the recap outlives the year-trimmed facts it was computed from). No row means no recap: the subject was below the floor or was never computed.';
comment on column year_recap.subject_kind is
  'player (a player''s year) or clan (a clan''s year, a later slice)';
comment on column year_recap.subject_tag is
  'the player''s or clan''s CR tag, normalized';
comment on column year_recap.year is
  'the UTC calendar year the recap covers (Jan 1 00:00Z to the next)';
comment on column year_recap.version is
  'the shape of facts (RECAP_VERSION in @elixir-mcp/record/year-recap); a reader refuses a version it does not know';
comment on column year_recap.facts is
  'the recap: each fact present only when it clears its floor, each with the date its record starts ("since")';
comment on column year_recap.computed_at is
  'when facts or version were last written with a change: a run that computes the same facts leaves it';
comment on column year_recap.frozen_at is
  'when the row became final; null while the year is still recomputed nightly. A frozen row is never rewritten by the run';
