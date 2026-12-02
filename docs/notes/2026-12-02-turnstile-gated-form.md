# 2026-12-02 — the sign-in forms follow the Turnstile widget

Both forms that mail a typed address, the website's sign-in
(`apps/web/src/turnstile.js`, `SignIn.jsx`) and the OAuth door's email
step (the inline script in `services/mcp/src/oauth-routes.mjs`), now work
as Road Sign Math's do and as Cloudflare's own guide for a sign-in form
says.

## Before

The widget was hidden (`interaction-only`) and loaded on the email
field's first focus. The button always worked: a press waited up to five
seconds for a token (two minutes while a box showed) and then sent
without one. A person whose browser could not run the check was told
nothing, and in enforce learned it only from the refusal after the press.

## Now

- The widget is drawn with the form, managed, always shown
  (`appearance: "always"`, `size: "flexible"`). Site key, actions and
  managed mode are unchanged.
- The button is held from the moment the script runs, with "Checking
  your browser…" under the widget, or "Check the box above to continue."
  while Cloudflare shows a checkbox. A token frees it and a press sends
  at once. An expired token holds it until the widget's refresh. A
  retryable error keeps it held while Cloudflare retries. No timer sends
  without a token.
- A check that can't run is said before any press, in the owner's
  sentences (`TURNSTILE_BLOCKED`, `TURNSTILE_UNSUPPORTED`,
  `TURNSTILE_STUCK` in `packages/auth/src/turnstile.mjs`): the script
  did not load, came empty or never arrived; the browser is unsupported;
  a final error code, or no token in 15 seconds (never while a checkbox
  shows). In observe the button comes free, the sentence adds " You can
  still sign in." and the send carries its reason. In enforce the button
  stays held and the sentence is an error. A late token frees it.
- The mode comes from the server: the website reads
  `features.turnstile` on `GET /api/me` (new); the OAuth page draws
  `data-hold` on the widget's slot in enforce. In off neither draws a
  widget. The website holds the button while the mode is unknown.
- One press, one request: a sent token is spent, so the widget is reset
  and the button held (the OAuth page on a return from the browser's
  cache). The website's "Send another email" reuses the sent token while
  the relay accepts it (270 seconds, three sends), then returns to the
  form with the address kept, where the widget gives a new one.
- Without scripts the OAuth form posts exactly as before (`no-script`).

## The log

The reasons keep their words, plus `unsupported`;
`interactive-timeout` is no longer produced. `turnstile_wait_ms` changed
meaning: it was how long a press waited for a token, and is now how long
the widget held the button from the form being drawn (or the widget's
reset) until it first came free.

Unchanged: the verdict logic, the relay, the mode (`observe`), the site
key and Cloudflare's settings. In enforce the relay still drops a failed
token's mail silently while the page says to check your email (the
owner's decision).
