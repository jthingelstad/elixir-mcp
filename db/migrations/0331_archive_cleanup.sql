-- Jobs retry archive deletion using only the two parts of a sent object
-- key. No account, address, message or arbitrary S3 path. No backfill.
create table mail_archive_cleanup (
  send_id uuid primary key,
  archive_day date not null,
  requested_at timestamptz not null default now()
);
