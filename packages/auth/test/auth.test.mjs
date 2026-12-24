import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import {
  emailHash,
  startMagicLogin,
  redeemMagicToken,
  verifyMagicCode,
  validRedirectUri,
  MAX_CODE_ATTEMPTS,
  createSessionToken,
  verifySessionToken,
  createSession,
  resolveSession,
  revokeSession,
  checkRateLimit,
  SIGNIN_LIMITS,
  countWrongCode,
  limitAddress,
  network,
  signinMailLimit,
  wrongCodesUsedUp,
  approvedAccount,
  setAccountRole,
  currentAndPrevious,
  originAllowed,
  openVerifiedAccount,
} from "../src/index.mjs";
import {
  createScratch,
  dropScratch,
  waitUntilBlocked,
} from "../../ingest/test/helpers.mjs";

const ADMIN_URL =
  process.env.PG_ADMIN_URL ?? "postgres://otto@localhost:5432/postgres";
const NAME = `elixir_mcp_test_auth_${process.pid}`;
const URL = ADMIN_URL.replace(/\/postgres$/, `/${NAME}`);
const SECRET = "test-session-secret";

let db;
const JAMIE = emailHash("Owner.Test@example.com ");

before(async () => {
  await createScratch(NAME);
  db = new pg.Client({ connectionString: URL });
  await db.connect();
});

after(async () => {
  await db.end();
  await dropScratch(NAME);
});

test("email hashing normalizes case and whitespace", () => {
  assert.equal(JAMIE, emailHash("owner.test@example.com"));
});

/** A pending request from before signup opened. The approval era and its
 *  request form retired on 2026-11-12, but rows like this may remain, and
 *  proving the address still opens a pending member's. */
async function pendingRequest(hash, playerTag = null) {
  await db.query(
    `insert into account (email_hash, status, requested_player_tag)
     values ($1, 'requested', $2) on conflict (email_hash) do nothing`,
    [hash, playerTag],
  );
}

test("the access gate: a pending request is not approved until the address is proved", async () => {
  await pendingRequest(JAMIE, "#20JJJ2CCRU");
  assert.equal(
    await approvedAccount(db, JAMIE),
    null,
    "pending is not approved",
  );
  const opened = await openVerifiedAccount(db, {
    emailHash: JAMIE,
    email: "owner.test@example.com",
    ageAttestedAt: new Date().toISOString(),
  });
  assert.equal(
    opened.created,
    false,
    "the pending row is opened, not a new one",
  );
  assert.ok(await approvedAccount(db, JAMIE));
});

test("a verified signup writes its frozen player tag on creation only", async () => {
  const email = "signup-tag@example.com";
  const opened = await openVerifiedAccount(db, {
    emailHash: emailHash(email),
    email,
    playerTag: "#0PJCLJYP",
    ageAttestedAt: new Date().toISOString(),
  });
  assert.equal(opened.created, true);
  const tagOf = async (e) =>
    (
      await db.query(
        "select requested_player_tag from account where email_hash = $1",
        [emailHash(e)],
      )
    ).rows[0]?.requested_player_tag;
  assert.equal(await tagOf(email), "#0PJCLJYP");
  // A repeat proof of an existing account never rewrites what it asked for.
  const again = await openVerifiedAccount(db, {
    emailHash: emailHash(email),
    email,
    playerTag: "#0G82G",
  });
  assert.equal(again, null, "an approved account is not opened twice");
  assert.equal(await tagOf(email), "#0PJCLJYP");
  // A pending member opened by proof keeps the tag of its own request.
  const pending = "signup-tag-pending@example.com";
  await pendingRequest(emailHash(pending), "#0LV8");
  const promoted = await openVerifiedAccount(db, {
    emailHash: emailHash(pending),
    email: pending,
    playerTag: "#0G82G",
    ageAttestedAt: new Date().toISOString(),
  });
  assert.equal(promoted.created, false);
  assert.equal(await tagOf(pending), "#0LV8");
  // No tag at signup is no tag on the account.
  const bare = "signup-no-tag@example.com";
  await openVerifiedAccount(db, {
    emailHash: emailHash(bare),
    email: bare,
    ageAttestedAt: new Date().toISOString(),
  });
  assert.equal(await tagOf(bare), null);
});

test("no account opens without the 13-or-older attestation, and it is kept when given", async () => {
  const email = "signup-age@example.com";
  const count = async (e) =>
    (
      await db.query(
        "select count(*)::int as n from account where email_hash = $1",
        [emailHash(e)],
      )
    ).rows[0].n;
  // No attestation: refused, and nothing written.
  for (const ageAttestedAt of [undefined, null, false, "not a time"]) {
    const refused = await openVerifiedAccount(db, {
      emailHash: emailHash(email),
      email,
      ageAttestedAt,
    });
    assert.deepEqual(refused, { refused: "age_attestation_required" });
    assert.equal(await count(email), 0);
  }
  // A pending member is not opened without it either, and stays pending.
  const pending = "signup-age-pending@example.com";
  await pendingRequest(emailHash(pending));
  assert.deepEqual(
    await openVerifiedAccount(db, {
      emailHash: emailHash(pending),
      email: pending,
    }),
    { refused: "age_attestation_required" },
  );
  assert.equal(
    (
      await db.query("select status from account where email_hash = $1", [
        emailHash(pending),
      ])
    ).rows[0].status,
    "requested",
  );
  // With it: opened, and when it was given is kept with the account.
  const at = "2026-11-12T03:04:05.000Z";
  const opened = await openVerifiedAccount(db, {
    emailHash: emailHash(email),
    email,
    ageAttestedAt: at,
  });
  assert.equal(opened.created, true);
  const kept = async (e) =>
    (
      await db.query(
        "select age_attested_at from account where email_hash = $1",
        [emailHash(e)],
      )
    ).rows[0].age_attested_at;
  assert.equal((await kept(email)).toISOString(), at);
  // An account already open signs in without it, and its record stays.
  assert.equal(
    await openVerifiedAccount(db, { emailHash: emailHash(email), email }),
    null,
  );
  assert.equal(
    await openVerifiedAccount(db, {
      emailHash: emailHash(email),
      email,
      ageAttestedAt: "2026-12-01T00:00:00.000Z",
    }),
    null,
  );
  assert.equal((await kept(email)).toISOString(), at);
});

test("magic link: single-use, races lose the second redemption", async () => {
  const { token } = await startMagicLogin(db, { emailHash: JAMIE });
  const first = await redeemMagicToken(db, token);
  assert.equal(first.email_hash, JAMIE);
  assert.equal(
    await redeemMagicToken(db, token),
    null,
    "burned rows stay burned",
  );
});

test("magic code: wrong guesses count, cap locks, right code burns the shared row", async () => {
  const { token, code } = await startMagicLogin(db, { emailHash: JAMIE });
  for (let i = 0; i < 3; i += 1) {
    assert.equal(
      (await verifyMagicCode(db, { emailHash: JAMIE, code: "000000" })).ok,
      false,
    );
  }
  const ok = await verifyMagicCode(db, { emailHash: JAMIE, code });
  assert.equal(ok.ok, true);
  assert.equal(ok.row.email_hash, JAMIE);
  assert.equal(
    await redeemMagicToken(db, token),
    null,
    "code burned the same row the link uses",
  );
});

test("magic code: attempt cap is enforced before comparison", async () => {
  const { code } = await startMagicLogin(db, { emailHash: JAMIE });
  for (let i = 0; i < MAX_CODE_ATTEMPTS; i += 1) {
    await verifyMagicCode(db, { emailHash: JAMIE, code: "999999" });
  }
  const capped = await verifyMagicCode(db, { emailHash: JAMIE, code });
  assert.equal(
    capped.ok,
    false,
    "even the correct code fails once the cap is hit",
  );
  assert.equal(
    capped.reason,
    "attempts_exhausted",
    "and it says so, instead of looking like a wrong code",
  );
});

test("session tokens: sign/verify round-trip, tamper and expiry rejected", () => {
  const { token } = createSessionToken({ secret: SECRET, sub: JAMIE });
  const claims = verifySessionToken({ secret: SECRET, token });
  assert.equal(claims.sub, JAMIE);
  assert.equal(verifySessionToken({ secret: "wrong", token }), null);
  const [encoded, sig] = token.split(".");
  assert.equal(
    verifySessionToken({ secret: SECRET, token: `${encoded}x.${sig}` }),
    null,
  );
  // Sliding sessions (sol-6): the TOKEN lasts to the 90-day absolute
  // cap - the DB row (checked every request) owns the 9-day sliding
  // truth. A 10-day-old token still verifies; a 91-day-old one never.
  const aged = createSessionToken({
    secret: SECRET,
    sub: JAMIE,
    now: Date.now() - 10 * 24 * 3600 * 1000,
  });
  assert.ok(
    verifySessionToken({ secret: SECRET, token: aged.token }),
    "inside the absolute cap the token holds; the DB row does the sliding",
  );
  const expired = createSessionToken({
    secret: SECRET,
    sub: JAMIE,
    now: Date.now() - 91 * 24 * 3600 * 1000,
  });
  assert.equal(
    verifySessionToken({ secret: SECRET, token: expired.token }),
    null,
  );
});

test("a session-secret rotation signs nobody out (rehearsal, #71)", async () => {
  // Before: SESSION_SECRET is the old value, nothing previous.
  const OLD = "old-session-secret";
  const NEW = "new-session-secret";
  const account = await approvedAccount(db, JAMIE);
  const before = currentAndPrevious(OLD, undefined);
  assert.deepEqual(before, [OLD]);
  const minted = await createSession(db, {
    secret: before,
    accountId: account.account_id,
    emailHash: JAMIE,
  });

  // The rotation: SESSION_SECRET_PREVIOUS takes the old value and
  // SESSION_SECRET a new one (docs/SECRETS.md).
  const during = currentAndPrevious(NEW, OLD);
  assert.deepEqual(during, [NEW, OLD]);
  const kept = await resolveSession(db, {
    secret: during,
    token: minted.token,
  });
  assert.equal(kept?.accountId, account.account_id, "still signed in");

  // A new sign-in is signed with the new secret only.
  const fresh = await createSession(db, {
    secret: during,
    accountId: account.account_id,
    emailHash: JAMIE,
  });
  assert.ok(verifySessionToken({ secret: NEW, token: fresh.token }));
  assert.equal(verifySessionToken({ secret: OLD, token: fresh.token }), null);

  // Once the previous value is dropped, a token signed with it is gone,
  // which is what a rotation after a leak wants.
  const after = currentAndPrevious(NEW, "");
  assert.deepEqual(after, [NEW]);
  assert.equal(
    await resolveSession(db, { secret: after, token: minted.token }),
    null,
  );
  assert.ok(await resolveSession(db, { secret: after, token: fresh.token }));

  // A previous value alone never turns the check on; an unchanged one is
  // not listed twice.
  assert.equal(currentAndPrevious("", OLD), null);
  assert.deepEqual(currentAndPrevious(NEW, NEW), [NEW]);
  await revokeSession(db, minted.sessionId);
  await revokeSession(db, fresh.sessionId);
});

test("the origin header: current or previous accepted, nothing else (#71)", () => {
  const withHeader = (v) => ({ headers: { "x-elixir-origin": v } });
  const both = currentAndPrevious("origin-new", "origin-old");
  assert.ok(originAllowed(withHeader("origin-new"), both));
  assert.ok(
    originAllowed(withHeader("origin-old"), both),
    "edges still sending the old one",
  );
  assert.equal(originAllowed(withHeader("origin-other"), both), false);
  assert.equal(originAllowed({ headers: {} }, both), false);
  assert.equal(
    originAllowed(
      withHeader("origin-old"),
      currentAndPrevious("origin-new", ""),
    ),
    false,
    "the old value stops working once previous is cleared",
  );
  assert.ok(originAllowed({ headers: {} }, null), "unset: the check is off");
});

test("session rows: resolve enforces the access gate and revocation", async () => {
  const account = await approvedAccount(db, JAMIE);
  const minted = await createSession(db, {
    secret: SECRET,
    accountId: account.account_id,
    emailHash: JAMIE,
  });
  const resolved = await resolveSession(db, {
    secret: SECRET,
    token: minted.token,
  });
  assert.equal(resolved.accountId, account.account_id);
  assert.equal(resolved.isOwner, false);

  await revokeSession(db, minted.sessionId);
  assert.equal(
    await resolveSession(db, { secret: SECRET, token: minted.token }),
    null,
    "sign-out revokes",
  );

  // Gate: a valid session for a non-approved account resolves to nothing.
  const minted2 = await createSession(db, {
    secret: SECRET,
    accountId: account.account_id,
    emailHash: JAMIE,
  });
  await db.query(
    `update account set status = 'disabled' where email_hash = $1`,
    [JAMIE],
  );
  assert.equal(
    await resolveSession(db, { secret: SECRET, token: minted2.token }),
    null,
    "gate on every request",
  );
  await db.query(
    `update account set status = 'approved' where email_hash = $1`,
    [JAMIE],
  );
});

test("rate limit: counts within the hourly window", async () => {
  for (let i = 0; i < 3; i += 1) {
    assert.equal(
      await checkRateLimit(db, { bucket: "ip#1.2.3.4", max: 3 }),
      true,
    );
  }
  assert.equal(
    await checkRateLimit(db, { bucket: "ip#1.2.3.4", max: 3 }),
    false,
  );
  assert.equal(
    await checkRateLimit(db, { bucket: "ip#5.6.7.8", max: 3 }),
    true,
    "buckets are independent",
  );
});

test("the sign-in standard's numbers are the ones Jamie approved (2026-12-24)", () => {
  assert.deepEqual(SIGNIN_LIMITS, {
    place: 5,
    address: 20,
    network: 20,
    newAddresses: 200,
    wrongPerPlace: 20,
    wrongPerAddress: 100,
  });
});

test("a network is an IPv4 address or an IPv6 /64; a +tag and Gmail dots are one inbox", () => {
  assert.equal(network("192.0.2.7"), "192.0.2.7");
  assert.equal(network(null), "unknown");
  assert.equal(
    network("2001:db8:0:12::9"),
    network("2001:0DB8:0000:0012:ffff:1:2:3"),
  );
  assert.notEqual(network("2001:db8:0:12::9"), network("2001:db8:0:13::9"));
  assert.equal(limitAddress("Ada+a@Example.com"), "ada@example.com");
  assert.equal(limitAddress("a.da@example.com"), "a.da@example.com");
  assert.equal(limitAddress("a.d.a+x@googlemail.com"), "ada@gmail.com");
});

test("sign-in mail: five from one network, twenty to the address, twenty from the network", async () => {
  const email = "standard@example.com";
  for (let net = 1; net <= 4; net += 1) {
    const ip = `192.0.2.${net}`;
    for (let i = 0; i < 5; i += 1)
      assert.equal(await signinMailLimit(db, { email, ip }), null);
    assert.equal(
      await signinMailLimit(db, { email: "standard+x@example.com", ip }),
      "place",
    );
  }
  assert.equal(
    await signinMailLimit(db, { email, ip: "192.0.2.5" }),
    "address",
  );
  for (let i = 0; i < 20; i += 1)
    assert.equal(
      await signinMailLimit(db, {
        email: `n${i}@example.com`,
        ip: `2001:db8:0:7::${i}`,
      }),
      null,
    );
  assert.equal(
    await signinMailLimit(db, {
      email: "n20@example.com",
      ip: "2001:db8:0:7::ffff",
    }),
    "network",
  );
});

test("wrong codes: twenty a day from one network, a hundred in all, and a new day starts over", async () => {
  const hash = emailHash("guessed@example.com");
  const now = Date.now();
  const at = (net) => ({ emailHash: hash, ip: `198.51.100.${net}`, now });
  for (let net = 1; net <= 5; net += 1) {
    assert.equal(await wrongCodesUsedUp(db, at(net)), false);
    for (let i = 0; i < 20; i += 1) await countWrongCode(db, at(net));
    assert.equal(await wrongCodesUsedUp(db, at(net)), true);
  }
  assert.equal(await wrongCodesUsedUp(db, at(6)), true, "a hundred in all");
  assert.equal(
    await wrongCodesUsedUp(db, { ...at(1), now: now + 24 * 3600 * 1000 }),
    false,
  );
});

test("rate limit: asks that truly overlap each take their own count (#972)", async () => {
  // Every door's sign-in mail ceiling is this counter. The overlap is
  // forced, not timed: one transaction holds the bucket's row, the
  // contenders queue on its lock (seen in pg_locks), and only
  // then is it released. A check-then-write counter lets every contender
  // read the same count here; the one-statement upsert cannot.
  const bucket = "auth#race-972";
  const now = Date.now();
  const max = 3;
  const contenders = 5;
  const holder = new pg.Client({ connectionString: URL });
  const clients = Array.from(
    { length: contenders },
    () => new pg.Client({ connectionString: URL }),
  );
  await Promise.all([holder, ...clients].map((c) => c.connect()));
  try {
    await holder.query("begin");
    assert.equal(await checkRateLimit(holder, { bucket, max, now }), true);
    const pids = (
      await Promise.all(clients.map((c) => c.query("select pg_backend_pid()")))
    ).map((r) => r.rows[0].pg_backend_pid);
    const answers = Promise.all(
      clients.map((c) => checkRateLimit(c, { bucket, max, now })),
    );
    await waitUntilBlocked(db, { pids }, { count: contenders });
    await holder.query("commit");
    const allowed = await answers;
    assert.equal(allowed.filter(Boolean).length, max - 1);
    assert.equal(allowed.filter((ok) => !ok).length, contenders - (max - 1));
    const {
      rows: [row],
    } = await db.query("select count from rate_limit where bucket = $1", [
      bucket,
    ]);
    assert.equal(row.count, contenders + 1);
  } finally {
    await Promise.all([holder, ...clients].map((c) => c.end()));
  }
});

// --------------------------------------------------------------- #29
test("a role change cannot ride authorization that went stale mid-flight", async () => {
  const TARGET = emailHash("race-target@example.com");
  const {
    rows: [target],
  } = await db.query(
    `insert into account (email_hash, status, role) values ($1, 'approved', 'member')
     returning account_id`,
    [TARGET],
  );

  // The ordinary case still works: an admin may grant a member Partner.
  // Leader and Family are earned, never granted (#530).
  assert.deepEqual(
    await setAccountRole(db, {
      accountId: target.account_id,
      role: "leader",
      actorRole: "admin",
    }),
    { refused: "not_entitled" },
  );
  const moved = await setAccountRole(db, {
    accountId: target.account_id,
    role: "partner",
    actorRole: "admin",
  });
  assert.equal(moved.role, "partner");

  // THE RACE. A second connection promotes the target to admin and
  // holds the row lock open. Our role change arrives while that is
  // uncommitted, so it blocks on the lock rather than reading a stale
  // role — this is exactly the window the old select-then-update had.
  const other = new pg.Client({ connectionString: URL });
  await other.connect();
  try {
    await other.query("begin");
    await other.query(
      `update account set role = 'admin' where account_id = $1`,
      [target.account_id],
    );

    const {
      rows: [{ pid: promoter }],
    } = await other.query("select pg_backend_pid() as pid");
    const inFlight = setAccountRole(db, {
      accountId: target.account_id,
      role: "member",
      actorRole: "admin",
    });
    // It reaches the lock before the promotion commits: observed from the
    // promoter's own connection (pg_locks is live inside a transaction).
    await waitUntilBlocked(other, { blockedBy: promoter });
    await other.query("commit");

    const result = await inFlight;
    assert.deepEqual(
      result,
      { refused: "not_entitled" },
      "the target became an admin; an admin may not demote one",
    );
  } finally {
    await other.end();
  }

  // And the row is what the promotion made it, not what the stale
  // authorization would have written.
  const { rows } = await db.query(
    `select role from account where account_id = $1`,
    [target.account_id],
  );
  assert.equal(rows[0].role, "admin", "no stale write landed");

  // The owner outranks admin and may still move that account.
  const byOwner = await setAccountRole(db, {
    accountId: target.account_id,
    role: "partner",
    actorRole: "owner",
  });
  assert.equal(byOwner.role, "partner");
});

test("the owner account is untouchable, and owner is never granted", async () => {
  const OWNER_HASH = emailHash("role-owner@example.com");
  const {
    rows: [owner],
  } = await db.query(
    `insert into account (email_hash, status, role, is_owner)
     values ($1, 'approved', 'owner', true) returning account_id`,
    [OWNER_HASH],
  );
  assert.deepEqual(
    await setAccountRole(db, {
      accountId: owner.account_id,
      role: "member",
      actorRole: "owner",
    }),
    { refused: "owner_protected" },
    "not even the owner demotes the owner - availability outranks it",
  );
  assert.deepEqual(
    await setAccountRole(db, {
      accountId: owner.account_id,
      role: "member",
      actorRole: "admin",
    }),
    { refused: "owner_protected" },
    "and an admin certainly does not",
  );

  const TARGET = emailHash("never-owner@example.com");
  const {
    rows: [t],
  } = await db.query(
    `insert into account (email_hash, status, role) values ($1, 'approved', 'member')
     returning account_id`,
    [TARGET],
  );
  assert.deepEqual(
    await setAccountRole(db, {
      accountId: t.account_id,
      role: "owner",
      actorRole: "owner",
    }),
    { refused: "bad_role" },
    "exactly one owner, never assigned by API",
  );
  assert.deepEqual(
    await setAccountRole(db, {
      accountId: t.account_id,
      role: "admin",
      actorRole: "admin",
    }),
    { refused: "not_entitled" },
    "an admin cannot mint another admin",
  );
  assert.equal(
    await setAccountRole(db, {
      accountId: "00000000-0000-0000-0000-000000000000",
      role: "member",
      actorRole: "owner",
    }),
    null,
    "no such account is null, not a refusal",
  );
});

/**
 * The two flows share one table, and used to share one "newest row wins"
 * selector.
 *
 * Reported 2026-09-09: an OAuth code rejected repeatedly, with the newest code
 * every time. Signing in to the console while a Claude authorization was open
 * made the console's code the newest row, after which the correct OAuth code
 * could never be redeemed — and every wrong-flow attempt spent one of the
 * OAuth row's five attempts, so five sign-ins could lock out an authorization
 * nobody had touched.
 */
test("magic code: the website and OAuth flows cannot consume each other", async () => {
  const oauth = await startMagicLogin(db, {
    emailHash: JAMIE,
    purpose: "oauth",
    context: { client_id: "c" },
  });
  // Issued AFTER the OAuth code: this is the row that used to win.
  const web = await startMagicLogin(db, { emailHash: JAMIE, purpose: "web" });

  const wrongFlow = await verifyMagicCode(db, {
    emailHash: JAMIE,
    code: web.code,
    purpose: "oauth",
  });
  assert.equal(wrongFlow.ok, false);
  assert.equal(wrongFlow.reason, "wrong_flow", "and it can say which flow");

  // The correct OAuth code still works, despite a newer code existing and
  // despite the failed attempt above.
  const good = await verifyMagicCode(db, {
    emailHash: JAMIE,
    code: oauth.code,
    purpose: "oauth",
  });
  assert.equal(good.ok, true, good.reason);
  assert.equal(good.row.purpose, "oauth");

  // And the website's own code is untouched by any of it.
  const signin = await verifyMagicCode(db, {
    emailHash: JAMIE,
    code: web.code,
    purpose: "web",
  });
  assert.equal(signin.ok, true, signin.reason);
});

test("magic code: an older code of the same flow is named, not merely refused", async () => {
  const first = await startMagicLogin(db, { emailHash: JAMIE, purpose: "web" });
  await startMagicLogin(db, { emailHash: JAMIE, purpose: "web" });
  const stale = await verifyMagicCode(db, {
    emailHash: JAMIE,
    code: first.code,
    purpose: "web",
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, "superseded");
});

test("magic code: a used code says so rather than reading as wrong", async () => {
  const { code } = await startMagicLogin(db, {
    emailHash: JAMIE,
    purpose: "web",
  });
  assert.equal(
    (await verifyMagicCode(db, { emailHash: JAMIE, code, purpose: "web" })).ok,
    true,
  );
  const again = await verifyMagicCode(db, {
    emailHash: JAMIE,
    code,
    purpose: "web",
  });
  assert.equal(again.ok, false);
  assert.equal(again.reason, "already_used");
});

test("redirect URIs: https anywhere, http only on a loopback", () => {
  assert.equal(
    validRedirectUri("https://claude.ai/api/mcp/auth_callback"),
    "https://claude.ai/api/mcp/auth_callback",
  );
  // All three loopback spellings a local client may pick (RFC 8252 §7.3).
  for (const uri of [
    "http://localhost:8765/callback",
    "http://127.0.0.1:8765/callback",
    "http://[::1]:8765/callback",
  ]) {
    assert.equal(validRedirectUri(uri), uri, uri);
  }
  // Plain http anywhere else, and anything carrying credentials or a
  // fragment, is not a redirect target.
  for (const bad of [
    "http://example.com/cb",
    "http://localhost.evil.com/cb",
    "https://claude.ai/cb#fragment",
    "https://user:pw@claude.ai/cb",
    "not a url",
  ]) {
    assert.equal(validRedirectUri(bad), "", bad);
  }
});
