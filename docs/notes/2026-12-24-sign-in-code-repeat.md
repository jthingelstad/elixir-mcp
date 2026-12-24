# 2026-12-24 — A second submit of a sign-in code

Jamie: "Approved: tighten Elixir's sign-in code replay window: no new
session on a replayed code, 15 seconds, and counted against the attempt
limits."

The OAuth code form is sometimes posted twice (iOS fills a one-time code
and a tap submits again about a second later). Since 2026-09-09 the second
post has repeated the first answer instead of painting an error over the
redirect that finishes the connection. That stays; three things about it
change:

- **15 seconds, not two minutes.** `REPEAT_SUBMIT_SECONDS` in
  `packages/auth/src/magic.mjs`. A double submit is a second or two apart.
- **No site session.** Only the first submit sets the session cookie. The
  repeat still sends the client back with an authorization code bound to
  the same request, so the connection finishes either way.
- **Counted.** `verifyRepeatSubmit` spends one of the code's five attempts
  before it compares, as `verifyMagicCode` does for a live code, so tries
  after a sign-in share the limit of tries before it.

`findRecentlyUsedCode` remains as a read for the refusal log only.

Tests: `services/mcp/test/oauth-signup.test.mjs` pins the repeat (a code
for the client, no second session, one welcome), a wrong guess after
sign-in (refused and counted), the right code once attempts are spent
(refused) and a repeat after the window (refused).

No migration and no tool change.

## Follow-up: a repeat belongs to its own request

Codex's review of the change found that the repeat lookup took the newest
used code for the address. When the same address finished two sign-ins
within the window, a second submit of the first one was compared against
the second one's code, refused, and charged to it. The lookup now also
matches the request's `code_challenge`, so a repeat is answered for, and
counted against, the sign-in it belongs to.
