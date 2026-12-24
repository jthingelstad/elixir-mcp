/**
 * The OAuth door opens accounts (Jamie, 2026-10-12: "whatever page Drop
 * sends for login with Elixir allows someone to sign in OR create an
 * account"), exactly as the website's signup does.
 *
 * What must hold: a new address is mailed a code and gets NO account
 * until the code is proved; the proved code opens an ordinary member
 * account (the product-news box as posted, the welcome mail once) and
 * finishes the authorization; a denied address is still refused; the
 * existing-account path is unchanged; and the door carries the website's
 * guards: a malformed address mails nothing, and one caller's ceiling is
 * shared with the website's sign-in.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import vm from "node:vm";
import pg from "pg";
import {
  emailHash,
  registerClient,
  signinMailLimit,
  SIGNIN_LIMITS,
  TURNSTILE_ASKING,
  TURNSTILE_BLOCKED,
  TURNSTILE_CHECKING,
  TURNSTILE_FINAL_ERRORS,
  TURNSTILE_GIVE_UP_MS,
  TURNSTILE_STILL,
  TURNSTILE_STUCK,
  TURNSTILE_UNSUPPORTED,
} from "../../../packages/auth/src/index.mjs";
import { familyClientsOn } from "../../migrate/src/ops-family-clients.mjs";
import { makeHandler } from "../src/handler.mjs";
import {
  createScratch,
  dropScratch,
} from "../../../packages/ingest/test/helpers.mjs";

const ADMIN_URL =
  process.env.PG_ADMIN_URL ?? "postgres://otto@localhost:5432/postgres";
const NAME = `elixir_mcp_test_osignup_${process.pid}`;
const DB_URL = ADMIN_URL.replace(/\/postgres$/, `/${NAME}`);
const ISSUER = "https://elixir.poapkings.com";
const SECRET = "site-session-secret";
const REDIRECT = "https://client.example/cb";
const DROP_REDIRECT = "https://drop.poapkings.com/api/auth/callback";
const API = `${ISSUER}/api/v1`;

let db;
let handler;
let registeredId;
let dropId;
let ips = 0;
const logins = [];
const welcomes = [];

/** Each test its own caller, so one test's mail never spends another's
 *  per-caller ceiling. */
const nextIp = () => {
  ips += 1;
  return `198.51.100.${ips}`;
};

const event = ({ method = "POST", query, form, ip }) => ({
  path: "/oauth/authorize",
  method,
  queryStringParameters: query,
  headers: { "cloudfront-viewer-address": `${ip}:4444` },
  body: form ? new URLSearchParams(form).toString() : undefined,
});

const pkce = () =>
  crypto
    .createHash("sha256")
    .update(crypto.randomBytes(32).toString("base64url"))
    .digest("base64url");

const ask = ({ family = false, scope = "cr:read" } = {}) => ({
  client_id: family ? dropId : registeredId,
  redirect_uri: family ? DROP_REDIRECT : REDIRECT,
  state: "s",
  code_challenge: pkce(),
  code_challenge_method: "S256",
  scope,
  resource: API,
});

const accountOf = async (email) =>
  (
    await db.query(
      `select account_id, status, role, kind, email, newsletter_opt_in
         from account where email_hash = $1`,
      [emailHash(email)],
    )
  ).rows[0] ?? null;

/** The email step, then the code it mailed (or null when none went). */
async function emailStep(email, q, ip, extra = { product_news: "1" }) {
  const before = logins.length;
  const res = await handler(
    // The 13-or-older box is ticked unless `extra` says otherwise (#763).
    event({ form: { step: "email", email, age_13: "1", ...q, ...extra }, ip }),
  );
  return { res, mail: logins.length > before ? logins.at(-1) : null };
}

const codeStep = (email, code, q, ip) =>
  handler(event({ form: { step: "code", email, code, ...q }, ip }));

before(async () => {
  await createScratch(NAME);
  db = new pg.Client({ connectionString: DB_URL });
  await db.connect();
  handler = makeHandler({
    databaseUrl: DB_URL,
    issuer: ISSUER,
    sessionSecret: SECRET,
    sendLoginEmail: async (mail) => logins.push(mail),
    sendWelcomeEmail: async (mail) => welcomes.push(mail),
  });
  ({ clientId: registeredId } = await registerClient(db, {
    clientName: "Some MCP client",
    redirectUris: [REDIRECT],
  }));
  ({
    provisioned: { client_id: dropId },
  } = await familyClientsOn(db, {
    provision: {
      app: "drop",
      client_name: "Elixir Drop",
      redirect_uris: [DROP_REDIRECT],
    },
  }));
});

after(async () => {
  await db.end();
  await dropScratch(NAME);
});

test("the email page offers sign-in or a new account, with the news box", async () => {
  for (const family of [false, true]) {
    const res = await handler(
      event({ method: "GET", query: ask({ family }), ip: nextIp() }),
    );
    assert.equal(res.statusCode, 200);
    assert.match(res.body, /sign in to Elixir, or to create your free/);
    assert.match(
      res.body,
      /<input type="checkbox" name="product_news" value="1" checked> Send me Elixir product news/,
    );
    // The 13-or-older box, unticked until the person ticks it (#763).
    assert.match(
      res.body,
      /<input type="checkbox" name="age_13" value="1"> I am 13 or older/,
    );
    assert.doesNotMatch(res.body, /request access|approved account/i);
  }
});

test("a new address gets an account only once its code is proved, then is authorized", async () => {
  const email = "New.Person@Example.com";
  const ip = nextIp();
  const q = ask();
  const { res, mail } = await emailStep(email, q, ip);
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /creates your Elixir account if you are new/);
  assert.ok(mail, "a new address is mailed a code");
  assert.equal(mail.newsletter, false, "no saved choice to carry yet");
  assert.equal(await accountOf(email), null, "nothing is created before proof");

  // A wrong code opens nothing.
  const wrong = await codeStep(
    email,
    mail.code === "000000" ? "111111" : "000000",
    q,
    ip,
  );
  assert.equal(wrong.statusCode, 400);
  assert.equal(await accountOf(email), null, "a wrong code opens nothing");

  const done = await codeStep(email, mail.code, q, ip);
  assert.equal(done.statusCode, 303, done.body);
  const url = new URL(done.headers.location);
  assert.equal(url.origin + url.pathname, REDIRECT);
  assert.match(url.searchParams.get("code"), /^eac_/);
  assert.match(done.headers["set-cookie"], /^__Host-/, "signed in to the site");

  const account = await accountOf(email);
  assert.deepEqual(
    {
      status: account.status,
      role: account.role,
      kind: account.kind,
      email: account.email,
      newsletter_opt_in: account.newsletter_opt_in,
    },
    {
      status: "approved",
      role: "member",
      kind: "person",
      email: "new.person@example.com",
      newsletter_opt_in: true,
    },
  );
  const { rows } = await db.query(
    `select scope, resource from oauth_code where account_id = $1`,
    [account.account_id],
  );
  assert.deepEqual(rows, [{ scope: "cr:read", resource: API }]);
  assert.deepEqual(welcomes.at(-1), {
    email: "new.person@example.com",
    newsletter: true,
    ipAddress: ip,
  });

  // A duplicate submit (iOS fills and taps) repeats the answer and does
  // not welcome twice.
  const welcomed = welcomes.length;
  const again = await codeStep(email, mail.code, q, ip);
  assert.equal(again.statusCode, 303, again.body);
  assert.equal(welcomes.length, welcomed, "one welcome");
  assert.match(
    new URL(again.headers.location).searchParams.get("code"),
    /^eac_/,
    "the client is sent back with a code, as the first submit was",
  );
  // Only the first submit signs the browser in to the site.
  assert.equal(again.headers["set-cookie"], undefined, "no second session");
  const { rows: sessions } = await db.query(
    `select count(*)::int as n from session where account_id = $1`,
    [account.account_id],
  );
  assert.equal(sessions[0].n, 1, "one session for one sign-in");
});

test("a used code is repeated only for seconds, and each try spends an attempt", async () => {
  const email = "repeat-window@example.com";
  const ip = nextIp();
  const q = ask();
  const { mail } = await emailStep(email, q, ip);
  const done = await codeStep(email, mail.code, q, ip);
  assert.equal(done.statusCode, 303, done.body);
  const wrongCode = mail.code === "000000" ? "111111" : "000000";
  const attempts = async () =>
    (
      await db.query(
        `select attempts from magic_login
         where email_hash = $1 and used_at is not null
         order by used_at desc limit 1`,
        [emailHash(email)],
      )
    ).rows[0].attempts;

  // A guess after the sign-in is refused and counted like any other try.
  const before = await attempts();
  const guess = await codeStep(email, wrongCode, q, ip);
  assert.equal(guess.statusCode, 400);
  assert.equal(guess.headers?.["set-cookie"], undefined);
  assert.equal(await attempts(), before + 1, "the guess spent an attempt");

  // Once the attempts are spent, even the right code is not repeated.
  for (let i = 0; i < 6; i++) await codeStep(email, wrongCode, q, ip);
  const spent = await codeStep(email, mail.code, q, ip);
  assert.equal(spent.statusCode, 400, "no repeat once attempts are spent");

  // And after the window, a fresh used code is not repeated at all.
  const q2 = ask();
  const { mail: second } = await emailStep(email, q2, ip);
  const ok = await codeStep(email, second.code, q2, ip);
  assert.equal(ok.statusCode, 303, ok.body);
  await db.query(
    `update magic_login set used_at = used_at - interval '16 seconds'
     where email_hash = $1`,
    [emailHash(email)],
  );
  const late = await codeStep(email, second.code, q2, ip);
  assert.equal(late.statusCode, 400, "a late repeat is refused");
  assert.equal(late.headers?.["set-cookie"], undefined, "and signs nobody in");
});

test("a repeat is answered for its own sign-in when a second one finished moments later", async () => {
  const email = "two-sign-ins@example.com";
  const ip = nextIp();
  const q1 = ask();
  const { mail: first } = await emailStep(email, q1, ip);
  assert.equal((await codeStep(email, first.code, q1, ip)).statusCode, 303);
  const q2 = ask();
  const { mail: second } = await emailStep(email, q2, ip);
  assert.equal((await codeStep(email, second.code, q2, ip)).statusCode, 303);
  const attemptsOf = async (q) =>
    (
      await db.query(
        `select attempts from magic_login
         where email_hash = $1 and context->>'code_challenge' = $2`,
        [emailHash(email), q.code_challenge],
      )
    ).rows[0].attempts;
  const firstBefore = await attemptsOf(q1);
  const secondBefore = await attemptsOf(q2);

  // The first sign-in's form goes again: it is answered as it was, and the
  // try is charged to its own code, not to the later sign-in's.
  const again = await codeStep(email, first.code, q1, ip);
  assert.equal(again.statusCode, 303, again.body);
  assert.equal(again.headers["set-cookie"], undefined, "no second session");
  assert.equal(await attemptsOf(q1), firstBefore + 1);
  assert.equal(await attemptsOf(q2), secondBefore);

  // One sign-in's code is never repeated against the other's request.
  const crossed = await codeStep(email, first.code, q2, ip);
  assert.equal(crossed.statusCode, 400);
});

test("an unticked news box opens the account without product news", async () => {
  const email = "no-news@example.com";
  const ip = nextIp();
  const q = ask();
  const { mail } = await emailStep(email, q, ip, {});
  const done = await codeStep(email, mail.code, q, ip);
  assert.equal(done.statusCode, 303, done.body);
  assert.equal((await accountOf(email)).newsletter_opt_in, false);
  assert.deepEqual(welcomes.at(-1), { email, newsletter: false });
});

test("an unticked 13-or-older box opens no new account, and signs an existing one in (#763)", async () => {
  const email = "no-age-oauth@example.com";
  const ip = nextIp();
  const q = ask();
  const { mail } = await emailStep(email, q, ip, { age_13: "" });
  assert.ok(mail, "the page cannot tell a new address, so a code goes");
  const welcomed = welcomes.length;
  const refused = await codeStep(email, mail.code, q, ip);
  assert.equal(refused.statusCode, 400, refused.body);
  assert.match(refused.body, /Elixir accounts are for people 13 or older/);
  assert.equal(refused.headers?.["set-cookie"], undefined, "no session");
  assert.equal(await accountOf(email), null, "nothing opened");
  assert.equal(welcomes.length, welcomed, "no welcome");

  // Ticked, the account opens and keeps when it was said.
  const q2 = ask();
  const { mail: again } = await emailStep(email, q2, ip);
  const done = await codeStep(email, again.code, q2, ip);
  assert.equal(done.statusCode, 303, done.body);
  const { rows } = await db.query(
    "select age_attested_at from account where email = $1",
    [email],
  );
  assert.ok(rows[0].age_attested_at, "the attestation is stored");

  // An open account signs in with the box unticked.
  const q3 = ask();
  const { mail: later } = await emailStep(email, q3, ip, { age_13: "" });
  const signedIn = await codeStep(email, later.code, q3, ip);
  assert.equal(signedIn.statusCode, 303, signedIn.body);
});

test("a code proved for another request opens nothing", async () => {
  const email = "mismatch@example.com";
  const ip = nextIp();
  const { mail } = await emailStep(email, ask(), ip);
  const other = await codeStep(email, mail.code, ask(), ip);
  assert.equal(other.statusCode, 400);
  assert.match(other.body, /That didn&#39;t work|That didn't work/);
  assert.equal(await accountOf(email), null);
});

test("a new address signs in to a family app and is sent straight back", async () => {
  const email = "drop-newcomer@example.com";
  const ip = nextIp();
  const q = ask({ family: true, scope: "cr:read account:email" });
  const { res, mail } = await emailStep(email, q, ip);
  assert.match(res.body, /Elixir Drop will be able to:/);
  assert.doesNotMatch(res.body, /name="grant"/);
  assert.equal(mail.clientName, "Elixir Drop");
  const done = await codeStep(email, mail.code, q, ip);
  assert.equal(done.statusCode, 303, done.body);
  assert.equal(new URL(done.headers.location).host, "drop.poapkings.com");
  const account = await accountOf(email);
  assert.equal(account.status, "approved");
  const { rows } = await db.query(
    `select scope from oauth_code where account_id = $1`,
    [account.account_id],
  );
  assert.deepEqual(rows, [{ scope: "cr:read account:email" }]);
});

test("a pending ordinary request is opened by its proved code", async () => {
  const email = "pending-member@example.com";
  await db.query(
    `insert into account (email_hash, status, email) values ($1, 'requested', $2)`,
    [emailHash(email), email],
  );
  const ip = nextIp();
  const q = ask();
  const { mail } = await emailStep(email, q, ip);
  assert.ok(mail);
  const done = await codeStep(email, mail.code, q, ip);
  assert.equal(done.statusCode, 303, done.body);
  assert.equal((await accountOf(email)).status, "approved");
});

test("a denied address is still refused: no code, no account change", async () => {
  const email = "refused@example.com";
  await db.query(
    `insert into account (email_hash, status, email) values ($1, 'denied', $2)`,
    [emailHash(email), email],
  );
  const ip = nextIp();
  const q = ask();
  const { res, mail } = await emailStep(email, q, ip);
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /A 6-digit code is on its way/, "the same page");
  assert.equal(mail, null, "nothing sent");
  // Even holding a code (as a deny landing between the two steps leaves
  // one), the code step opens nothing and says why.
  const late = "denied-late@example.com";
  const { mail: lateMail } = await emailStep(late, q, ip);
  await db.query(
    `insert into account (email_hash, status, email) values ($1, 'denied', $2)`,
    [emailHash(late), late],
  );
  const refused = await codeStep(late, lateMail.code, q, ip);
  assert.equal(refused.statusCode, 400);
  assert.match(refused.body, /This account cannot sign in/);
  assert.equal((await accountOf(late)).status, "denied");
  assert.equal((await accountOf(email)).status, "denied");
});

test("an existing account signs in as before: its saved news choice, no welcome", async () => {
  const email = "existing@example.com";
  await db.query(
    `insert into account (email_hash, status, email, newsletter_opt_in)
     values ($1, 'approved', $2, true)`,
    [emailHash(email), email],
  );
  const before = await accountOf(email);
  const ip = nextIp();
  const q = ask();
  // The box unticked changes nothing for an account that exists.
  const { mail } = await emailStep(email, q, ip, {});
  assert.equal(mail.newsletter, true, "the saved choice rides the mail");
  assert.equal(mail.ipAddress, ip, "the viewer address rides the login");
  const welcomed = welcomes.length;
  const done = await codeStep(email, mail.code, q, ip);
  assert.equal(done.statusCode, 303, done.body);
  assert.equal(welcomes.length, welcomed, "no welcome");
  assert.deepEqual(await accountOf(email), before);
});

test("a malformed address mails nothing", async () => {
  const ip = nextIp();
  for (const email of ["not-an-address", "a@b", `${"x".repeat(250)}@e.com`]) {
    const { res, mail } = await emailStep(email, ask(), ip);
    assert.equal(res.statusCode, 400, email);
    assert.match(res.body, /That is not an email address/);
    assert.equal(mail, null, email);
  }
});

test("one caller's ceiling on sign-in mail is shared with the website's", async () => {
  const ip = nextIp();
  for (let i = 0; i < SIGNIN_LIMITS.network; i += 1) {
    const { mail } = await emailStep(`ceiling-${i}@example.com`, ask(), ip);
    assert.ok(mail, `mail ${i + 1}`);
  }
  const { res, mail } = await emailStep("ceiling-x@example.com", ask(), ip);
  assert.equal(mail, null, "past the ceiling nothing is sent");
  assert.match(res.body, /That is the limit on sign-in emails for now/);
  assert.equal(await accountOf("ceiling-x@example.com"), null);
  assert.equal(
    await signinMailLimit(db, { email: "ceiling-y@example.com", ip }),
    "network",
    "and the website's sign-in reads the same ceiling",
  );
});

test("Turnstile on the email step: the page loads Cloudflare only by its hashed script; observe carries the token, enforce refuses a missing one", async (t) => {
  const was = process.env.TURNSTILE_MODE;
  t.after(() => {
    if (was === undefined) delete process.env.TURNSTILE_MODE;
    else process.env.TURNSTILE_MODE = was;
  });
  delete process.env.TURNSTILE_MODE;

  const page = await handler(
    event({ method: "GET", query: ask(), ip: nextIp() }),
  );
  const csp = page.headers["content-security-policy"];
  // The door's own CSP still stands, with exactly one inline script (by
  // its hash) and Cloudflare's script and frame added.
  assert.match(
    csp,
    /^default-src 'none'; style-src 'unsafe-inline'; form-action https:/,
  );
  const script = /<script>([\s\S]*?)<\/script>/.exec(page.body)[1];
  const hash = crypto.createHash("sha256").update(script).digest("base64");
  assert.match(
    csp,
    new RegExp(
      `; script-src 'sha256-${hash.replace(/[+/=]/g, "\\$&")}' https://challenges\\.cloudflare\\.com; frame-src https://challenges\\.cloudflare\\.com$`,
    ),
  );
  assert.equal((page.body.match(/<script/g) ?? []).length, 1);
  assert.match(
    page.body,
    /<form method="post" action="\/oauth\/authorize" id="signin-email-form">/,
  );
  // Observe: the slot carries no hold, and the words have a place.
  assert.match(
    page.body,
    /<div id="turnstile-slot"><\/div>\s*<p id="turnstile-note" hidden><\/p>/,
  );
  // Cloudflare's script is loaded by that script as the page loads,
  // explicitly rendered and always shown (2026-12-02).
  assert.doesNotMatch(page.body, /<script src=/);
  assert.match(script, /render=explicit&onload=elixirTurnstileLoaded/);
  assert.match(script, /appearance:"always",size:"flexible"/);
  assert.match(script, /sitekey:"0x4AAAAAAFW0ZICrZblLsqht"/);
  assert.match(script, /action:"oauth-signin"/);
  // Cloudflare retries an error every two seconds; the hash above is of
  // this script.
  assert.match(script, /retry:"auto","retry-interval":2000,/);
  // Without scripts the form is as it was: hidden fields that say
  // "no-script", and a button drawn pressable.
  assert.match(
    page.body,
    /<input type="hidden" name="turnstile_token" value=""><input type="hidden" name="turnstile_reason" value="no-script"><input type="hidden" name="turnstile_wait_ms" value="">/,
  );
  assert.match(page.body, /<button>Send code<\/button>/);

  // Observe: the widget's form field rides to the relay; none still sends.
  const ip = nextIp();
  let { mail } = await emailStep("ts-oauth@example.com", ask(), ip, {
    "cf-turnstile-response": "widget-token",
  });
  assert.deepEqual(mail.turnstile, { surface: "oauth", token: "widget-token" });
  let quiet;
  ({ mail, res: quiet } = await emailStep(
    "ts-oauth-quiet@example.com",
    ask(),
    ip,
  ));
  assert.deepEqual(mail.turnstile, { surface: "oauth", token: "" });
  // Observe goes ahead: the code page, never the refusal's redirect.
  assert.equal(quiet.statusCode, 200);
  assert.equal(quiet.headers.location, undefined);
  assert.match(quiet.body, /Check your email/);
  // The form's reason and wait reach the door's log line, beside
  // token|missing, and nothing else.
  const lines = [];
  t.mock.method(console, "log", (line) => {
    try {
      lines.push(JSON.parse(line));
    } catch {
      // Not an auth line.
    }
  });
  ({ mail } = await emailStep("ts-oauth-why@example.com", ask(), ip, {
    turnstile_reason: "loading-timeout",
    turnstile_wait_ms: "5001",
  }));
  assert.deepEqual(mail.turnstile, { surface: "oauth", token: "" });
  const issued = lines.filter((l) => l.turnstile === "missing").at(-1);
  assert.deepEqual(
    [issued?.turnstile_reason, issued?.turnstile_wait_ms],
    ["loading-timeout", 5001],
  );
  t.mock.restoreAll();

  // Enforce: no token, no mail and no ceiling spent; the door sends the
  // browser to the email step's GET, which says why and keeps its
  // Turnstile, so "Reload the page" is true (2026-11-28).
  process.env.TURNSTILE_MODE = "enforce";
  const victimIp = nextIp();
  const asked = ask();
  const refusedLines = [];
  t.mock.method(console, "log", (line) => {
    try {
      const parsed = JSON.parse(line);
      if (parsed.auth === "turnstile_refused") refusedLines.push(parsed);
    } catch {
      // Not an auth line.
    }
  });
  let location = null;
  for (let i = 0; i < SIGNIN_LIMITS.network + 1; i += 1) {
    const refused = await emailStep("ts-victim@example.com", asked, victimIp, {
      product_news: "1",
      scope: `${asked.scope} `,
      unexpected: "<b>x</b>",
    });
    assert.equal(refused.res.statusCode, 303);
    assert.equal(refused.mail, null);
    assert.equal(refused.res.body, "");
    assert.equal(refused.res.headers["cache-control"], "no-store");
    location = refused.res.headers.location;
  }
  t.mock.restoreAll();
  // One turnstile_refused line per refusal, all at the POST.
  assert.equal(refusedLines.length, SIGNIN_LIMITS.network + 1);
  // The target: the validated request, rebuilt; never the address or
  // anything else the form carried.
  const target = new URL(location, ISSUER);
  assert.equal(target.origin, ISSUER);
  assert.equal(target.pathname, "/oauth/authorize");
  assert.deepEqual(Object.fromEntries(target.searchParams), {
    client_id: asked.client_id,
    redirect_uri: asked.redirect_uri,
    code_challenge: asked.code_challenge,
    code_challenge_method: "S256",
    scope: "cr:read",
    resource: API,
    state: "s",
    switch: "1",
    turnstile: "refused",
  });
  assert.doesNotMatch(
    location,
    /victim|example\.com|product_news|unexpected|age_13/,
  );
  const query = Object.fromEntries(target.searchParams);
  const sentence =
    "We couldn\u2019t confirm you\u2019re not a bot. Reload the page and try again.";
  // The GET shows the sentence above the email form, with a fresh widget
  // and the no-store headers and script hash of every email step; a
  // reload is that same GET, and the request is still alive.
  for (const visit of ["first", "reload"]) {
    const got = await handler(event({ method: "GET", query, ip: victimIp }));
    assert.equal(got.statusCode, 200, visit);
    assert.ok(got.body.includes(`<p>${sentence}</p>`), visit);
    assert.ok(
      got.body.indexOf(sentence) <
        got.body.indexOf(
          '<form method="post" action="/oauth/authorize" id="signin-email-form">',
        ),
      visit,
    );
    // Enforce draws the hold on the slot for the page's script.
    assert.match(got.body, /<div id="turnstile-slot" data-hold><\/div>/);
    assert.doesNotMatch(got.body, /ts-victim/);
    assert.equal(got.headers["cache-control"], "no-store");
    const script = got.body.match(/<script>([\s\S]*?)<\/script>/)[1];
    const hash = crypto.createHash("sha256").update(script).digest("base64");
    assert.ok(
      got.headers["content-security-policy"].includes(`'sha256-${hash}'`),
      visit,
    );
  }
  // Only "refused" selects the sentence; a crafted value shows nothing of
  // its own and nothing of ours, and skips no check.
  for (const crafted of ["<b>hi</b>", "Refused", "refused ", ""]) {
    const got = await handler(
      event({
        method: "GET",
        query: { ...query, turnstile: crafted },
        ip: victimIp,
      }),
    );
    assert.equal(got.statusCode, 200);
    assert.ok(!got.body.includes(sentence), crafted);
    assert.ok(!got.body.includes("<b>hi</b>"), crafted);
  }
  const bad = await handler(
    event({
      method: "GET",
      query: { ...query, redirect_uri: "https://evil.example/cb" },
      ip: victimIp,
    }),
  );
  assert.equal(bad.statusCode, 400);
  assert.ok(!bad.body.includes(sentence));
  ({ mail } = await emailStep("ts-victim@example.com", ask(), victimIp, {
    "cf-turnstile-response": "a-person",
  }));
  assert.deepEqual(mail?.turnstile, { surface: "oauth", token: "a-person" });
  assert.equal(
    await signinMailLimit(db, {
      email: "ts-victim@example.com",
      ip: victimIp,
    }),
    null,
    "the hour is intact",
  );
});

// The email step's page script (2026-12-02), run against a stand-in page
// and a stand-in Turnstile: the widget is always shown, the button follows
// it rather than a clock, a check that can't run is said before any
// press, and the door's mode decides whether the button then comes free.

async function emailStepScript(mode) {
  const was = process.env.TURNSTILE_MODE;
  if (mode) process.env.TURNSTILE_MODE = mode;
  else delete process.env.TURNSTILE_MODE;
  try {
    const page = await handler(
      event({ method: "GET", query: ask(), ip: nextIp() }),
    );
    return {
      body: page.body,
      script: /<script>([\s\S]*?)<\/script>/.exec(page.body)?.[1] ?? null,
      hold: /<div id="turnstile-slot" data-hold>/.test(page.body),
    };
  } finally {
    if (was === undefined) delete process.env.TURNSTILE_MODE;
    else process.env.TURNSTILE_MODE = was;
  }
}

function runEmailStep({ script, hold }) {
  let now = 1_000_000;
  let timers = [];
  let nextId = 1;
  const fields = {
    turnstile_token: { value: "" },
    turnstile_reason: { value: "no-script" },
    turnstile_wait_ms: { value: "" },
  };
  const posts = [];
  let onSubmit;
  const slotAttrs = hold ? { "data-hold": "" } : {};
  const slot = {
    attrs: slotAttrs,
    hasAttribute: (name) => name in slotAttrs,
    setAttribute: (name, value) => void (slotAttrs[name] = value),
  };
  const button = { disabled: false };
  const noteAttrs = {};
  const note = {
    attrs: noteAttrs,
    textContent: "",
    hidden: true,
    setAttribute: (name, value) => void (noteAttrs[name] = value),
  };
  const form = {
    elements: fields,
    querySelector: (selector) => (selector === "button" ? button : null),
    addEventListener: (type, listener) =>
      void (type === "submit" && (onSubmit = listener)),
    submit: () =>
      void posts.push(
        Object.fromEntries(
          Object.entries(fields).map(([k, v]) => [k, v.value]),
        ),
      ),
  };
  const tag = {};
  let options;
  const resets = [];
  const shown = [];
  const window = {
    addEventListener: (type, listener) =>
      void (type === "pageshow" && shown.push(listener)),
  };
  vm.runInNewContext(script, {
    window,
    document: {
      getElementById: (id) =>
        ({
          "signin-email-form": form,
          "turnstile-slot": slot,
          "turnstile-note": note,
        })[id] ?? null,
      createElement: () => tag,
      head: { appendChild: () => {} },
    },
    setTimeout: (run, ms) => {
      const id = nextId++;
      timers.push({ id, at: now + ms, run });
      return id;
    },
    clearTimeout: (id) => void (timers = timers.filter((t) => t.id !== id)),
    Date: { now: () => now },
  });
  return {
    posts,
    slot,
    button,
    note,
    resets,
    tag,
    options: () => options,
    load(api = true) {
      if (api)
        window.turnstile = {
          render: (_slot, given) => ((options = given), "widget-1"),
          reset: (id) => void resets.push(id),
        };
      window.elixirTurnstileLoaded();
    },
    blocked: () => tag.onerror(),
    restored: () => shown.forEach((listener) => listener({ persisted: true })),
    /** A press of the button or of Return; says whether the browser's own
     *  post was stopped. */
    press() {
      let stopped = false;
      onSubmit({ preventDefault: () => void (stopped = true) });
      return stopped;
    },
    wait(ms) {
      const until = now + ms;
      for (;;) {
        const due = timers
          .filter((t) => t.at <= until)
          .sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((t) => t !== due);
        now = due.at;
        due.run();
      }
      now = until;
    },
  };
}

test("email step: the widget is always shown and the button is held until it gives a token; no clock posts without one", async () => {
  const drawn = await emailStepScript("observe");
  assert.equal(drawn.hold, false);
  const page = runEmailStep(drawn);
  assert.equal(
    page.tag.src.endsWith("render=explicit&onload=elixirTurnstileLoaded"),
    true,
  );
  assert.equal(
    page.button.disabled,
    true,
    "held from the moment the script runs",
  );
  assert.deepEqual(
    [page.note.textContent, page.note.hidden, page.note.attrs["data-kind"]],
    [TURNSTILE_CHECKING, false, "wait"],
  );
  assert.equal(page.slot.attrs["data-turnstile"], "on");
  page.load();
  const options = page.options();
  assert.equal(options.appearance, "always");
  assert.equal(options.size, "flexible");
  assert.equal(options["response-field"], false);
  assert.ok(!options["error-callback"]("600010"), "falsy: Cloudflare retries");
  // A fresh page: no press posts while held, however long it waits.
  const fresh = runEmailStep(drawn);
  fresh.load();
  assert.ok(fresh.press());
  fresh.wait(4300);
  assert.equal(fresh.posts.length, 0);
  fresh.options().callback("a-token");
  assert.equal(fresh.button.disabled, false);
  assert.equal(fresh.note.hidden, true, "the widget says Success itself");
  fresh.wait(700);
  assert.ok(fresh.press(), "the browser's own post is always stopped");
  assert.deepEqual(fresh.posts, [
    {
      turnstile_token: "a-token",
      turnstile_reason: "",
      turnstile_wait_ms: "4300",
    },
  ]);
});

test("email step: a retryable error keeps the button held; a checkbox is asked for and never given up on", async () => {
  const drawn = await emailStepScript("observe");
  const retry = runEmailStep(drawn);
  retry.load();
  retry.options()["error-callback"]("600010");
  assert.equal(retry.button.disabled, true);
  assert.equal(retry.note.textContent, TURNSTILE_CHECKING);
  retry.wait(2500);
  retry.options().callback("after-retry");
  retry.press();
  assert.equal(retry.posts[0].turnstile_token, "after-retry");

  const box = runEmailStep(drawn);
  box.load();
  box.options()["before-interactive-callback"]();
  assert.equal(box.note.textContent, TURNSTILE_ASKING);
  box.wait(10 * TURNSTILE_GIVE_UP_MS);
  assert.equal(box.note.textContent, TURNSTILE_ASKING);
  assert.equal(box.button.disabled, true);
  box.options()["after-interactive-callback"]();
  assert.equal(box.note.textContent, TURNSTILE_CHECKING);
  box.options().callback("clicked");
  assert.equal(box.button.disabled, false);
});

test("email step: the wait ends with its token, errors cannot push its end away, and a late checkbox is asked for", async () => {
  const drawn = await emailStepScript("observe");

  const stalled = runEmailStep(drawn);
  stalled.load();
  stalled.options().callback("first");
  stalled.wait(2 * TURNSTILE_GIVE_UP_MS);
  assert.equal(stalled.button.disabled, false);
  stalled.options()["error-callback"]("600010");
  assert.equal(stalled.button.disabled, true);
  assert.equal(stalled.note.textContent, TURNSTILE_CHECKING);
  stalled.wait(TURNSTILE_GIVE_UP_MS);
  assert.equal(
    stalled.note.textContent,
    TURNSTILE_STUCK + TURNSTILE_STILL,
    "a retry that stalls after a token is said, not Checking for ever",
  );
  assert.equal(stalled.button.disabled, false);

  const failing = runEmailStep(drawn);
  failing.load();
  for (let waited = 0; waited < TURNSTILE_GIVE_UP_MS + 2000; waited += 2000) {
    failing.options()["error-callback"]("600010");
    failing.wait(2000);
  }
  assert.equal(failing.note.textContent, TURNSTILE_STUCK + TURNSTILE_STILL);

  const late = runEmailStep(drawn);
  late.load();
  late.wait(TURNSTILE_GIVE_UP_MS);
  assert.equal(late.note.textContent, TURNSTILE_STUCK + TURNSTILE_STILL);
  late.options()["before-interactive-callback"]();
  assert.equal(late.note.textContent, TURNSTILE_ASKING);
  assert.equal(late.button.disabled, true);
  late.wait(10 * TURNSTILE_GIVE_UP_MS);
  assert.equal(late.note.textContent, TURNSTILE_ASKING);
  late.options()["after-interactive-callback"]();
  late.wait(TURNSTILE_GIVE_UP_MS);
  assert.equal(late.note.textContent, TURNSTILE_STUCK + TURNSTILE_STILL);
});

test("email step, observe: a check that can't run is said before any press, and the button comes free with the reason", async () => {
  const drawn = await emailStepScript();
  assert.equal(drawn.hold, false, "observe is the default");
  const blocked = runEmailStep(drawn);
  blocked.wait(3500);
  blocked.blocked();
  assert.deepEqual(
    [
      blocked.note.textContent,
      blocked.note.attrs["data-kind"],
      blocked.note.attrs.role,
    ],
    [TURNSTILE_BLOCKED + TURNSTILE_STILL, "wait", "status"],
  );
  assert.equal(blocked.button.disabled, false, "observe refuses nobody");
  assert.equal(blocked.slot.attrs["data-turnstile"], "none");
  blocked.press();
  assert.deepEqual(blocked.posts, [
    {
      turnstile_token: "",
      turnstile_reason: "script-blocked",
      turnstile_wait_ms: "3500",
    },
  ]);

  const empty = runEmailStep(drawn);
  empty.load(false);
  assert.equal(empty.note.textContent, TURNSTILE_BLOCKED + TURNSTILE_STILL);
  empty.press();
  assert.equal(empty.posts[0].turnstile_reason, "script-empty");

  const unsupported = runEmailStep(drawn);
  unsupported.load();
  unsupported.options()["unsupported-callback"]();
  assert.equal(
    unsupported.note.textContent,
    TURNSTILE_UNSUPPORTED + TURNSTILE_STILL,
  );
  unsupported.press();
  assert.equal(unsupported.posts[0].turnstile_reason, "unsupported");

  for (const code of TURNSTILE_FINAL_ERRORS) {
    const page = runEmailStep(drawn);
    page.load();
    page.options()["error-callback"](code);
    assert.equal(
      page.note.textContent,
      TURNSTILE_STUCK + TURNSTILE_STILL,
      code,
    );
    page.press();
    assert.equal(page.posts[0].turnstile_reason, `error:${code}`);
  }

  const never = runEmailStep(drawn);
  never.wait(TURNSTILE_GIVE_UP_MS - 1);
  assert.equal(never.button.disabled, true, "not before fifteen seconds");
  never.wait(1);
  assert.equal(never.note.textContent, TURNSTILE_BLOCKED + TURNSTILE_STILL);
  never.press();
  assert.deepEqual(never.posts[0], {
    turnstile_token: "",
    turnstile_reason: "loading-timeout",
    turnstile_wait_ms: String(TURNSTILE_GIVE_UP_MS),
  });

  const quiet = runEmailStep(drawn);
  quiet.load();
  quiet.wait(TURNSTILE_GIVE_UP_MS);
  assert.equal(quiet.note.textContent, TURNSTILE_STUCK + TURNSTILE_STILL);
  quiet.options().callback("a-late-token");
  assert.equal(
    quiet.note.hidden,
    true,
    "a token that comes after all is taken",
  );
  quiet.press();
  assert.equal(quiet.posts[0].turnstile_token, "a-late-token");
  assert.equal(quiet.posts[0].turnstile_reason, "");
});

test("email step, enforce: with no token the button stays held and the page says what to do, as an error", async () => {
  const drawn = await emailStepScript("enforce");
  assert.equal(drawn.hold, true);
  const blocked = runEmailStep(drawn);
  blocked.blocked();
  assert.deepEqual(
    [
      blocked.note.textContent,
      blocked.note.attrs["data-kind"],
      blocked.note.attrs.role,
    ],
    [TURNSTILE_BLOCKED, "stop", "alert"],
  );
  assert.equal(blocked.button.disabled, true);
  assert.ok(blocked.press());
  assert.equal(blocked.posts.length, 0, "that post would only be refused");

  const stuck = runEmailStep(drawn);
  stuck.load();
  stuck.wait(TURNSTILE_GIVE_UP_MS);
  assert.equal(stuck.note.textContent, TURNSTILE_STUCK);
  assert.equal(stuck.button.disabled, true);
  stuck.options().callback("a-late-token");
  assert.equal(
    stuck.button.disabled,
    false,
    "a token that comes later frees it",
  );
  stuck.press();
  assert.equal(stuck.posts[0].turnstile_token, "a-late-token");
});

test("email step: an expired token holds the button until the refresh; one press is one post, and Back replaces the spent token", async () => {
  const drawn = await emailStepScript("observe");
  const expiring = runEmailStep(drawn);
  expiring.load();
  expiring.options().callback("a-token");
  expiring.wait(300_000);
  expiring.options()["expired-callback"]();
  assert.equal(expiring.button.disabled, true);
  assert.equal(expiring.note.textContent, TURNSTILE_CHECKING);
  expiring.options().callback("a-new-token");
  expiring.press();
  assert.equal(expiring.posts[0].turnstile_token, "a-new-token");

  const page = runEmailStep(drawn);
  page.load();
  page.options().callback("a-token");
  page.press();
  assert.ok(page.press(), "a second press is stopped");
  assert.equal(page.posts.length, 1);
  page.restored();
  assert.deepEqual(
    page.resets,
    ["widget-1"],
    "the widget is asked for a new token",
  );
  assert.equal(page.button.disabled, true, "held until it comes");
  page.press();
  assert.equal(page.posts.length, 1, "the spent token is not posted again");
  page.wait(1200);
  page.options().callback("a-new-token");
  page.press();
  assert.deepEqual(page.posts[1], {
    turnstile_token: "a-new-token",
    turnstile_reason: "",
    turnstile_wait_ms: "1200",
  });
});

test("email step, off: no widget, no script, the form as drawn", async () => {
  const drawn = await emailStepScript("off");
  assert.equal(drawn.script, null);
  assert.doesNotMatch(drawn.body, /<script|id="turnstile-|name="turnstile_/);
  assert.match(drawn.body, /<button>Send code<\/button>/);
});
