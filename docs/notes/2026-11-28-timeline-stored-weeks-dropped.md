# 2026-11-28 — The stored Timeline, step 9b: home_feed and bell_week dropped

The contract half of `docs/notes/2026-11-28-timeline-stored-weeks-removed.md`.
That change, deployed first, left nothing reading or writing Home's stored
week (`home_feed`, 0245) or the bell's (`bell_week`, 0247). Jamie,
2026-11-28: "Approved: drop the home_feed and bell_week tables once
nothing reads or writes them".

## What changed

- **Migration 0322** drops both tables (`drop table if exists`). They held
  one cached week per account, rebuilt in place, never a fact, so nothing
  is carried over. Each drop takes an ACCESS EXCLUSIVE lock on `account`
  too, through its foreign key, for the milliseconds of catalog work;
  `lock_timeout` is 5 s. `db/migrations.sha256` pins the file and
  `db/schema.fingerprint` is re-pinned from a fresh scratch database.
- **Retention** (`packages/record/src/retention.mjs`) and **account
  removal** (`packages/auth/src/account-remove.mjs`, its op test) lose
  their entries for the two tables.
- **The sweep's old name:** the jobs function no longer accepts
  `{ "home_feeds": true }`; the rule that sent it was replaced by
  `StorySweepRule` in the earlier deploy.
- **timeline-sync** no longer recognises a `{ v: 1, home_feed }` wake. A
  stray one now takes the handler's unknown-message path; none should
  exist a deploy later.

## Ships with

Migration 0322; the platform lane (a Lambda bundle and the migrations
change). No stack change, no MCP fingerprint change, no What's new entry.
