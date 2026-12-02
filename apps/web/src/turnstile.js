/**
 * Cloudflare Turnstile on the sign-in form (Jamie, 2026-10-14): a token
 * that says a person, not a script, asked for this email. The server's
 * half and the modes are in packages/auth/src/turnstile.mjs; the email
 * relay verifies the token before the mail leaves.
 *
 * Since 2026-12-02 the form does what Cloudflare's own guide for a
 * sign-in form does, as Road Sign Math's does (until then the widget was
 * hidden unless Cloudflare wanted a click, the button always worked and a
 * press waited five seconds for a token, then sent without one; on Road
 * Sign Math, the same design, no real sign-in posted a token in five days
 * of enforce):
 *
 * - **The widget is always shown** (`appearance: "always"`, Cloudflare's
 *   default and "the best option for most implementations"), managed, as
 *   wide as the form (`size: "flexible"`), drawn as the form is drawn, so a
 *   person sees it working, asking or failing instead of nothing.
 * - **The button follows the widget, not a clock.** It is held (disabled,
 *   with `CHECKING` under the widget, or `ASKING` while a checkbox shows)
 *   until the widget gives a token; then it is free and a press sends at
 *   once. A token that expires holds it again until the widget's own
 *   refresh. No timer ever sends the form without a token.
 * - **A check that can't run is said on the page, before any press**:
 *   `BLOCKED` when Cloudflare's script didn't load (`script-blocked`: a
 *   content blocker or the network), came without its API (`script-empty`)
 *   or never arrived (`loading-timeout`); `UNSUPPORTED` when Cloudflare says
 *   the browser can't run it (`unsupported`); `STUCK` for a code Cloudflare
 *   never retries (`FINAL_ERRORS`), a widget that would not draw
 *   (`no-widget`) and a widget that gave nothing in `GIVE_UP_MS`
 *   (`solving-timeout`, or the last `error:<code>`; never while a checkbox
 *   is showing, which is the person's to answer). What the button does then
 *   is the mode's, which the page learns from `/api/me` (`features.turnstile`,
 *   the server's TURNSTILE_MODE): in `observe`, where nobody is refused, it
 *   comes free, the sentence ends with `STILL` and the send says why it has
 *   no token; in `enforce` (and while the mode is unknown) it stays held and
 *   the sentence is an error, since that send would be refused or its mail
 *   dropped. A token that comes later frees it either way. In `off` no
 *   widget is drawn.
 *
 * Cloudflare's first error is not the end: the widget retries on its own
 * (`retry: "auto"`, every TURNSTILE_RETRY_INTERVAL_MS, not its 8 s
 * default), and Cloudflare documents most codes as retryable (Release
 * Notes lost a real sign-in to 600010 by taking the first one as final).
 * So an error is only remembered and the button stays held; the
 * error-callback returns false, as Cloudflare's retry example does, to
 * leave the retry to Turnstile.
 *
 * One press, one request: a sent token is spent, so a send resets the
 * widget and the button is held until the new token (a request that
 * failed stays on the form). "Send another email" on the code step reuses
 * the token it already sent, inside the five minutes and three sends the
 * relay allows (`reuse`); past that it is back to the form, whose widget
 * gives a new one.
 *
 * Every send says, for the door's log only (never the address or the
 * token): why it has no token (`turnstile_reason`, the words above) and
 * `turnstile_wait_ms`. Its meaning changed on 2026-12-02: it was how long
 * a press waited for a token; it is now how long the widget held the
 * button, from the form (or the widget's reset after a send) being drawn
 * until the button first came free. A reused token waited nothing (0).
 */

import { useEffect, useState } from "react";

/** Widget "Elixir sign-in". Public; the server holds the same
 *  (TURNSTILE_SITE_KEY in packages/auth). */
export const TURNSTILE_SITE_KEY = "0x4AAAAAAFW0ZICrZblLsqht";
const ONLOAD = "elixirTurnstileReady";
export const TURNSTILE_SCRIPT_URL = `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=${ONLOAD}`;

/** Under the relay's five minutes, so a reused token is never stale. */
const REUSE_MS = 270_000;
const MAX_USES = 3;
/** Cloudflare's retry after a widget error (`retry-interval`; its default
 *  is 8000 ms). The server holds the same (TURNSTILE_RETRY_INTERVAL_MS in
 *  packages/auth). */
export const TURNSTILE_RETRY_INTERVAL_MS = 2_000;
/** How long a widget with no token, no final error and no checkbox
 *  showing holds the button before the page says it didn't finish.
 *  Cloudflare: checks "typically take only a few seconds". */
export const GIVE_UP_MS = 15_000;
/** The server's words for a send refused for want of a token; the server
 *  holds the same (TURNSTILE_REFUSED_MESSAGE in packages/auth). */
export const TURNSTILE_REFUSED =
  "We couldn’t confirm you’re not a bot. Reload the page and try again.";

/** Under the widget while it works, and while it asks. */
export const CHECKING = "Checking your browser…";
export const ASKING = "Check the box above to continue.";
/** Cloudflare's script didn't load, came empty or never arrived. */
export const BLOCKED =
  "Your browser didn’t load the check that confirms you’re not a bot. If you use a content or ad blocker, turn it off for this site and reload the page, or try another browser.";
/** Cloudflare's unsupported-callback. */
export const UNSUPPORTED =
  "This browser can’t run the check that confirms you’re not a bot. Try another browser.";
/** A code Cloudflare never retries, or nothing in GIVE_UP_MS. */
export const STUCK =
  "The check that confirms you’re not a bot didn’t finish. Reload the page to try again, or try another browser.";
/** Added in observe, where the button comes free anyway. */
export const STILL = " You can still sign in.";

/** Error codes Cloudflare's client-side error table marks "Retry: No"
 *  (sitekey, domain and clock problems): no token follows them. */
export const FINAL_ERRORS = new Set([
  "110100",
  "110110",
  "110200",
  "200100",
  "400020",
  "400021",
  "400070",
]);
/** The reasons that mean Cloudflare's script is not on the page. */
const NOT_LOADED = new Set([
  "script-blocked",
  "script-empty",
  "loading-timeout",
]);
/** The error code, kept to a small charset for the log. */
const errorCode = (code) =>
  String(code ?? "")
    .replace(/[^a-z0-9]/gi, "")
    .slice(0, 12)
    .toLowerCase() || "unknown";

// One script per page, however many forms ask for it. Resolves to
// `{ api }` with the Turnstile API, or `{ api: null, why }` when it could
// not load: `script-blocked` (the tag failed) or `script-empty` (it ran
// without the API).
let loading = null;
function loadScript(win, doc) {
  if (!loading)
    loading = new Promise((resolve) => {
      win[ONLOAD] = () =>
        resolve(
          win.turnstile
            ? { api: win.turnstile }
            : { api: null, why: "script-empty" },
        );
      const script = doc.createElement("script");
      script.src = TURNSTILE_SCRIPT_URL;
      script.async = true;
      script.onerror = () => resolve({ api: null, why: "script-blocked" });
      doc.head.appendChild(script);
    });
  return loading;
}

const addressKey = (email) =>
  String(email ?? "")
    .trim()
    .toLowerCase();

/**
 * The widget for one form, framework-free. `attach(el)` draws it into the
 * form's slot as the form is drawn (and `attach(null)` takes it away);
 * `view()` is what the form shows; `fields()` is what a press sends, or
 * null while the button is held; `sent()` follows every send. `hold()`
 * answers whether a send with no token would be refused (enforce, or the
 * mode not known), and `follow(hold)` replaces it when the mode moves;
 * `onChange` is told whenever the view may have moved.
 */
export function makeTurnstile({
  hold: holdAtFirst = () => true,
  onChange = () => {},
  win = globalThis.window,
  doc = globalThis.document,
  now = Date.now,
}) {
  let hold = holdAtFirst;
  let api = null;
  let el = null;
  let widget = null;
  // token: the widget's, unspent. final: why no token can come, said on
  // the page. lastError: Cloudflare's newest error, while its own retry
  // may still bring a token; the reason only if nothing comes in time.
  let token = "";
  let tokenAt = 0;
  let final = "";
  let lastError = "";
  let interactive = false;
  let loaded = false;
  // drawn: when the form (or the widget's reset) was drawn. freed: how
  // long after that the button first came free, -1 until it does.
  let drawn = 0;
  let freed = -1;
  let timer = null;
  let spent = null; // { token, reason, email, uses, at }

  const free = () => !!token || (!!final && !hold());
  const changed = () => {
    if (el && free() && freed < 0) freed = Math.max(0, now() - drawn);
    onChange();
  };
  const stop = (reason) => {
    token = "";
    final = reason;
    changed();
  };
  const disarm = () => {
    if (timer !== null) globalThis.clearTimeout(timer);
    timer = null;
  };
  // Nothing in GIVE_UP_MS: said, unless a checkbox is showing (then it is
  // asked again later: the box is the person's to answer).
  const giveUp = () => {
    timer = null;
    if (token || final || !el) return;
    if (interactive) return arm();
    stop(lastError || (loaded ? "solving-timeout" : "loading-timeout"));
  };
  const arm = () => {
    disarm();
    timer = globalThis.setTimeout(giveUp, GIVE_UP_MS);
  };
  const begin = () => {
    token = "";
    interactive = false;
    freed = -1;
    drawn = now();
    arm();
  };

  function draw(into) {
    if (typeof api?.render !== "function") return stop("script-empty");
    try {
      widget = api.render(into, {
        sitekey: TURNSTILE_SITE_KEY,
        action: "signin",
        appearance: "always",
        size: "flexible",
        "refresh-expired": "auto",
        retry: "auto",
        "retry-interval": TURNSTILE_RETRY_INTERVAL_MS,
        // The form posts JSON; the token is ours to send, not a field's.
        "response-field": false,
        callback: (t) => {
          token = t;
          tokenAt = now();
          final = "";
          lastError = "";
          interactive = false;
          // The wait ends with the token.
          disarm();
          changed();
        },
        "expired-callback": () => {
          token = "";
          arm();
          changed();
        },
        // A checkbox that shows after the wait ran out means the check can
        // go on: the words follow the widget, and the wait runs again for
        // whatever comes after the checkbox.
        "before-interactive-callback": () => {
          interactive = true;
          final = "";
          arm();
          changed();
        },
        "after-interactive-callback": () => {
          interactive = false;
          if (!token && !final) arm();
          changed();
        },
        "unsupported-callback": () => stop("unsupported"),
        "error-callback": (code) => {
          token = "";
          const c = errorCode(code);
          lastError = `error:${c}`;
          interactive = false;
          if (FINAL_ERRORS.has(c)) final = lastError;
          // A retry after a token had come gets a wait of its own, so one
          // that stalls is said. A wait that is running is left alone:
          // errors that keep coming must not push its end away.
          else if (!final && timer === null) arm();
          changed();
          // Falsy: Cloudflare goes on with its own handling, retry included.
          return false;
        },
      });
    } catch {
      stop("no-widget");
    }
  }

  function detach() {
    disarm();
    if (widget !== null && api) {
      try {
        api.remove(widget);
      } catch {
        // Gone with its element.
      }
    }
    widget = null;
    el = null;
    token = "";
  }

  /** Draw the widget into `node`, the form's slot; null takes it away. */
  function attach(node) {
    if (node === el) return;
    detach();
    if (!node) return;
    el = node;
    final = "";
    lastError = "";
    begin();
    if (!win || !doc) return stop("no-widget");
    if (win.turnstile) {
      loaded = true;
      api = win.turnstile;
      draw(node);
      return changed();
    }
    changed();
    loadScript(win, doc).then((got) => {
      if (el !== node) return;
      if (!got.api) return stop(got.why);
      loaded = true;
      api = got.api;
      draw(node);
    });
  }

  /** What the form shows: whether the button is free, the words under
   *  the widget (`{ kind: "wait" | "stop", text }` or null), and whether
   *  the slot keeps the widget's height. */
  function view() {
    const why =
      final === "unsupported"
        ? UNSUPPORTED
        : NOT_LOADED.has(final)
          ? BLOCKED
          : STUCK;
    return {
      free: free(),
      note: token
        ? null
        : !final
          ? { kind: "wait", text: interactive ? ASKING : CHECKING }
          : hold()
            ? { kind: "stop", text: why }
            : { kind: "wait", text: why + STILL },
      slotOn: !NOT_LOADED.has(final),
    };
  }

  /** What a press sends: the token, or (only where that is not refused)
   *  why there is none; null while the button is held. */
  function fields() {
    if (!free()) return null;
    const waitedMs = Math.max(0, freed);
    return token ? { token, waitedMs } : { token: "", waitedMs, reason: final };
  }

  /** After a send to `email` with `sentFields`: the token is spent, so
   *  the widget is asked for a new one and the button held until it comes. */
  function sent(email, sentFields) {
    if (!sentFields) return;
    spent = {
      token: sentFields.token,
      reason: sentFields.reason ?? "",
      email: addressKey(email),
      uses: 1,
      at: sentFields.token ? tokenAt : now(),
    };
    if (!sentFields.token || !el || widget === null) return;
    begin();
    try {
      api.reset(widget);
    } catch {
      // The widget is gone: say so rather than hold for nothing.
      return stop("no-widget");
    }
    changed();
  }

  /** "Send another email" to the same address: the last send's fields
   *  again, inside the relay's five minutes and three sends; null when
   *  a new token is needed (the form, with its widget). */
  function reuse(email) {
    if (
      !spent ||
      spent.email !== addressKey(email) ||
      spent.uses >= MAX_USES ||
      now() - spent.at >= REUSE_MS ||
      (!spent.token && hold())
    )
      return null;
    spent.uses += 1;
    return spent.token
      ? { token: spent.token, waitedMs: 0 }
      : { token: "", waitedMs: 0, reason: spent.reason };
  }

  /** The mode moved (it can arrive after the form is drawn). */
  function follow(next) {
    hold = next;
    changed();
  }

  return { attach, view, fields, sent, reuse, follow, dispose: detach };
}

/**
 * The form's half. `mode` is the server's (`/api/me` features.turnstile):
 * "observe", "enforce", "off", or undefined while unknown (held as
 * enforce). `slot` is the ref for the element the widget draws into;
 * `free`, `note` and `slotOn` are what the form shows; `fields`, `sent`
 * and `reuse` as makeTurnstile's. In `off` there is no widget, the button
 * is free and a send carries no Turnstile fields.
 */
export function useTurnstile(mode) {
  const off = mode === "off";
  const [, setTick] = useState(0);
  const [ts] = useState(() =>
    makeTurnstile({
      hold: () => mode !== "observe",
      onChange: () => setTick((n) => n + 1),
    }),
  );
  // The mode can arrive or move after the form is drawn: the button
  // follows it.
  useEffect(() => {
    ts.follow(() => mode !== "observe");
  }, [ts, mode]);
  useEffect(() => () => ts.dispose(), [ts]);
  if (off)
    return {
      off,
      slot: () => {},
      free: true,
      note: null,
      slotOn: false,
      fields: () => null,
      sent: () => {},
      reuse: () => null,
    };
  return {
    off,
    slot: ts.attach,
    ...ts.view(),
    fields: ts.fields,
    sent: ts.sent,
    reuse: ts.reuse,
  };
}

/** For tests: forget the page's script. */
export function resetTurnstileScript() {
  loading = null;
}
