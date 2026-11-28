# 2026-11-28 — Turnstile: an alarm for the sign-in mail the relay drops

Jamie decided on 2026-11-28, in these words:

> Approved: Elixir enforce goes ahead with the relay-side fail left
> silent, plus a fail alarm; no door verification for now

So the doors still verify nothing (they have no internet path), no new
endpoint is added, and under enforce the relay still drops a failed
token's mail while the page has already said to check your email. What
this change adds is the alarm, so each such drop reaches Jamie.
`TurnstileMode` stays `observe`: switching enforce on is a separate call.

## What fires it

`TurnstileMailDroppedFilter` on the relay's log group counts
`{ $.auth = "turnstile_checked" && $.mode = "enforce" && $.allowed IS FALSE }`
as `ElixirMCP/Turnstile MailDropped`, and
`elixir-mcp-turnstile-mail-dropped` (Sum over 300 s, at least 1, missing
data not breaching) publishes to `elixir-mcp-alarms`, like the other two.

`allowed` is the relay's own verdict (`turnstileAllows`), and the
handler drops a login exactly when it is false, so the filter counts the
drops rather than a list of results kept beside the code. Today that is:

- `fail`, with every code: Cloudflare's no, `hostname-mismatch`,
  `action-mismatch`, `token-other-address`, `token-used-up`, and a kept
  fail on a resend (`reused: true`). Each one is a page that said "check
  your email".
- `missing` reaching the relay. Under enforce the door refuses a
  tokenless request itself, so this happens only when a door let one by
  (a door and the relay reading different modes during a deploy, say).
  The page said "check your email" then too.

It never fires on `pass` (reused or not), `error` (fails open, Jamie's
choice), `unconfigured`, or anything logged in `observe`.

## What Jamie sees, and when

The alarm's move to ALARM is one message on `projects-ops-alerts`.
Nothing reads that queue in real time: otto-ops' `post-morning-digest`
drains it at 05:55 Central and lists it in #ops-digest as
`elixir-mcp-turnstile-mail-dropped: went ALARM ×N, last <time>`. So a
drop reaches Jamie the next morning, not at once. `N` counts five-minute
periods that started a run of drops, not mails: several drops in one
period, or in back-to-back periods, are one ALARM; a drop after a quiet
period is a new one. The digest does not say how many mails, or whose:
that is the Logs Insights query in docs/OPERATIONS.md ("Sign-in
Turnstile"). Telling Jamie each mail would need the digest to read the
metric's sum or the log lines, an otto-ops change not made here.

## Verified

- CloudWatch Logs `TestMetricFilter` (read-only) with this pattern
  against Lambda text-format lines written for the purpose: it matched
  enforce `fail` (Cloudflare's code, `hostname-mismatch`, a reused
  `token-used-up`) and enforce `missing`, and none of enforce `pass`
  (reused too), `error` or `unconfigured`, observe `fail`, `missing`,
  `pass` or `error`, a real observe line from the relay's log,
  `turnstile_store_failed`, or a plain-text line.
- `services/email-relay/test/turnstile.test.mjs` reads the pattern from
  the stack and holds it to the lines `makeTurnstileCheck` writes in both
  modes: it matches a line exactly when `allowed` is false.
  `services/mcp/test/infra-controls.test.mjs` holds the filter, the
  alarm's settings, the three-alarm list and the `observe` default.

No site docs or What's new: nothing a person sees changes. No contract,
migration, MCP or JSON API change.
