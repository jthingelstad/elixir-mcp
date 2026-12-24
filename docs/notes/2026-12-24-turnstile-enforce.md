# 2026-12-24 — sign-in Turnstile moves to enforce

Jamie, 2026-12-24:

> Approved: deploy elixir-mcp with TurnstileMode=enforce on both sign-in
> doors

The mode is the `TurnstileMode` stack parameter, set with
`--param=TurnstileMode=enforce` on a normal deploy of `main`. No code
changed.

## Why now

Enforce was on for 25 minutes on 2026-10-20 and went back to observe
until a `missing` result could be explained. Since 2026-12-02 both pages
hold their button until the widget gives a token, so an honest press no
longer sends without one. From then to the flip every sign-in mail the
relay checked was `pass`: none `missing`, `fail` or `error`.

Before the flip each enforce behaviour was read against its test:

- both pages hold the button and say why before any press
  (`apps/web/test/turnstile.test.jsx`,
  `services/mcp/test/oauth-signup.test.mjs`);
- the website's door refuses a send with no token, 403
  `turnstile_failed`, before any mail ceiling counts it
  (`services/web-api/test/public-signup.test.mjs`);
- the OAuth email step answers 303 to its own GET, which shows the same
  sentence (`services/mcp/test/oauth-signup.test.mjs`);
- the relay drops a failed or missing token, and the `MailDropped`
  filter counts exactly those (`services/email-relay/test/turnstile.test.mjs`,
  `services/mcp/test/infra-controls.test.mjs`);
- otto-ops' `check-cloud-metrics` reads `ElixirMCP/Turnstile/MailDropped`
  into the morning digest.

## What enforce costs

Unchanged from the decision of 2026-11-28: a token Cloudflare fails gets
no mail while the page still says to check your email, and a person
whose browser cannot load Cloudflare's script cannot sign in.
Cloudflare's own failures (`error`, `unconfigured`) still send.

The doors still verify nothing themselves; they refuse only a missing
token. A send with a made-up token is counted against the address's
mail ceiling before the relay drops it.

## Back

`--param=TurnstileMode=observe` on a deploy. `turnstile_refused` lines
at the doors and `turnstile_checked` lines at the relay say who was
refused (docs/OPERATIONS.md, "Sign-in Turnstile").
