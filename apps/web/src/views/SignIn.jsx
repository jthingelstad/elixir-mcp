import { Icon, browserZone, clockAt, writeErrorText } from "@elixir-mcp/ui";
import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { consumeLoginToken } from "../url-hygiene.js";
import { TURNSTILE_REFUSED, useTurnstile } from "../turnstile.js";
import { discordOutcome, discordStartHref } from "../discord.js";

/** One email door for sign-in and public member signup. Email verification
 * opens a new account; collector admission and recording quotas are separate.
 * Link/code redemption and the cross-device confirmation remain single-use. */
// A form draft, never an account preference. Keep an unchecked choice through
// an interrupted request/reload; the server freezes it in each emailed proof.
const PRODUCT_NEWS_DRAFT = "elixir.signup_product_news";
// A proof for an address with no account, from plain sign-in, which does
// not ask the 13-or-older question (#763): the signup form asks it, and a
// new email follows.
const AGE_NOTICE =
  "There’s no Elixir account for that address yet. To create one, answer the question below and we’ll send a new email.";

/** The words under the widget (turnstile.js, 2026-12-02): quiet while it
 *  works or asks, and an error's look when the button is held for good. */
function TurnstileNote({ note }) {
  if (!note) return null;
  return note.kind === "stop" ? (
    <p className="field-error" role="alert">
      {note.text}
    </p>
  ) : (
    <p className="footnote mt-2 mb-3" role="status">
      {note.text}
    </p>
  );
}
/** `newAccount` is the server's word that this proof opened the account
 *  ({ player_tag } or null otherwise): App lands a new person on it. */
/** The poll id of the sign-in this browser asked for, kept for the
 *  link's fifteen minutes so a link opened in another tab of this same
 *  browser can show it is the screen that asked, and is not asked
 *  "sign in the other screen too?" about itself. */
const ASKED_POLL = "elixir:signin-asked";
const ASKED_POLL_MS = 15 * 60 * 1000;

function rememberAskedPoll(pollId) {
  try {
    if (pollId)
      window.localStorage.setItem(
        ASKED_POLL,
        JSON.stringify({ id: pollId, at: Date.now() }),
      );
  } catch {
    // Storage is optional; without it the link's screen is asked.
  }
}

function askedPoll() {
  try {
    const kept = JSON.parse(window.localStorage.getItem(ASKED_POLL) ?? "null");
    return kept?.id && Date.now() - kept.at < ASKED_POLL_MS ? kept.id : null;
  } catch {
    return null;
  }
}

function finishSignIn(onAuthed, newAccount = null) {
  try {
    window.localStorage.removeItem(ASKED_POLL);
  } catch {
    // Storage is optional.
  }
  try {
    window.sessionStorage.removeItem(PRODUCT_NEWS_DRAFT);
  } catch {
    // Storage is optional; email proof still carries the selected choice.
  }
  return onAuthed(newAccount ?? null);
}

function Eyebrow({ icon, tone, children }) {
  return (
    <span
      style={{
        display: "flex",
        alignItems: "center",
        gap: "9px",
        color: `var(--${tone})`,
        fontSize: "13px",
        fontWeight: 600,
        marginBottom: "12px",
      }}
    >
      <Icon name={icon} size={16} />
      {children}
    </span>
  );
}

export function SignIn({
  search = typeof window === "undefined" ? "" : window.location.search,
  onAuthed,
  /** Sign-in with Discord is configured (/api/me features, #531). */
  discordLogin = false,
  /** The server's Turnstile mode (/api/me features.turnstile): "observe",
   *  "enforce" or "off"; unknown is held as enforce (turnstile.js). */
  turnstileMode,
}) {
  // What a Discord round trip that came back here says (#531).
  const fromDiscord = discordOutcome(search, "signin");
  const [email, setEmail] = useState("");
  const [productNews, setProductNews] = useState(true);
  useEffect(() => {
    try {
      setProductNews(
        window.sessionStorage.getItem(PRODUCT_NEWS_DRAFT) !== "off",
      );
    } catch {
      // Storage is optional.
    }
  }, []);
  // email | code | redeeming | expired | pending | handoff
  const [step, setStep] = useState("email");
  // Asks Cloudflare whether a person is sending the email (turnstile.js):
  // the widget is drawn with the form and the button follows it.
  const turnstile = useTurnstile(turnstileMode);
  const submitting = useRef(false);
  // The signup form: `?signup` (and the retired `?request`), or "New
  // here?" from plain sign-in. Only it asks for a player tag.
  const [creating, setCreating] = useState(
    () =>
      new URLSearchParams(search).has("signup") ||
      new URLSearchParams(search).has("request") ||
      fromDiscord?.outcome === "age",
  );
  // The signup form's "Are you 13 or older?" (VISION; #763): null until
  // answered. A "no" sends nothing and keeps nothing: the form stops here.
  const [age, setAge] = useState(null);
  // Why the form came back after a proof (AGE_NOTICE), or "".
  const [notice, setNotice] = useState("");
  const [playerTag, setPlayerTag] = useState("");
  // What the proof said about a new account, held while a cross-device
  // handoff is answered first.
  const newAccount = useRef(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // What the API said when the email was asked for: the poll id this
  // screen holds, and whether the send was refused for the hour.
  const [asked, setAsked] = useState(null);
  // A link opened here while a screen that asked may still be waiting:
  // { confirm, started } until answered.
  const [handoff, setHandoff] = useState(null);
  // The poll below must not restart every render (App hands down a fresh
  // onAuthed each time), so it reads the latest through a ref.
  const onAuthedRef = useRef(onAuthed);
  useEffect(() => {
    onAuthedRef.current = onAuthed;
  });

  // A magic link lands here as /signin#login_token=... — read from the value
  // lifted out of the URL at boot, not from the URL itself, which by now has
  // deliberately had the credential removed.
  //
  // ONCE, full stop: consumeLoginToken() gives the token to one caller.
  // This used to depend on onAuthed - a fresh arrow every render - and
  // read a memoised token, so each re-render of this page while the
  // session settled redeemed it again: four redeems in 600 ms live
  // (2026-09-13), three of them 400s on a spent token, and a 400 sets
  // "expired" - a race the navigation happened to win. A remount cannot
  // redeem twice either.
  useEffect(() => {
    const token = consumeLoginToken();
    if (!token) return;
    setStep("redeeming");
    api.redeemToken(token, askedPoll()).then((res) => {
      if (!res.ok && (res.error || res.status >= 500)) {
        setError(
          writeErrorText({
            status: res.status,
            transport: res.error,
            data: res.data,
          }),
        );
        return setStep("link_error");
      }
      if (res.data?.error === "age_attestation_required") return askAge();
      if (!res.ok)
        return setStep(
          res.data?.error === "not_approved" ? "pending" : "expired",
        );
      newAccount.current = res.data?.new_account ?? null;
      if (res.data?.handoff?.state === "confirm") {
        setHandoff(res.data.handoff);
        return setStep("handoff");
      }
      finishSignIn(onAuthedRef.current, newAccount.current);
    });
  }, []);

  // While the code step waits, ask every four seconds whether the link
  // was opened somewhere else and allowed; the link's own fifteen
  // minutes bound it. A collected handoff IS the sign-in.
  useEffect(() => {
    if (step !== "code" || !asked?.poll_id) return undefined;
    let stopped = false;
    const startedAt = Date.now();
    const timer = setInterval(async () => {
      if (stopped || Date.now() - startedAt > 15 * 60 * 1000)
        return clearInterval(timer);
      const res = await api.pollSignIn(asked.poll_id);
      if (stopped) return;
      if (res.ok && res.data?.ready) {
        clearInterval(timer);
        finishSignIn(onAuthedRef.current);
      }
    }, 4000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [step, asked]);

  /** Back to the signup form, with the question, after a proof that would
   *  have opened an account nobody said was 13 or older. */
  function askAge() {
    setCreating(true);
    setAge(null);
    setCode("");
    setError("");
    setNotice(AGE_NOTICE);
    setStep("email");
  }

  /** The email form's send: only once the widget frees the button (a
   *  press of Return while it is held sends nothing), and at once. */
  function sendEmail(e) {
    e?.preventDefault();
    if (!turnstile.free) return;
    return send(turnstile.fields(), true);
  }

  /** "Send another email": the token the last send carried, while the
   *  relay still takes it; otherwise back to the form, address kept, whose
   *  widget gives a new one. */
  function sendAgain() {
    if (submitting.current) return;
    const again = turnstile.off ? null : turnstile.reuse(email);
    if (!again && !turnstile.off) {
      setError("");
      return setStep("email");
    }
    return send(again);
  }

  /** `fresh`: the fields are the widget's own, not a reused token's. */
  async function send(fields, fresh = false) {
    if (submitting.current) return;
    // The signup form sends nothing until the question has a yes.
    if (creating && age !== "yes") return;
    submitting.current = true;
    setError("");
    setBusy(true);
    // One press, one request: the token is spent now, and the widget asked
    // for a new one, whatever the answer.
    if (fresh) turnstile.sent(email, fields);
    const res = await api.sendLoginEmail(
      email,
      productNews,
      browserZone(),
      creating ? playerTag : "",
      fields,
      creating && age === "yes",
    );
    submitting.current = false;
    setBusy(false);
    if (!res.ok) {
      setError(
        res.data?.error === "invalid_tag"
          ? "That doesn't look like a player tag. Check it, or leave it empty and add your player after signing in."
          : res.data?.error === "turnstile_failed"
            ? TURNSTILE_REFUSED
            : res.data?.error === "bad_request"
              ? "Enter a valid email address."
              : writeErrorText({
                  status: res.status,
                  transport: res.error,
                  data: res.data,
                }),
      );
      return;
    }
    setAsked(res.data);
    rememberAskedPoll(res.data?.poll_id);
    setCode("");
    setStep("code");
  }

  if (step === "redeeming")
    return (
      <div className="kit-door">
        <p className="m-0 text-ink-dim">Signing you in…</p>
      </div>
    );

  // The link's screen is asked unless it is the browser that asked for
  // the email (2026-11-23): a person meeting this
  // for the first time on a phone, from a link they may never have asked
  // for. It names only what Elixir was told about the waiting screen, and
  // No is the first and the main button.
  if (step === "handoff") {
    const started = handoff?.started ?? {};
    const facts = [
      started.at ? `Asked at ${clockAt(started.at, browserZone())}` : null,
      started.client ? `Looks like ${started.client}` : null,
      started.country ? `Connected from ${started.country}` : null,
    ].filter(Boolean);
    return (
      <div className="kit-door">
        <Eyebrow icon="circle-check" tone="ok">
          signed in here
        </Eyebrow>
        <h1 className="page__title kit-door__title">
          Sign in the other screen too?
        </h1>
        <p className="kit-door__lead">
          You&apos;re signed in on this device. This sign-in email was asked for
          on a screen that may still be waiting for it. Yes signs that screen in
          to your account too.
        </p>
        {facts.length > 0 && (
          <>
            <p className="mb-1">What Elixir knows about that screen:</p>
            <ul className="mt-0">
              {facts.map((fact) => (
                <li key={fact}>{fact}</li>
              ))}
            </ul>
          </>
        )}
        <p>
          That&apos;s all Elixir can tell. It can&apos;t see who is using it.
        </p>
        <p>
          <strong>
            Only tap Yes if you asked for this email yourself. If you
            didn&apos;t, or you&apos;re not sure, tap No.
          </strong>{" "}
          You stay signed in here either way.
        </p>
        <button
          className="btn btn--primary kit-door__go"
          disabled={busy}
          onClick={() => finishSignIn(onAuthed, newAccount.current)}
        >
          No, just this device
        </button>
        <button
          className="btn kit-door__go mt-2.5"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError("");
            const r = await api.confirmHandoff(handoff.confirm);
            setBusy(false);
            // A confirmation that did not take says so and stays here:
            // moving on would read as the other screen being signed in.
            if (!r.ok)
              return setError(
                writeErrorText({
                  status: r.status,
                  transport: r.error,
                  data: r.data,
                }),
              );
            finishSignIn(onAuthed, newAccount.current);
          }}
        >
          {busy ? "Signing it in…" : "Yes, sign in that screen too"}
        </button>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }

  if (step === "expired" || step === "link_error")
    return (
      <div className="kit-door kit-door--warn">
        <Eyebrow icon="circle-dashed" tone="warn">
          {step === "link_error" ? "sign-in interrupted" : "link expired"}
        </Eyebrow>
        <h1 className="page__title kit-door__title">
          {step === "link_error"
            ? "Sign-in did not finish"
            : "That link is expired or already used"}
        </h1>
        <p className="kit-door__lead">
          {step === "link_error"
            ? "Elixir did not confirm this sign-in. Request a new email to continue."
            : "Links are single-use, and they do not last long. Nothing is wrong with your account."}
          {step === "link_error" && <span role="alert">{error}</span>}
        </p>
        <button
          className="btn btn--primary kit-door__go"
          onClick={() => {
            setError("");
            setStep("email");
          }}
        >
          Start again
        </button>
      </div>
    );

  if (step === "pending")
    return (
      <div className="kit-door">
        <Eyebrow icon="circle-dashed" tone="accent-bright">
          account access
        </Eyebrow>
        <h1 className="page__title kit-door__title">
          Account access is unavailable
        </h1>
        <p className="kit-door__lead">
          This account cannot sign in.{" "}
          <a href="mailto:admin@poapkings.com">Contact Elixir</a> if you think
          this is a mistake. A new email request does not remove an account
          restriction.
        </p>
        <div
          style={{
            borderTop: "1px solid var(--line-soft)",
            paddingTop: "16px",
            fontSize: "13.5px",
            color: "var(--ink-body)",
          }}
        >
          Meanwhile, <a href="/data">Status and data</a> and{" "}
          <a href="/docs">the docs</a> need no account.
        </div>
      </div>
    );

  if (step === "code")
    return (
      <div className="kit-door">
        <h1 className="page__title kit-door__title">Check your email</h1>
        <p className="kit-door__lead">
          {asked?.limited ? (
            <span style={{ color: "var(--warn)" }}>{asked.message} </span>
          ) : (
            <>
              Check for a sign-in link or code at{" "}
              <span style={{ color: "var(--ink)" }}>{email}</span>.{" "}
            </>
          )}
          Click the link, or type the code here. Opening the link on another
          device may ask you to confirm this screen before signing it in too.
        </p>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (submitting.current) return;
            submitting.current = true;
            setError("");
            setBusy(true);
            const res = await api.redeemCode(email, code);
            submitting.current = false;
            setBusy(false);
            if (res.ok)
              return finishSignIn(onAuthed, res.data?.new_account ?? null);
            if (res.data?.error === "not_approved") return setStep("pending");
            if (res.data?.error === "age_attestation_required") return askAge();
            setError(
              res.status >= 500 || res.error
                ? writeErrorText({
                    status: res.status,
                    transport: res.error,
                    data: res.data,
                  })
                : res.data?.reason === "too_many_tries"
                  ? "Too many wrong codes today. Use the link in the email, or try again tomorrow."
                  : "Wrong or expired code.",
            );
          }}
        >
          <label className="field-label" htmlFor="signin-code">
            6-digit code
          </label>
          <input
            id="signin-code"
            className="mono kit-door__input kit-door__input--code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="000000"
            required
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          <button
            className="btn btn--primary kit-door__go"
            type="submit"
            disabled={busy}
          >
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
        {/* Both dead ends this page used to have. */}
        <div
          style={{
            display: "flex",
            gap: "14px",
            flexWrap: "wrap",
            marginTop: "16px",
            fontSize: "13px",
          }}
        >
          <button
            type="button"
            className="link"
            onClick={() => {
              setError("");
              setCode("");
              setStep("email");
            }}
          >
            Use a different address
          </button>
          <button type="button" className="link" onClick={sendAgain}>
            Send another email
          </button>
        </div>
        <p className="footnote mt-3.5 mb-0">
          The code allows five attempts. After that, request another email.
        </p>
      </div>
    );

  return (
    <div className="kit-door">
      <h1 className="page__title kit-door__title">
        {creating
          ? "Create your Elixir account"
          : "Sign in or create an account"}
      </h1>
      <p className="kit-door__lead">
        We’ll email you a sign-in link and a six-digit code. Use either to
        continue.
      </p>
      {fromDiscord && !notice && (
        <p className="field-error" role="alert">
          {fromDiscord.text}
        </p>
      )}
      {notice && (
        <p className="field-error" role="alert">
          {notice}
        </p>
      )}
      <form onSubmit={sendEmail}>
        <label className="field-label" htmlFor="signin-email">
          Email
        </label>
        <input
          id="signin-email"
          type="email"
          required
          autoFocus
          placeholder="you@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="kit-door__input"
        />
        {creating && (
          <>
            <label className="field-label" htmlFor="signin-player-tag">
              Your player tag (optional)
            </label>
            <input
              id="signin-player-tag"
              className="mono kit-door__input"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder="#0PJCLJYP"
              aria-describedby="signin-player-tag-hint"
              value={playerTag}
              onChange={(e) => setPlayerTag(e.target.value)}
            />
            <p id="signin-player-tag-hint" className="footnote -mt-2 mb-4">
              In Clash Royale, open your profile. Your tag starts with # and
              sits below your name. Leave it empty to add it later.
            </p>
            <fieldset className="m-0 mb-4 border-0 p-0">
              <legend className="field-label">Are you 13 or older?</legend>
              <div className="flex gap-5 text-(length:--t-panel-head) text-ink-body">
                <label className="hit flex items-center gap-2">
                  <input
                    type="radio"
                    name="signin-age"
                    value="yes"
                    required
                    checked={age === "yes"}
                    onChange={() => setAge("yes")}
                  />
                  Yes
                </label>
                <label className="hit flex items-center gap-2">
                  <input
                    type="radio"
                    name="signin-age"
                    value="no"
                    checked={age === "no"}
                    onChange={() => setAge("no")}
                  />
                  No
                </label>
              </div>
              {age === "no" ? (
                <p className="footnote mt-2 mb-0" role="status">
                  Elixir accounts are for people 13 or older, so we can’t create
                  one for you. Nothing was sent or saved.
                </p>
              ) : (
                <p className="footnote mt-2 mb-0">
                  Elixir accounts are for people 13 or older.
                </p>
              )}
            </fieldset>
          </>
        )}
        {/* The whole row is the box's tap, 44px tall (2026-11-13). */}
        <label className="mb-1 flex min-h-[44px] items-center gap-2 text-small text-ink-body">
          <input
            type="checkbox"
            className="shrink-0"
            checked={productNews}
            aria-describedby="signin-product-news-note"
            onChange={(e) => {
              const checked = e.target.checked;
              setProductNews(checked);
              try {
                window.sessionStorage.setItem(
                  PRODUCT_NEWS_DRAFT,
                  checked ? "on" : "off",
                );
              } catch {
                // A resend in this mounted form still keeps the choice.
              }
            }}
          />
          Send me Elixir product news
        </label>
        <p id="signin-product-news-note" className="footnote mb-4">
          Only counts for a new account. Sign-in and welcome emails come either
          way, and your digest has its own off switch.
        </p>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        {!turnstile.off && (
          <>
            {/* Keeps the widget's height while it draws, so the form
                doesn't jump; none once Cloudflare's script is known not
                to have come. */}
            <div
              ref={turnstile.slot}
              className={turnstile.slotOn ? "min-h-[65px]" : undefined}
            />
            <TurnstileNote note={turnstile.note} />
          </>
        )}
        <button
          className="btn btn--primary kit-door__go"
          type="submit"
          disabled={busy || (creating && age === "no") || !turnstile.free}
        >
          {busy ? "Sending…" : "Send sign-in email"}
        </button>
      </form>
      {/* On the signup form, only once the question has a yes. */}
      {discordLogin && (!creating || age === "yes") && (
        <a
          className="btn mt-3 w-full justify-center py-3 text-(length:--t-body)"
          href={discordStartHref({
            intent: "signin",
            zone: browserZone(),
            news: productNews,
            age: creating && age === "yes",
          })}
        >
          Continue with Discord
        </a>
      )}
      {/* Each thing said once (2026-11-16): the digest's off switch is in
          the product-news note above, not here as well. */}
      <p className="footnote mt-4 mb-0 text-pretty">
        {creating ? (
          "Already have an account? Then the tag here is ignored and your players stay as they are. "
        ) : (
          <>
            New here?{" "}
            <button
              type="button"
              className="link"
              onClick={() => setCreating(true)}
            >
              Create an account
            </button>
            .{" "}
          </>
        )}
        See <a href="/docs/privacy">Privacy</a>,{" "}
        <a href="/docs/email">Emails</a> and <a href="/docs/terms">Terms</a>.
      </p>
    </div>
  );
}
