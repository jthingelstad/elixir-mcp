/**
 * Cloudflare Turnstile on the sign-in mail (Jamie, 2026-10-14): is a
 * person asking us to send this email?
 *
 * Both doors that mail a typed address (the website's `/api/auth` and
 * the OAuth door's email step) take a Turnstile token from the page.
 * Subscription bombing is why: bots type a victim's real address into
 * public forms so our mail lands in the victim's inbox, and SES is shared
 * with YVN Release Notes, so it costs both products' reputation.
 *
 * The doors cannot ask Cloudflare: they reach only the NAT-free VPC. The
 * token rides the login message through the outbox, and the email relay,
 * the one function with internet, verifies it before it sends
 * (services/email-relay/src/turnstile.mjs). The doors decide only what
 * needs no answer from Cloudflare: under enforce, a request with no token
 * is refused before it spends anyone's sign-in mail ceiling.
 *
 * Modes (`TURNSTILE_MODE`, default `observe`):
 * - `observe` verifies and records every token and refuses nobody.
 * - `enforce` refuses a missing token at the door and a failed one at
 *   the relay. A Cloudflare outage, a rejected secret or no secret still
 *   sends. A Cloudflare script outage is a missing token, which enforce
 *   refuses: that is why enforce is its own decision.
 * - `off` skips the check.
 */

/** Widget "Elixir sign-in" (managed, elixir.poapkings.com). Public: every
 *  sign-in page carries it. apps/web/src/turnstile.js holds the same. */
export const TURNSTILE_SITE_KEY = "0x4AAAAAAFW0ZICrZblLsqht";
export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";
/** Where the widget draws: siteverify's `hostname` for a real token.
 *  Cloudflare says to check it, and the relay does (2026-11-28). */
export const TURNSTILE_HOSTNAME = "elixir.poapkings.com";
/** The `action` each door's page draws its widget with, which siteverify
 *  echoes back; the relay fails a pass whose action is another door's.
 *  apps/web/src/turnstile.js draws "signin"; the OAuth email step's
 *  inline script (services/mcp oauth-routes.mjs) draws "oauth-signin". */
/** Cloudflare's own retry after a widget error, in ms (`retry-interval`;
 *  its default is 8000). Both renders pass it with `retry: "auto"`;
 *  apps/web/src/turnstile.js holds the same. */
export const TURNSTILE_RETRY_INTERVAL_MS = 2000;
export const TURNSTILE_ACTIONS = Object.freeze({
  web: "signin",
  oauth: "oauth-signin",
});
/** Flip with the TurnstileMode stack parameter, never here. */
export const DEFAULT_TURNSTILE_MODE = "observe";
/** Cloudflare documents a 2048-character maximum. */
export const TURNSTILE_TOKEN_MAX = 2048;

export function turnstileMode(env = process.env) {
  const raw = String(env.TURNSTILE_MODE ?? "")
    .trim()
    .toLowerCase();
  return raw === "off" || raw === "observe" || raw === "enforce"
    ? raw
    : DEFAULT_TURNSTILE_MODE;
}

/** Enforce refuses only a token that is absent or that Cloudflare
 *  rejected; every other result goes ahead. */
export function turnstileAllows(mode, result) {
  if (mode !== "enforce") return true;
  return result !== "fail" && result !== "missing";
}

/** The token a page sent: `turnstile_token` (JSON) or the widget's own
 *  form field, `cf-turnstile-response`. Empty when there is none. */
export function turnstileTokenFrom(body) {
  const raw = body?.turnstile_token ?? body?.["cf-turnstile-response"] ?? "";
  if (typeof raw !== "string") return "";
  return raw.trim().slice(0, TURNSTILE_TOKEN_MAX);
}

/** The longest wait a page reports that is believed: ten minutes. Since
 *  2026-12-02 a widget can hold the button longer (a checkbox left
 *  unanswered); such a wait is left out of the line. */
const WAIT_MS_MAX = 600_000;

/**
 * What the page says about its token, for the door's log only
 * (2026-11-28): `turnstile_reason`, why it sent none (`script-blocked`,
 * `script-empty`, `error:<code>`, `loading-timeout`, `solving-timeout`,
 * `unsupported`, `no-widget`; `interactive-timeout` from pages before
 * 2026-12-02; the OAuth form's `no-script` when its script never ran),
 * and `turnstile_wait_ms`. Since 2026-12-02 the wait is how long the
 * widget held the page's button, from the form being drawn until it first
 * came free (a token, or a reason where nobody is refused); before then it
 * was how long a press waited for a token. Never trusted: a reason outside a small charset
 * is `invalid`, a wait that is not a sane whole number is left out, and
 * a reason beside a token is dropped. Neither decides anything.
 */
export function turnstileWhyFrom(body, hasToken) {
  const out = {};
  const rawWait = body?.turnstile_wait_ms;
  const wait =
    typeof rawWait === "number"
      ? rawWait
      : typeof rawWait === "string" && /^\d{1,6}$/.test(rawWait.trim())
        ? Number(rawWait.trim())
        : NaN;
  if (Number.isInteger(wait) && wait >= 0 && wait <= WAIT_MS_MAX)
    out.turnstile_wait_ms = wait;
  if (!hasToken) {
    const raw = body?.turnstile_reason;
    if (typeof raw === "string" && raw.trim()) {
      const reason = raw.trim();
      out.turnstile_reason = /^[a-z][a-z0-9:-]{0,39}$/.test(reason)
        ? reason
        : "invalid";
    }
  }
  return out;
}

/**
 * The door's half, before any mail ceiling is counted: what rides the
 * login message (`turnstile`, or null when the mode is off), what the
 * door's log line says (`seen`: token or missing; `log`, the fields its
 * lines carry: `turnstile` and the page's `turnstileWhyFrom`), and
 * whether to refuse now (enforce and no token).
 */
export function turnstileAtDoor(body, surface, env = process.env) {
  const mode = turnstileMode(env);
  if (mode === "off")
    return {
      mode,
      seen: "off",
      log: { turnstile: "off" },
      refuse: false,
      carry: null,
    };
  const token = turnstileTokenFrom(body);
  const seen = token ? "token" : "missing";
  return {
    mode,
    seen,
    log: { turnstile: seen, ...turnstileWhyFrom(body, !!token) },
    refuse: !turnstileAllows(mode, token ? "pass" : "missing"),
    carry: { surface, token },
  };
}

/*
 * The sign-in pages' own words for the widget (2026-12-02), the same on
 * every site of Jamie's (Road Sign Math's first; Jamie: "This is a way
 * better experience!"), and changing them is Jamie's call. The OAuth email
 * step draws them from here; apps/web/src/turnstile.js holds the same.
 * Under the widget while it works, and while it asks:
 */
export const TURNSTILE_CHECKING = "Checking your browser…";
export const TURNSTILE_ASKING = "Check the box above to continue.";
/** Cloudflare's script didn't load, came empty or never arrived. */
export const TURNSTILE_BLOCKED =
  "Your browser didn’t load the check that confirms you’re not a bot. If you use a content or ad blocker, turn it off for this site and reload the page, or try another browser.";
/** Cloudflare's unsupported-callback. */
export const TURNSTILE_UNSUPPORTED =
  "This browser can’t run the check that confirms you’re not a bot. Try another browser.";
/** A code Cloudflare never retries, or no token in TURNSTILE_GIVE_UP_MS. */
export const TURNSTILE_STUCK =
  "The check that confirms you’re not a bot didn’t finish. Reload the page to try again, or try another browser.";
/** Added in observe, where the button comes free anyway. */
export const TURNSTILE_STILL = " You can still sign in.";
/** How long a widget with no token, no final error and no checkbox
 *  showing holds the button before the page says it didn't finish. */
export const TURNSTILE_GIVE_UP_MS = 15000;
/** Error codes Cloudflare's client-side error table marks "Retry: No". */
export const TURNSTILE_FINAL_ERRORS = Object.freeze([
  "110100",
  "110110",
  "110200",
  "200100",
  "400020",
  "400021",
  "400070",
]);

/** What a refused person is told, at either door: one sentence, the same
 *  on every site of Jamie's (2026-11-28). apps/web/src/turnstile.js holds
 *  the same. On the OAuth door the refusal redirects to the email step's
 *  GET, so a reload keeps the request. */
export const TURNSTILE_REFUSED_MESSAGE =
  "We couldn’t confirm you’re not a bot. Reload the page and try again.";
