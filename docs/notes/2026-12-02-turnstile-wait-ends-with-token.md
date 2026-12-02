# 2026-12-02 — the sign-in check's wait ends with its token

A follow-up to "the sign-in forms follow the Turnstile widget", in both
copies of the form's script (`apps/web/src/turnstile.js` and the inline
script of the OAuth email step in `services/mcp/src/oauth-routes.mjs`).
The script came from Road Sign Math's sign-in, and Codex found three gaps
in its 15-second wait there. The same gaps were here.

## What changed

- **A token stops the wait.** Before, the timer armed with the form ran
  out by itself, some seconds after the token had come.
- **A retryable error starts a wait when none is running.** After a
  token, an error cleared it and held the button again, and Cloudflare's
  retry was the only way out: if the retry stalled, the form said
  "Checking your browser…" for good, in observe too. Now that case ends
  in the "didn't finish" sentence like any other. A wait that is already
  running is left alone, so errors that keep coming every retry interval
  cannot push its end away.
- **A checkbox that shows after the wait ran out is asked for.** It used
  to sit under the "didn't finish" sentence. It now takes that sentence
  away ("Check the box above to continue."), and the wait runs again once
  the checkbox closes without a token.

No words change, no mode changes, and nothing a server does changes, so
there is no docs page or What's new entry.
