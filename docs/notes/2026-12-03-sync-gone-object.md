# 2026-12-03 — a wake whose object is gone is done, and a lost connection no longer ends the sync

Closes #1244.

## What was wrong

`elixir-mcp-timeline-sync-dlq` took a message on 2026-11-18 and another
on 2026-12-02. Both were wakes that had already been run.

A wake is an S3 notification pointing at an outbox object, and the sync
deletes the object once it has acted on it. The header of
`services/timeline-sync/src/handler.mjs` has always said "an object
already gone was run by an earlier copy of the notification", and
`readObject` returned null for `NoSuchKey` to make that so. But the
sync's role could read its lanes and list only
`timeline-discord-state/*` and `clan-model/reply/*`, and S3 answers a
missing key `AccessDenied` to a caller that cannot list it. So a wake
delivered again after its object was deleted threw
(`timeline_sync_retry AccessDenied ... s3:ListBucket`) on each of its
five deliveries, six minutes apart, and dead-lettered.

Two things deliver a wake again:

- **A second notification for one object** (2026-11-18). A lane's key
  is the same for every put in its quarter hour, so a second put makes
  a second notification. One wake built the feed and deleted the
  object; its twin found nothing to read.
- **A run that ends before it answers the queue** (2026-12-02). The
  restart for the shared_buffers pin (8:37:55pm Central) cancelled a
  clan's story write three seconds later (`timeline_story_clan_failed
  57P01`). That failure is caught and dropped by design, and the wake's
  object was deleted. Then the closing socket emitted `error` on the
  `pg` client, which had no listener, so Node ended the process
  (`Runtime.ExitError`, "Connection terminated unexpectedly"). Lambda
  counted the invocation failed and the whole batch came back, with
  its object already gone.

Nothing was lost either time: the wake carries no post, and a clan's
dropped story write is woken again by the jobs' sweep.

## What changed

- `@elixir-mcp/outbox` has the receiving half, `makeOutboxReader`: an
  object's text, or null once it is gone. On `AccessDenied` it lists
  the exact key (`Prefix: key`, `MaxKeys: 1`), as
  `packages/syndication/src/store.mjs` and
  `packages/clan/src/model-storage.mjs` already do, and reads an empty
  answer as absent. A denied list, or anything listed, keeps the first
  error, so a real refusal still retries and dead-letters.
- The sync reads its lanes through it.
- `TimelineSyncRole` may list `timeline-sync/*`, `timeline-hold/*`,
  `timeline-editor/*`, `discord-receipt/*` and `push-receipt/*`, one
  key a call (`s3:max-keys` 1). These are the lanes it already reads
  and deletes; it learns nothing new from the list.
- The sync's `pg` client has an `error` listener
  (`services/timeline-sync/src/connect.mjs`). A connection the server
  ends is logged `timeline_db_lost <class>`; the wake in hand fails its
  query and is retried alone, and wakes already run stay run.

## Not changed

The relay's lanes (`email/`, `web-push/`, `timeline-discord/`) read
`NoSuchKey` the same way under a role that cannot list them. Their keys
are one per message, so a twin notification is unlikely, and none has
dead-lettered this way. They are left as they are; the reader is there
when one does.
