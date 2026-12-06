-- 0327: year_recap_notice, the one "Your 2026 is ready" an account is
-- told (2026-12-06, docs/notes/2026-12-06-year-recap-mail.md), and
-- Every email's own switch.
--
-- The by-hand `year_recap_mail` op (Jamie, once, on 2026-12-27) writes
-- one row per account with something to show: what it was told (shape,
-- the player and the clan), when, and the mail's send id when one went
-- (null when the account has every email or this kind off). The row is
-- the op's sent marker, so a second run or a retry after a stop tells
-- no one twice, and it is the bell's "Your 2026 in Elixir is ready"
-- line. Trimmed a year after it was written (retention.mjs); removed
-- with the account (account-remove.mjs and on delete cascade). A new,
-- empty table: nothing existing is locked.
--
-- Every email off stored a row per kind active then, so a kind born
-- later took its default and mailed people who had said no to every
-- email (0280 patched that once, for the activity mail). From here
-- "Every email" also stores a row of its own, kind 'all', which every
-- recipient read honours for a kind with no row
-- (@elixir-mcp/mail/prefs, emailOnSql). This file writes that row, off,
-- for the accounts that turned every email off before it existed. They
-- are found as 0280 found them: off rows for all four kinds "Every
-- email" has written since 0137 (tracking_report, collector_activity,
-- clan_actions_waiting, feedback_answer) and no kind switched on since
-- (no enabled row at all). A person who turned those four off one by one
-- reads the same and is treated the same: they asked for none of them.
-- The pref table is small (one row per moved switch).
--
-- vacuum after: account_email_pref
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table year_recap_notice (
  account_id  uuid not null references account on delete cascade,
  year        int not null check (year between 2025 and 2100),
  shape       text not null
              check (shape in ('leader', 'member', 'player', 'following')),
  player_tag  text,
  clan_tag    text,
  send_id     uuid,
  noticed_at  timestamptz not null default now(),
  primary key (account_id, year)
);

comment on table year_recap_notice is
  '0327: the one "Your <year> is ready" an account was told by the year_recap_mail op: its shape, player and clan, and the mail''s send_id (null when its mail was off); the op''s sent marker and the bell''s line.';

insert into account_email_pref (account_id, kind, enabled, via, changed_at)
select p.account_id, 'all', false, 'ops', now()
  from account_email_pref p
 group by p.account_id
having count(*) filter (
         where p.kind in ('tracking_report', 'collector_activity',
                          'clan_actions_waiting', 'feedback_answer')
           and not p.enabled) = 4
   and count(*) filter (where p.enabled) = 0
on conflict (account_id, kind) do nothing;
