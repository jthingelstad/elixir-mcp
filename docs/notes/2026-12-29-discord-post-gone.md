# 2026-12-29 — A Discord post already delivered reads as gone

`elixir-mcp-timeline-discord-dlq` took a message on 2026-12-29. S3 announced
one clan post twice. The relay handled the first notice, posted the message
at 13:38:56 UTC and deleted its object. The second notice reached the queue at
13:39:17, and the relay's read of the missing object answered 403, because
its role could not list `timeline-discord/`. It threw on all 20 receives over
two hours (`send_retry transport_error`) and dead-lettered. The post was
already in Discord; nothing was lost or posted twice.

This is the lane the notes of 2026-12-03 (#1244) and 2026-12-15 left as it
was, since none had dead-lettered this way. Now one has.

- `readObject` in `packages/syndication/src/store.mjs` reads through the same
  `getText` as the relay's own records: on `AccessDenied` it lists the exact
  key, and an empty answer is an absence. A denied list, or an object that is
  there, still throws and retries.
- The relay's role may list `timeline-discord/*`, one key a call, beside the
  lanes it already proves. `infra-controls.test.mjs` pins the grant.
