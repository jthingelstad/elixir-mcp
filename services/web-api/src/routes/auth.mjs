import {
  authLog,
  emailRef,
  emailHash,
  publicLoginAccount,
  startMagicLogin,
  redeemMagicToken,
  verifyMagicCode,
  revokeSession,
  checkRateLimit,
  createMagicToken,
  sha256hex,
  offerHandoff,
  holdsPollId,
  confirmHandoff,
  takeHandoff,
  sessionSeenFrom,
  listSessions,
  revokeAccountSessions,
  signinMailLimit,
  newAddressMailAllowed,
  wrongCodesUsedUp,
  countWrongCode,
  signinAddress,
  viewerIp,
  accountZone,
  turnstileAtDoor,
  TURNSTILE_REFUSED_MESSAGE,
} from "@elixir-mcp/auth";
import { normalizeTag } from "@elixir-mcp/contracts";

import { json, sessionCookie } from "../http.mjs";

export function authRoutes({
  resolveAccount,
  mintSessionResponse,
  sendLoginEmail,
}) {
  return {
    "POST /api/auth": async (db, event, body) => {
      if (
        body.newsletter_opt_in !== undefined &&
        typeof body.newsletter_opt_in !== "boolean"
      )
        return json(400, { error: "bad_request" });
      // The signup form's 13-or-older question (0240, #763): true, or
      // absent on plain sign-in. A "no" is refused here, before anything
      // is counted, logged or kept: no address, no row, no mail. The page
      // never sends one; this holds the line for any other caller.
      if (body.age_13 !== undefined && typeof body.age_13 !== "boolean")
        return json(400, { error: "bad_request" });
      if (body.age_13 === false)
        return json(403, {
          error: "under_13",
          message: "Elixir accounts are for people 13 or older.",
        });
      const email = signinAddress(body.email);
      if (!email) return json(400, { error: "bad_request" });
      // The signup form's optional player tag, normalized here by the one
      // normalizer (golden rule 4): a malformed one is refused before any
      // mail, an empty one is no tag. It is only frozen with the request;
      // nothing is claimed or read until the address is proved.
      let playerTag = null;
      if (body.player_tag !== undefined && body.player_tag !== null) {
        if (typeof body.player_tag !== "string")
          return json(400, { error: "bad_request" });
        if (body.player_tag.trim()) {
          try {
            playerTag = normalizeTag(body.player_tag);
          } catch {
            return json(400, { error: "invalid_tag" });
          }
        }
      }
      // Turnstile (2026-10-14): the token rides the login message to the
      // relay, which asks Cloudflare (this door has no internet). Only a
      // missing token under enforce is refused here, before either
      // ceiling counts it, so a bot cannot spend a person's hour.
      const turnstile = turnstileAtDoor(body, "web");
      if (turnstile.refuse) {
        authLog("turnstile_refused", {
          email: emailRef(emailHash(email)),
          door: "web",
          ...turnstile.log,
        });
        return json(403, {
          error: "turnstile_failed",
          message: TURNSTILE_REFUSED_MESSAGE,
        });
      }
      // The one sign-in standard's limits, shared with the OAuth door
      // (auth rate-limit.mjs).
      const limit = await signinMailLimit(db, { email, ip: viewerIp(event) });
      // The handoff secret (0083): minted for EVERY request, stored only
      // when a row is, so the answer's shape cannot say whether one was.
      const pollId = createMagicToken();
      if (limit) {
        // Said plainly. The counter runs for any address, approved or
        // not, so this is not an oracle; what it used to be was a person
        // sending a sixth email and waiting for mail that never came,
        // with the page insisting one was on its way.
        authLog("signin_mail_limited", {
          email: emailRef(emailHash(email)),
          by: limit,
          ...turnstile.log,
        });
        return json(200, {
          ok: true,
          limited: true,
          poll_id: pollId,
          message:
            "That is the limit on sign-in emails for now. The most recent one still works for fifteen minutes; after an hour you can ask for another.",
        });
      }
      if (email.includes("@")) {
        const account = await publicLoginAccount(db, emailHash(email));
        if (
          account &&
          !account.account_id &&
          !(await newAddressMailAllowed(db))
        ) {
          // Past the ceiling on addresses with no account, nothing goes and
          // the answer is the usual one: a refusal here would say which
          // addresses have an account. The line is how we hear of it.
          authLog("signin_new_address_ceiling", {
            email: emailRef(emailHash(email)),
            door: "web",
          });
        } else if (account) {
          // Record the address on the way past. Accounts that predate us
          // keeping it fill in the first time their holder signs in,
          // rather than staying unreachable forever. The hash still
          // decided which account this is.
          if (account.account_id)
            await db.query(
              `update account set email = $2
             where account_id = $1 and email is distinct from $2`,
              [account.account_id, email.toLowerCase()],
            );
          authLog("signin_code_issued", {
            email: emailRef(emailHash(email)),
            ...turnstile.log,
          });
          const seen = sessionSeenFrom(event);
          const { token, code } = await startMagicLogin(db, {
            emailHash: emailHash(email),
            purpose: "web",
            context: {
              signup_email: email.toLowerCase(),
              signup_news: body.newsletter_opt_in !== false,
              // The asking browser's zone, frozen with the request like
              // the news choice: a new account opens on it wherever the
              // link is redeemed (Jamie, 2026-10-08). Profile's check;
              // a zone it refuses is dropped, never an error.
              signup_zone:
                typeof body.timezone === "string"
                  ? (accountZone(body.timezone) ?? null)
                  : null,
              // Applied by the insert only, like the two above: a new
              // account starts tracking it after proof (onboardAccount).
              signup_player_tag: playerTag,
              // When the person said they are 13 or older; without it
              // the proof signs in an existing account and opens none.
              signup_age_attested_at:
                body.age_13 === true ? new Date().toISOString() : null,
            },
            pollId,
            // What the question on the link's screen names about this
            // one. Not its address: since the same-address shortcut went
            // (2026-11-23) nothing compares it, so it is not kept.
            startedFrom: {
              client: seen.client,
              country: seen.country,
              at: new Date().toISOString(),
            },
          });
          await sendLoginEmail({
            email,
            code,
            token,
            ipAddress: viewerIp(event),
            purpose: "web",
            turnstile: turnstile.carry,
            // Existing accounts keep their saved choice. A new account's
            // checkbox is applied only after proof, on the welcome send.
            newsletter:
              account.status === "approved" &&
              account.newsletter_opt_in === true,
          });
        }
      }
      return json(200, {
        ok: true,
        poll_id: pollId,
        message:
          "Check your email for a sign-in link or code. Verifying it opens your account if you are new.",
      });
    },

    "POST /api/auth/redeem": async (db, event, body) => {
      const row = await redeemMagicToken(db, body.token, { purpose: "web" });
      if (!row || row.purpose !== "web")
        return json(400, { error: "invalid_or_expired" });
      const minted = await mintSessionResponse(db, row.email_hash, {
        event,
        verifiedEmail: row.context?.signup_email,
        verifiedNewsletter: row.context?.signup_news !== false,
        verifiedZone: row.context?.signup_zone ?? null,
        verifiedPlayerTag: row.context?.signup_player_tag ?? null,
        verifiedAgeAt: row.context?.signup_age_attested_at ?? null,
      });
      if (minted.statusCode !== 200) return minted;
      // The screen that asked may be a different one (0083), and this
      // screen is asked first (2026-11-23): only its Allow hands the
      // session over. Until then a same-address link handed it over at
      // once, so anyone on the same network who knew the address could
      // start a sign-in and be signed in when its owner tapped the link.
      // A browser that presents the request's own poll id IS the screen
      // that asked (the link opened in another tab), so it is not asked.
      let extra = {};
      if (row.poll_id_hash) {
        const started = row.started_from ?? {};
        const sameScreen = holdsPollId(row, body.poll_id);
        const confirm = await offerHandoff(db, {
          tokenHash: row.token_hash,
          sameScreen,
        });
        extra = sameScreen
          ? { handoff: { state: "done" } }
          : {
              handoff: {
                state: "confirm",
                confirm,
                started: {
                  at: started.at ?? null,
                  country: started.country ?? null,
                  client: started.client ?? null,
                },
              },
            };
      }
      // The minted answer's own fields (a new account's landing) ride
      // along with the handoff.
      return {
        ...minted,
        body: JSON.stringify({ ...JSON.parse(minted.body), ...extra }),
      };
    },

    // The redeeming screen said yes: the screen that asked may collect.
    // Signed in here already (the redeem minted it), and the secret is
    // bound to that account, so a confirm from anyone else is a no-op.
    "POST /api/auth/handoff": async (db, event, body) => {
      const account = await resolveAccount(db, event, {
        requireContractHeader: true,
      });
      if (!account) return json(401, { error: "unauthorized" });
      const ok = await confirmHandoff(db, {
        confirm: body.confirm,
        emailHash: account.emailHash,
      });
      return json(ok ? 200 : 400, ok ? { ok: true } : { error: "no_handoff" });
    },

    // The screen that asked, waiting. Answers { ready: false } until the
    // link has been opened and allowed; then mints THIS screen's session
    // and answers as a sign-in does. One collection per row.
    "POST /api/auth/poll": async (db, event, body) => {
      // Keyed on the viewer's own address (sourceIp is an edge node,
      // shared): a screen asking every four seconds for the link's
      // fifteen minutes is 225 asks, and the ceilings sit above that.
      const from = viewerIp(event) ?? "unknown";
      const okIp = await checkRateLimit(db, {
        bucket: `poll#${from}`,
        max: 900,
      });
      const okId = await checkRateLimit(db, {
        bucket: `poll#${sha256hex(String(body.poll_id ?? ""))}`,
        max: 300,
      });
      if (!okIp || !okId) return json(429, { error: "rate_limited" });
      const hash = await takeHandoff(db, body.poll_id);
      if (!hash) return json(200, { ready: false });
      return mintSessionResponse(db, hash, { event, extra: { ready: true } });
    },

    // The Profile page's device list (0083): every session that could
    // still act as this account, this one marked.
    "GET /api/me/sessions": async (db, event) => {
      const account = await resolveAccount(db, event);
      if (!account) return json(401, { error: "unauthorized" });
      const rows = await listSessions(db, account.accountId);
      return json(200, {
        sessions: rows.map((r) => ({
          id: r.session_id,
          current: r.session_id === account.sessionId,
          client: r.client,
          from: r.last_seen_from,
          country: r.last_seen_country,
          created_at: r.created_at,
          last_seen_at: r.last_seen_at,
          expires_at: r.sliding_expires_at,
        })),
      });
    },

    // One device, or everywhere else. Signing out THIS one is the sign-out
    // button; revoking it from here would answer a page it can no longer
    // render. Both are scoped to the account, so a foreign id does nothing.
    "POST /api/me/sessions/revoke": async (db, event, body) => {
      const account = await resolveAccount(db, event, {
        requireContractHeader: true,
      });
      if (!account) return json(401, { error: "unauthorized" });
      const everywhere = body.everywhere === true;
      const sessionId = everywhere ? null : String(body.session_id ?? "");
      if (!everywhere && (!sessionId || sessionId === account.sessionId))
        return json(400, { error: "bad_request" });
      const revoked = await revokeAccountSessions(db, account.accountId, {
        sessionId,
        except: account.sessionId,
      });
      authLog(everywhere ? "sessions_revoked_everywhere" : "session_revoked", {
        email: emailRef(account.emailHash),
        revoked,
      });
      return json(200, { ok: true, revoked });
    },

    "POST /api/auth/code": async (db, event, body) => {
      const hash = emailHash(String(body.email ?? ""));
      const guess = { emailHash: hash, ip: viewerIp(event) };
      // The day's wrong codes for this address, shared with the OAuth
      // door and read before the code is looked at, so a refused try
      // spends none of the code's own and counts for nothing.
      if (await wrongCodesUsedUp(db, guess)) {
        authLog("signin_code_rejected", {
          email: emailRef(hash),
          reason: "too_many_tries",
        });
        return json(400, {
          error: "invalid_or_expired",
          reason: "too_many_tries",
        });
      }
      // Scoped to this flow: a pending OAuth authorization is not ours to
      // consume, and its attempts are not ours to spend.
      const result = await verifyMagicCode(db, {
        emailHash: hash,
        code: body.code,
        purpose: "web",
      });
      if (!result.ok) {
        // `attempts` comes only with a code that was compared.
        if (result.attempts) await countWrongCode(db, guess);
        authLog("signin_code_rejected", {
          email: emailRef(hash),
          reason: result.reason,
          attempts: result.attempts,
        });
        return json(400, {
          error: "invalid_or_expired",
          reason: result.reason,
        });
      }
      authLog("signin_code_accepted", { email: emailRef(hash) });
      return mintSessionResponse(db, hash, {
        event,
        verifiedEmail: result.row.context?.signup_email,
        verifiedNewsletter: result.row.context?.signup_news !== false,
        verifiedZone: result.row.context?.signup_zone ?? null,
        verifiedPlayerTag: result.row.context?.signup_player_tag ?? null,
        verifiedAgeAt: result.row.context?.signup_age_attested_at ?? null,
      });
    },

    "POST /api/session/signout": async (db, event) => {
      const account = await resolveAccount(db, event, {
        requireContractHeader: true,
      });
      if (account) await revokeSession(db, account.sessionId);
      return json(200, { ok: true }, { "set-cookie": sessionCookie("", 0) });
    },
  };
}
