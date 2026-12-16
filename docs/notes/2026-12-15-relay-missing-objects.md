# 2026-12-15 — The relay reads a missing outbox object as gone

S3 can deliver an object's notification twice. When the relay has already
sent (or a push service has refused) the object, it is deleted, and the
second delivery's GET answers 403 rather than NoSuchKey, because the relay's
role may not list the bucket. Only NoSuchKey counted as gone, so the 403
threw, the record retried five times and moved to `elixir-mcp-email-dlq`.
On 2026-12-14 one refused `close_friends` push (14:40 UTC) left two dead
letters that way; nothing was lost.

The mail and web-push lanes now share one reader (`outboxObjectReader` in
`services/email-relay/src/web-push.mjs`): on a 403 it lists the exact key,
one result, and returns null when nothing is there. Anything else still
throws and retries. The relay role gets that list for `email/*` and
`web-push/*` only, with `s3:max-keys` 1, as #1244 did for the timeline's
wakes. `infra-controls.test.mjs` pins both grants.
