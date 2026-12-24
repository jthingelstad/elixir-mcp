/**
 * Magic login rows — one row serves BOTH the emailed link and the 6-digit
 * code (librarian's design: link-click and code-entry burn one shared
 * one-shot record). Redemption is a conditional single-use update so
 * races lose; code verification increments attempts BEFORE comparing,
 * capped, with a timing-safe compare.
 */

import {
  createMagicToken,
  createMagicCode,
  validMagicToken,
  validMagicCode,
  sha256hex,
  timingSafeEqualHex,
  MAGIC_TTL_SECONDS,
} from "./crypto.mjs";

export const MAX_CODE_ATTEMPTS = 5;

/** Create a pending login; returns the plaintext token + code for the email. */
export async function startMagicLogin(
  db,
  {
    emailHash,
    purpose = "web",
    context = null,
    ttlSeconds = MAGIC_TTL_SECONDS,
    // The cross-context handoff (0083): the secret the asking browser
    // holds, and where it asked from. Both optional; the OAuth shell
    // passes neither.
    pollId = null,
    startedFrom = null,
  },
) {
  const token = createMagicToken();
  const code = createMagicCode();
  await db.query(
    `insert into magic_login (token_hash, email_hash, code_hash, purpose, context, expires_at,
                              poll_id_hash, started_from)
     values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6), $7, $8)`,
    [
      sha256hex(token),
      emailHash,
      sha256hex(code),
      purpose,
      context ? JSON.stringify(context) : null,
      ttlSeconds,
      pollId ? sha256hex(pollId) : null,
      startedFrom ? JSON.stringify(startedFrom) : null,
    ],
  );
  return { token, code };
}

/** Link path: single-use conditional burn. Returns the row or null. */
export async function redeemMagicToken(db, token, { purpose = null } = {}) {
  const value = validMagicToken(token);
  if (!value) return null;
  const { rows } = await db.query(
    `update magic_login
     set used_at = now()
     where token_hash = $1 and used_at is null and expires_at > now()
       and ($2::text is null or purpose = $2)
     returning token_hash, email_hash, purpose, context, poll_id_hash, started_from`,
    [sha256hex(value), purpose],
  );
  return rows[0] ?? null;
}

/**
 * The cross-context handoff, three moves on the row the link burned.
 *
 * A sign-in that starts on one screen and is finished on another - the
 * desktop tab that asked, the phone mail app that opened the link - used
 * to leave the screen that asked signed out, waiting on a code that the
 * person had already spent by clicking. Drop solved this with a poll id
 * (drop.poapkings.com, /auth/poll) and the same shape is used here.
 *
 * The screen that opened the link is asked first (2026-11-23): "also
 * sign in the screen that asked?", naming what little is known of it.
 * Until then a link opened from the same address as the request handed
 * the session over at once, which let anyone on the same network who
 * knew the address be signed in by its owner's tap. Somebody who taps a
 * link they never requested is the person best placed to say no.
 *
 * One case is not asked: `sameScreen`, a redeeming browser that presents
 * the poll id itself. Only the screen that asked ever held it, so the
 * link was opened in the browser that asked (another tab) and there is
 * nobody else to hand anything to; the waiting tab collects at once.
 */
export async function offerHandoff(db, { tokenHash, sameScreen = false }) {
  if (sameScreen) {
    await db.query(
      `update magic_login
         set handoff_state = 'ready', handoff_confirm_hash = null
       where token_hash = $1 and poll_id_hash is not null and handoff_state = 'none'`,
      [tokenHash],
    );
    return null;
  }
  // The confirm secret is returned to the redeeming screen only; the
  // row keeps its hash, like every other credential here.
  const confirm = createMagicToken();
  await db.query(
    `update magic_login
       set handoff_state = 'confirm', handoff_confirm_hash = $2
     where token_hash = $1 and poll_id_hash is not null and handoff_state = 'none'`,
    [tokenHash, sha256hex(confirm)],
  );
  return confirm;
}

/**
 * Whether a redeeming browser's poll id is this row's: the proof that it
 * is the screen that asked. Compared as hashes, like every credential.
 */
export function holdsPollId(row, pollId) {
  const value = validMagicToken(pollId);
  return (
    Boolean(value && row?.poll_id_hash) && sha256hex(value) === row.poll_id_hash
  );
}

/** The redeeming screen said yes. Bound to the account that redeemed. */
export async function confirmHandoff(db, { confirm, emailHash }) {
  const value = validMagicToken(confirm);
  if (!value) return false;
  const { rowCount } = await db.query(
    `update magic_login
       set handoff_state = 'ready', handoff_confirm_hash = null
     where handoff_confirm_hash = $1 and email_hash = $2
       and handoff_state = 'confirm' and used_at > now() - make_interval(secs => $3)`,
    [sha256hex(value), emailHash, MAGIC_TTL_SECONDS],
  );
  return rowCount === 1;
}

/**
 * The asking screen collects its session: exactly once, and only within
 * the link's own lifetime of the redemption. Returns the email hash to
 * mint for, or null while there is nothing to collect.
 */
export async function takeHandoff(db, pollId) {
  const value = validMagicToken(pollId);
  if (!value) return null;
  const { rows } = await db.query(
    `update magic_login
       set handoff_state = 'taken'
     where poll_id_hash = $1 and handoff_state = 'ready'
       and used_at > now() - make_interval(secs => $2)
     returning email_hash`,
    [sha256hex(value), MAGIC_TTL_SECONDS],
  );
  return rows[0]?.email_hash ?? null;
}

/**
 * Code path: find the latest pending row for the email, count the attempt
 * BEFORE comparing (cap enforced), timing-safe compare, then burn the
 * same row the link would have burned. Returns the row or null.
 */
export async function verifyMagicCode(db, { emailHash, code, purpose = null }) {
  const value = validMagicCode(code);
  if (!value) return { ok: false, reason: "malformed" };

  // SCOPED BY PURPOSE, and that is the whole point.
  //
  // Website sign-in and OAuth consent are two flows sharing one table. This
  // used to take the newest unused row for the address whatever it was for, so
  // the two ate each other: request a Claude authorization, sign in to the
  // console, and the console's code becomes "the" row — after which the
  // correct, newest, unexpired OAuth code from your inbox can never be
  // redeemed, identically, forever. Worse, each wrong-flow attempt spent one of
  // the OTHER flow's five attempts, so five console sign-ins could lock out a
  // pending authorization without the person doing anything wrong.
  // Reported 2026-09-09 as "the code isn't being accepted" with the newest
  // code, which was true.
  const { rows } = await db.query(
    `update magic_login
     set attempts = attempts + 1
     where token_hash = (
       select token_hash from magic_login
       where email_hash = $1 and used_at is null and expires_at > now()
         and ($3::text is null or purpose = $3)
       order by created_at desc limit 1
     ) and attempts < $2
     returning token_hash, code_hash, purpose, context, attempts`,
    [emailHash, MAX_CODE_ATTEMPTS, purpose],
  );
  const pending = rows[0];
  if (!pending)
    return {
      ok: false,
      reason: await whyNothingPending(db, emailHash, purpose),
    };
  if (!timingSafeEqualHex(sha256hex(value), pending.code_hash)) {
    return {
      ok: false,
      // Naming WHICH way it was wrong is what turns "that didn't work" into a
      // sentence somebody can act on. None of these reveal anything a caller
      // did not already supply.
      reason: await classifyMismatch(db, emailHash, purpose, value),
      attempts: pending.attempts,
    };
  }
  const { rows: burned } = await db.query(
    `update magic_login set used_at = now()
     where token_hash = $1 and used_at is null
     returning email_hash, purpose, context`,
    [pending.token_hash],
  );

  return burned[0]
    ? { ok: true, row: burned[0] }
    : { ok: false, reason: "raced" };
}

/**
 * Why the selector found nothing to try. Both answers are actionable and
 * neither is an oracle: the caller already told us the address.
 */
async function whyNothingPending(db, emailHash, purpose) {
  const { rows } = await db.query(
    `select attempts from magic_login
     where email_hash = $1 and used_at is null and expires_at > now()
       and ($2::text is null or purpose = $2)
     order by created_at desc limit 1`,
    [emailHash, purpose],
  );
  if (!rows[0]) return "no_live_code";
  return rows[0].attempts >= MAX_CODE_ATTEMPTS ? "attempts_exhausted" : "raced";
}

/**
 * The newest code for this flow did not match. Did the person hand us an
 * OLDER code from the same flow, or a code from the other flow entirely?
 * Failure path only, so the extra reads cost nothing in the normal case.
 */
async function classifyMismatch(db, emailHash, purpose, value) {
  const digest = sha256hex(value);
  const { rows } = await db.query(
    `select purpose, used_at, expires_at < now() as expired
     from magic_login
     where email_hash = $1 and code_hash = $2
     order by created_at desc limit 1`,
    [emailHash, digest],
  );
  const found = rows[0];
  if (!found) return "code_mismatch";
  if (purpose && found.purpose !== purpose) return "wrong_flow";
  if (found.used_at) return "already_used";
  if (found.expired) return "expired";
  return "superseded";
}

/** How long after a code is used a second submit of it is still answered
 *  as the first was (a double-submitted form, about a second apart). */
export const REPEAT_SUBMIT_SECONDS = 15;

/**
 * A second submit of the code this flow has just used.
 *
 * It spends one of the code's attempts BEFORE comparing, exactly as
 * verifyMagicCode does, so guesses after a sign-in are counted against the
 * same limit as guesses before it. Returns the used row when the value
 * matches and an attempt was left, otherwise null. `codeChallenge` names the
 * authorization request the repeat belongs to, so a second sign-in by the
 * same address moments later neither answers for the first nor is charged
 * for its repeat.
 */
export async function verifyRepeatSubmit(
  db,
  {
    emailHash,
    code,
    purpose = null,
    codeChallenge = null,
    withinSeconds = REPEAT_SUBMIT_SECONDS,
  },
) {
  const value = validMagicCode(code);
  if (!value) return null;
  const { rows } = await db.query(
    `update magic_login
     set attempts = attempts + 1
     where token_hash = (
       select token_hash from magic_login
       where email_hash = $1 and used_at is not null
         and used_at > now() - make_interval(secs => $3)
         and ($4::text is null or purpose = $4)
         and ($5::text is null or context->>'code_challenge' = $5)
       order by used_at desc limit 1
     ) and attempts < $2
     returning code_hash, purpose, context`,
    [emailHash, MAX_CODE_ATTEMPTS, withinSeconds, purpose, codeChallenge],
  );
  const used = rows[0];
  if (!used || !timingSafeEqualHex(sha256hex(value), used.code_hash))
    return null;
  return used;
}

/**
 * A code this flow burned moments ago, found by its own value.
 *
 * Exists for double submission, which is not a hypothetical: iOS fills a
 * one-time code and the form goes twice, ~1.4s apart. The first POST succeeds
 * and redirects the browser back to the client; the second finds nothing live,
 * renders an error over the top of it, and the navigation that would have
 * completed the connection never happens. Observed 2026-09-09 08:54 and 08:55,
 * two attempts, identical shape.
 *
 * Read-only, and only for saying in the log which code a refused submit
 * presented. The repeat of a sign-in goes through verifyRepeatSubmit, which
 * counts the attempt.
 */
export async function findRecentlyUsedCode(
  db,
  { emailHash, code, purpose = null, withinSeconds = 120 },
) {
  const value = validMagicCode(code);
  if (!value) return null;
  const { rows } = await db.query(
    `select purpose, context, used_at from magic_login
     where email_hash = $1 and code_hash = $2 and used_at is not null
       and used_at > now() - make_interval(secs => $3)
       and ($4::text is null or purpose = $4)
     order by used_at desc limit 1`,
    [emailHash, sha256hex(value), withinSeconds, purpose],
  );
  return rows[0] ?? null;
}
