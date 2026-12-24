import { emailHash, normalizeEmail } from "./crypto.mjs";

/**
 * Window counter, hourly unless the caller says (librarian's pattern on Postgres). Identity for
 * unauthenticated surfaces is IP-ONLY — including User-Agent lets
 * attackers mint unlimited identities (audit finding A2, kept).
 */

export const WINDOW_SECONDS = 3600;

const DAY_SECONDS = 24 * WINDOW_SECONDS;

function windowStart(now, seconds) {
  return new Date(Math.floor(now / 1000 / seconds) * seconds * 1000);
}

export async function checkRateLimit(
  db,
  { bucket, max, now = Date.now(), windowSeconds = WINDOW_SECONDS },
) {
  const { rows } = await db.query(
    `insert into rate_limit (bucket, window_start, count) values ($1, $2, 1)
     on conflict (bucket, window_start) do update set count = rate_limit.count + 1
     returning count`,
    [bucket, windowStart(now, windowSeconds)],
  );
  return rows[0].count <= max;
}

/**
 * The one sign-in standard (Jamie, 2026-12-24), the same numbers in every
 * product that emails a code: Elixir, the thingelstad.com MCP, Thingy,
 * Release Notes and Road Sign Math. Change them everywhere or nowhere.
 * Both of Elixir's doors, the website and OAuth, count in the same
 * buckets, so a second door never doubles what one caller may do.
 */
export const SIGNIN_LIMITS = Object.freeze({
  /** Emails an hour to one address from one network. */
  place: 5,
  /** Emails an hour to one address from everywhere. */
  address: 20,
  /** Emails an hour from one network, to any address. */
  network: 20,
  /** Emails an hour, all together, to addresses with no account. */
  newAddresses: 200,
  /** Wrong codes a day for one address: one network, and everywhere. */
  wrongPerPlace: 20,
  wrongPerAddress: 100,
});

const GMAIL = new Set(["gmail.com", "googlemail.com"]);

/** The address the email limits count: without a +tag and, at Gmail,
 *  without dots, because every one of those reaches the same inbox. */
export function limitAddress(raw) {
  const email = normalizeEmail(raw);
  const at = email.lastIndexOf("@");
  const domain = GMAIL.has(email.slice(at + 1))
    ? "gmail.com"
    : email.slice(at + 1);
  const local = email.slice(0, at);
  const bare = local.split("+")[0] || local;
  return `${domain === "gmail.com" ? bare.replaceAll(".", "") || bare : bare}@${domain}`;
}

/** The network an address is on: the IPv4 address, or the IPv6 /64,
 *  written out in full first so one network has one name. */
export function network(ip) {
  if (!ip) return "unknown";
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.toLowerCase().split("%")[0].split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  // An IPv4 tail (::ffff:192.0.2.7) stands for two groups.
  const backLength = back.length + (back.at(-1)?.includes(".") ? 1 : 0);
  const groups =
    tail === undefined
      ? front
      : [
          ...front,
          ...Array(Math.max(0, 8 - front.length - backLength)).fill("0"),
          ...back,
        ];
  const first = groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, ""));
  while (first.length < 4) first.push("0");
  return `${first.join(":")}::/64`;
}

/**
 * Count one ask for a sign-in email, whoever the address belongs to, and
 * name the limit it passed ("network", "place", "address") or null. The
 * place is counted before the address, so a stranger asking for someone
 * else's address spends their own five of that person's twenty.
 */
export async function signinMailLimit(db, { email, ip }) {
  const from = network(ip);
  const inbox = emailHash(limitAddress(email));
  for (const [by, bucket, max] of [
    ["network", `auth#from#${from}`, SIGNIN_LIMITS.network],
    ["place", `auth#${inbox}#${from}`, SIGNIN_LIMITS.place],
    ["address", `auth#${inbox}`, SIGNIN_LIMITS.address],
  ])
    if (!(await checkRateLimit(db, { bucket, max }))) return by;
  return null;
}

/** One sign-in email to an address with no account. An address that has
 *  one is never held by this. */
export function newAddressMailAllowed(db) {
  return checkRateLimit(db, {
    bucket: "auth#new",
    max: SIGNIN_LIMITS.newAddresses,
  });
}

function wrongCodeBuckets(hash, ip) {
  return [
    [`code#${hash}#${network(ip)}`, SIGNIN_LIMITS.wrongPerPlace],
    [`code#${hash}`, SIGNIN_LIMITS.wrongPerAddress],
  ];
}

/** Whether today's wrong codes for this address are used up. Then no code
 *  is looked at, right or wrong; an emailed link still works. */
export async function wrongCodesUsedUp(
  db,
  { emailHash: hash, ip, now = Date.now() },
) {
  for (const [bucket, max] of wrongCodeBuckets(hash, ip)) {
    const { rows } = await db.query(
      `select count from rate_limit where bucket = $1 and window_start = $2`,
      [bucket, windowStart(now, DAY_SECONDS)],
    );
    if ((rows[0]?.count ?? 0) >= max) return true;
  }
  return false;
}

/** Count one wrong code: a value that was compared and did not match. */
export async function countWrongCode(
  db,
  { emailHash: hash, ip, now = Date.now() },
) {
  for (const [bucket, max] of wrongCodeBuckets(hash, ip))
    await checkRateLimit(db, { bucket, max, now, windowSeconds: DAY_SECONDS });
}

/** The address a sign-in form posted, trimmed, or null when it is not
 *  one: the same check at every door that mails a code. */
export function signinAddress(raw) {
  const email = String(raw ?? "").trim();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ? email
    : null;
}
