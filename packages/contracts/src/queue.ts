import { isRetiredRecordingEndpoint } from "./recording-policy.js";
/**
 * Queue message contracts — the gateway <-> ingest seam (DESIGN §5.1).
 * Additive changes are fine; a breaking one bumps `v`.
 */

export interface CrJob {
  endpoint: string;
  /** Canonical entity key: a normalized tag, or 'GLOBAL'. */
  entity_key: string;
  lane: "live" | "bulk";
  /** false on live_fetch's fetch-only job (0209): its result reaches the
   *  caller and never the record. Absent means recorded. Server-stamped
   *  from the job row; collectors never see it. */
  record?: boolean;
  /** Present on live-lane jobs so the MCP layer can await the receipt. */
  correlation_id?: string;
}

/** What a lease may ask the collector to drop before submitting
 *  (2026-09-11). Only on bulk-lane battlelog jobs whose observer has a
 *  high-water mark: `battles_after` is the newest battleTime the hub has
 *  already recorded, in the API's own battleTime format, at the end of
 *  its second (`20260911T120000.999Z`), so the collector compares strings and never
 *  parses a date. A live-lane job never carries it: the agent waiting on
 *  a live read gets the whole log. A collector that ignores the filter
 *  is still correct, only wasteful. */
export interface LeaseFilter {
  battles_after?: string;
}

/** What /lease answers (2026-09-11: check-ins, not polling). A collector
 *  calls, gets a job or `empty`, and `next_check_in_s`: when to call
 *  again. 0 while work remains for it, the idle interval otherwise. The
 *  door no longer waits on a queue; a collector that ignores the field
 *  is still correct, only wasteful. */
export interface LeaseResponse {
  empty?: boolean;
  job?: CrJob;
  cr_path?: string;
  lease?: string;
  filter?: LeaseFilter;
  next_check_in_s: number;
}

/** ISO instant -> the API's battleTime spelling, for LeaseFilter: the END
 *  of that second. We hold battle times to the second; since about
 *  2026-12-01 the API sends real milliseconds, so a mark ending `.000Z`
 *  sorted before the very battle it names and every poll sent it again. */
export function crBattleTime(iso: string): string {
  return iso
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z")
    .replace(/Z$/, ".999Z");
}

export interface CrResultMessage {
  v: 1;
  job: CrJob;
  /** Ledger job this result fulfils (0040/0041). Server-stamped by the
   *  collector door from the lease row; binds a live wait to ITS job so
   *  a bulk receipt for the same subject can never satisfy it. */
  job_id?: number;
  gateway_id: string;
  /** ISO 8601 UTC; stable across SQS redeliveries — the idempotency key
   *  component (unique with gateway_id + endpoint + entity_key). */
  fetched_at: string;
  status: "ok" | "error";
  http_status?: number;
  /** Response body, gzipped then base64 (SQS 256KB cap; DESIGN §5.1). */
  body_gzip_b64?: string;
  /** Collector-side filtering (2026-09-11). When the lease carried
   *  `filter.battles_after`, the collector dropped every battle at or
   *  before it and the body is the remainder - same shape as the API's
   *  array, fewer entries. `observed` is the count before the filter,
   *  `filtered` how many it dropped; new = observed - filtered. Absent
   *  from a collector that does not filter, and the hub treats the body
   *  as the whole log. `filtered: 0` with a mark is the capture-gap
   *  signal: nothing in the log was as old as what the hub had. */
  observed?: number;
  filtered?: number;
  /** Raw response bytes read from the CR API before any filter
   *  (2026-09-11): what the edge filter saved is the
   *  difference between this and the body it submitted. Optional. */
  api_bytes?: number;
  error?: {
    kind: "transport" | "http" | "overflow" | "breaker";
    message?: string;
  };
}

/** Email queue message — VPC Lambdas enqueue, the non-VPC relay sends
 *  (DESIGN §7 NAT-free posture). Plaintext email address rides the queue
 *  (SSE-encrypted at rest) because the relay must address the mail. */
/** Every product mail kind Elixir still knows (docs/EMAIL.md), retired
 *  ones included (RETIRED_EMAIL_KINDS). `top_100` and `card_of_week` were
 *  removed outright on 2026-11-14 (Jamie: "Remove those email kinds."):
 *  their sent records still read (the label falls back) and their old
 *  unsubscribe links land on the "has ended" page, as any unknown kind
 *  does. Active: the three digests (2026-11-26, Jamie: "three unique
 *  emails at three different frequencies"; DIGEST_EMAIL_KINDS), the collector
 *  week, Clan's actions waiting (a family app's own mail sent through
 *  Elixir), answers to feedback, and "Your 2026 is ready"
 *  (`year_recap_ready`, 2026-12-06: one mail per account, sent once by
 *  hand on the mail day, on until switched off). Every one is bulk: switchable per
 *  kind on the account page, one-click unsubscribable. The body is
 *  RENDERED upstream (packages/mail, by the jobs Lambda or, for a family
 *  app's kind, the web-api from the app's plain lines) and rides the
 *  message; the relay sends what it is given and never composes one. */
export const PRODUCT_EMAIL_KINDS = [
  "clan_report",
  "arena_week",
  "tracking_report",
  "collector_activity",
  "milestone",
  "clan_actions_waiting",
  "feedback_answer",
  "activity_today",
  "digest_daily",
  "digest_season",
  "year_recap_ready",
] as const;
export type ProductEmailKind = (typeof PRODUCT_EMAIL_KINDS)[number];
/** Kinds Elixir no longer sends: `clan_report`, `arena_week` and
 *  `milestone` folded into the digest on 2026-11-12 (Jamie: "One digest
 *  email and merging clan and those you follow is really needed").
 *  Their names stay so sent records, stored switches and old unsubscribe
 *  links still resolve; generation and send refuse before I/O. */
export const RETIRED_EMAIL_KINDS: readonly ProductEmailKind[] = [
  "clan_report",
  "arena_week",
  "milestone",
];
export function isRetiredEmailKind(kind: string): boolean {
  return (RETIRED_EMAIL_KINDS as readonly string[]).includes(kind);
}
/** Whether the activity mail (`activity_today`, 2026-11-16: cheers and
 *  new followers you have not seen, at most one a day) is on for a person
 *  who never touched its switch. The one place its default lives: flip it
 *  here and every reader (the recipients' query, Settings › Emails) follows. */
export const ACTIVITY_MAIL_DEFAULT_ON = true;
/** The three digests (2026-11-26, Jamie: "it is actually three unique
 *  emails at three different frequencies ... I should be able to select
 *  all or none of them"), each its own kind with its own switch, ledger
 *  and one-click link: the daily brief on yesterday, the weekly recap
 *  after Monday's reset (`tracking_report`, the digest's key since
 *  2026-11-12, so its switches and old links carry over), and the season
 *  recap when the season rolls over. Daily, week, season order. */
export const DIGEST_EMAIL_KINDS = [
  "digest_daily",
  "tracking_report",
  "digest_season",
] as const;
export type DigestEmailKind = (typeof DIGEST_EMAIL_KINDS)[number];
export function isDigestEmailKind(kind: string): kind is DigestEmailKind {
  return (DIGEST_EMAIL_KINDS as readonly string[]).includes(kind);
}
/** A kind's switch for a person with no stored row for it. The daily
 *  brief is off until chosen; the weekly and season recaps are on
 *  (2026-11-26). */
export function emailKindDefault(kind: string): boolean {
  if (kind === "activity_today") return ACTIVITY_MAIL_DEFAULT_ON;
  return kind !== "digest_daily";
}
/** Web push (2026-11-16, docs/notes/2026-11-16-web-push.md): the kinds a
 *  person can switch per account on Settings › Notifications. Each is on
 *  until switched off (account_push_pref holds only a moved switch).
 *  `close_friends` (2026-11-17, 0284): a starred friend's session or
 *  headline moment, told only to the account that starred them. */
export const PUSH_KINDS = [
  "cheers",
  "followers",
  "clan_actions",
  "answers",
  "close_friends",
] as const;
export type PushKind = (typeof PUSH_KINDS)[number];
export function isPushKind(kind: string): kind is PushKind {
  return (PUSH_KINDS as readonly string[]).includes(kind);
}
/** The push services a subscription may name (web push, 2026-11-16):
 *  Chrome and Android's, Firefox's, Safari's and Edge's. The web API
 *  refuses any other endpoint and the relay never posts to one, so a
 *  stored endpoint cannot point the relay at an arbitrary host. */
const PUSH_HOSTS = [
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
];
const PUSH_HOST_SUFFIXES = [".push.apple.com", ".notify.windows.com"];
export function isPushEndpoint(value: unknown): boolean {
  if (typeof value !== "string" || value.length > 1024) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password)
    return false;
  const host = url.hostname.toLowerCase();
  return (
    PUSH_HOSTS.includes(host) ||
    PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s) && host.length > s.length)
  );
}
/** Historical kinds stay valid for sent records and old unsubscribe links. */
export const ACTIVE_PRODUCT_EMAIL_KINDS = PRODUCT_EMAIL_KINDS.filter(
  (kind) => !isRetiredEmailKind(kind),
);
/** A kind Elixir sends today. Every send path refuses anything else
 *  before I/O: a retired kind, or a name no longer known at all (the
 *  removed `top_100` and `card_of_week`). */
export function isActiveEmailKind(kind: string): boolean {
  return (ACTIVE_PRODUCT_EMAIL_KINDS as readonly string[]).includes(kind);
}
/** Why a send path refused a kind that is not active. */
export function inactiveEmailReason(kind: string): "retired" | "unknown_kind" {
  return isRetiredEmailKind(kind) ? "retired" : "unknown_kind";
}

export interface EmailMessage {
  v: 1;
  kind: "login" | "welcome" | "owner_notify" | ProductEmailKind;
  to: string;
  /** product kinds: the rendered mail. subject and text are required;
   *  html rides beside them (multipart/alternative). */
  subject?: string;
  text?: string;
  html?: string;
  /** product kinds: the ledger row this send fulfils, for the log line. */
  issue_key?: string;
  /** product kinds: the send's own id (email_send.send_id, 0139), printed
   *  in the mail's footer and logged by the relay beside the transport's
   *  message id, so one sent email can be found from either end. */
  send_id?: string;
  /** login: the 6-digit code. */
  code?: string;
  /** login: the magic token for the link. */
  token?: string;
  /** login (oauth shell): client display name for the consent line. */
  client_name?: string;
  /** owner_notify: what happened. */
  note?: string;
  /** owner_notify: which event, so the relay can pick a subject. Absent on
   *  messages enqueued before 2026-09-09; the relay treats it as generic. */
  notify_kind?: OwnerNotifyKind;
  /** owner_notify: where to act on it (defaults to /admin). */
  link?: string;
  /** owner_notify: short labelled facts for the body (category, from...).
   *  Never an email address and never more than an excerpt of user text. */
  detail?: Record<string, string>;
  /** login or verified welcome: the account newsletter flag permits enrollment, so
   *  this send is also its enrollment moment. Absent/false means send the
   *  mail and enroll nothing (issue #27) - authenticating is not consent
   *  to marketing, and the relay has no database to ask. */
  newsletter?: boolean;
  /** Newsletter enrollment only: the trusted CloudFront viewer IP,
   *  without its port. Absent for imports and mail with no viewer. */
  ip_address?: string;
  /** login only: the page's Cloudflare Turnstile token and which door
   *  asked (2026-10-14). The relay verifies it before it sends; the
   *  token may be empty (the page sent none). Absent on mail queued
   *  before it, and when the mode is off. */
  turnstile?: { surface: "web" | "oauth"; token: string };
  /** bulk kinds only: where one click unsubscribes this recipient. The
   *  relay turns it into List-Unsubscribe + List-Unsubscribe-Post (RFC
   *  8058). Refused on a transactional kind, required on a bulk one. */
  unsubscribe?: { url: string };
}

/**
 * Every kind is classified, and the classification is the mail policy
 * (2026-09-17, closing the List-Unsubscribe question):
 *
 * - transactional: a person asked for this exact message (a sign-in code)
 *   or it is the consequence of their own action or the operator's. It
 *   carries NO List-Unsubscribe: nobody can opt out of a code they just
 *   requested, Gmail's and Yahoo's bulk-sender rules exempt it, and the
 *   header on it would be a false signal. Its body says "if you did not
 *   request this, ignore it" instead.
 * - bulk: sent to many people on a schedule (a digest). MUST carry
 *   `unsubscribe.url`; the relay adds the one-click headers and the
 *   validator refuses the message without them.
 *
 * Adding a kind to EmailMessage["kind"] without a row here fails to
 * typecheck, so the decision is made where the kind is born.
 */
export const EMAIL_KIND_CLASS: Record<
  EmailMessage["kind"],
  "transactional" | "bulk"
> = {
  login: "transactional",
  welcome: "transactional",
  owner_notify: "transactional",
  clan_report: "bulk",
  arena_week: "bulk",
  tracking_report: "bulk",
  collector_activity: "bulk",
  milestone: "bulk",
  clan_actions_waiting: "bulk",
  feedback_answer: "bulk",
  activity_today: "bulk",
  digest_daily: "bulk",
  digest_season: "bulk",
  year_recap_ready: "bulk",
};

export function isProductEmailKind(kind: unknown): kind is ProductEmailKind {
  return (PRODUCT_EMAIL_KINDS as readonly string[]).includes(kind as string);
}

/** The RFC 8058 headers for a validated message: two for a bulk kind,
 *  none for a transactional one. */
export function unsubscribeHeaders(
  msg: EmailMessage,
): { name: string; value: string }[] {
  if (EMAIL_KIND_CLASS[msg.kind] !== "bulk" || !msg.unsubscribe) return [];
  return [
    { name: "List-Unsubscribe", value: `<${msg.unsubscribe.url}>` },
    { name: "List-Unsubscribe-Post", value: "List-Unsubscribe=One-Click" },
  ];
}

/** Staff notices. The approval era's three (`access_request`,
 *  `approved_welcome`, `role_upgrade_request`) retired on 2026-11-12 with
 *  the request form, Admin's Requests and tier requests ("Approval-era and
 *  retired code goes"). `gateway_silent` is the jobs sweep's notice of a
 *  collector that stopped checking in (services/jobs, fleet.mjs); until
 *  2026-11-13 it was missing here, so the relay dropped it as invalid. */
export const OWNER_NOTIFY_KINDS = [
  "feedback",
  "gateway_request",
  "gateway_quarantined",
  "gateway_silent",
] as const;
export type OwnerNotifyKind = (typeof OWNER_NOTIFY_KINDS)[number];

export function validateEmailMessage(
  msg: unknown,
): { ok: true; msg: EmailMessage } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const m = msg as EmailMessage;
  if (typeof m !== "object" || m === null)
    return { ok: false, errors: [":not-an-object"] };
  if (m.v !== 1) errors.push("v:unsupported");
  const kindClass = EMAIL_KIND_CLASS[m.kind];
  if (!kindClass) errors.push("kind:invalid");
  if (typeof m.to !== "string" || !m.to.includes("@"))
    errors.push("to:invalid");
  // The mail policy, enforced where the mail is validated: a bulk kind
  // without a one-click unsubscribe never leaves; a transactional kind
  // carrying one is a mislabelled message, refused rather than sent with
  // a header that lies.
  const unsubUrl = m.unsubscribe?.url;
  if (kindClass === "bulk") {
    if (typeof unsubUrl !== "string" || !/^https:\/\//.test(unsubUrl))
      errors.push("unsubscribe:missing");
  } else if (kindClass && m.unsubscribe !== undefined) {
    errors.push("unsubscribe:transactional");
  }
  if (m.kind === "login" && typeof m.code !== "string")
    errors.push("code:missing");
  if (m.turnstile !== undefined) {
    const t = m.turnstile;
    if (m.kind !== "login") errors.push("turnstile:not-login");
    else if (
      typeof t !== "object" ||
      t === null ||
      !["web", "oauth"].includes(t.surface) ||
      typeof t.token !== "string" ||
      t.token.length > 2048
    )
      errors.push("turnstile:invalid");
  }
  // A product kind arrives rendered: no subject or text means the
  // composer failed upstream, and a relay that filled one in would be
  // composing after all.
  if (isProductEmailKind(m.kind)) {
    if (typeof m.subject !== "string" || m.subject.length === 0)
      errors.push("subject:missing");
    if (typeof m.text !== "string" || m.text.length === 0)
      errors.push("text:missing");
    if (m.html !== undefined && typeof m.html !== "string")
      errors.push("html:invalid");
  }
  if (
    m.kind === "owner_notify" &&
    m.notify_kind !== undefined &&
    !(OWNER_NOTIFY_KINDS as readonly string[]).includes(m.notify_kind)
  )
    errors.push("notify_kind:invalid");
  return errors.length === 0 ? { ok: true, msg: m } : { ok: false, errors };
}

/** The outbox (2026-09-24). The VPC Lambdas have no route to SQS or the
 *  internet, only to S3 through the free gateway endpoint, so a message
 *  for a non-VPC worker is written to the outbox bucket as one JSON
 *  object and S3 notifies that lane's queue. The object body is the
 *  message itself (an EmailMessage on the email lane); the worker reads it, acts and deletes it, so an
 *  object still there after the queue's retries is one that failed.
 *  Since 2026-10-10 two more lanes carry the timeline to Discord:
 *  `timeline-sync/` wakes the VPC sync for one account (its queue feeds
 *  a VPC Lambda through an event source mapping, which needs no route),
 *  and `timeline-discord/` carries the posts to the relay, which alone
 *  talks to Discord (as it does for Clan's `clan-discord/`). Since
 *  2026-10-11 `timeline-hold/` brings a clan's activity channel back
 *  five minutes later for the stories it held (its own queue, the same
 *  sync), and `timeline-editor/` runs a clan whose own model edits its
 *  channel, one clan an invocation (its own queue, the same sync). */
export const OUTBOX_LANES = [
  "email",
  "timeline-sync",
  "timeline-hold",
  "timeline-editor",
  "timeline-discord",
  "web-push",
] as const;
export type OutboxLane = (typeof OUTBOX_LANES)[number];

/** An email-lane message that sends no mail (2026-10-12): `{kind:
 *  "newsletter_enroll", to}` asks the relay to enroll one address with
 *  the mailing list, as a sign-in by an opted-in account does. Written
 *  by the jobs Lambda's {newsletter_sync}. */
export const NEWSLETTER_ENROLL = "newsletter_enroll";

/** Its opposite (2026-11-23): `{kind: "newsletter_remove", to}` asks the
 *  relay to delete one address from the mailing list, written by the
 *  web-api when a person or staff delete an account that had an
 *  address. Best-effort, never retried, and no mail is sent. */
export const NEWSLETTER_REMOVE = "newsletter_remove";

export function outboxKey(lane: OutboxLane, id: string): string {
  return `${lane}/${id}.json`;
}

export interface OutboxObject {
  bucket: string;
  key: string;
}

/** The outbox objects an SQS message body names. `null` when the body is
 *  not from S3 (a message sent straight to the queue, which is how an
 *  ops hand-send arrives); `[]` for S3's own `s3:TestEvent`, which it
 *  sends when the notification is configured. */
export function outboxObjects(body: string): OutboxObject[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const m = parsed as {
    Event?: unknown;
    Records?: Array<{
      eventSource?: unknown;
      s3?: { bucket?: { name?: unknown }; object?: { key?: unknown } };
    }>;
  };
  if (m?.Event === "s3:TestEvent") return [];
  if (!Array.isArray(m?.Records)) return null;
  const out: OutboxObject[] = [];
  for (const r of m.Records) {
    if (r?.eventSource !== "aws:s3") return null;
    const bucket = r.s3?.bucket?.name;
    const key = r.s3?.object?.key;
    if (typeof bucket !== "string" || typeof key !== "string") return null;
    // S3 URL-encodes the key in notifications, spaces as '+'.
    out.push({ bucket, key: decodeURIComponent(key.replace(/\+/g, " ")) });
  }
  return out;
}

const LANES = new Set(["live", "bulk"]);
const STATUSES = new Set(["ok", "error"]);

export function validateResultMessage(
  msg: unknown,
): { ok: true; msg: CrResultMessage } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const m = msg as CrResultMessage;
  if (typeof m !== "object" || m === null)
    return { ok: false, errors: [":not-an-object"] };
  if (m.v !== 1) errors.push("v:unsupported");
  if (typeof m.job?.endpoint !== "string") errors.push("job.endpoint:missing");
  if (typeof m.job?.entity_key !== "string")
    errors.push("job.entity_key:missing");
  if (!LANES.has(m.job?.lane as string)) errors.push("job.lane:invalid");
  if (m.job?.record !== undefined && typeof m.job.record !== "boolean")
    errors.push("job.record:invalid");
  if (typeof m.gateway_id !== "string") errors.push("gateway_id:missing");
  if (
    typeof m.fetched_at !== "string" ||
    Number.isNaN(Date.parse(m.fetched_at))
  )
    errors.push("fetched_at:invalid");
  if (!STATUSES.has(m.status as string)) errors.push("status:invalid");
  if (m.status === "ok" && typeof m.body_gzip_b64 !== "string")
    errors.push("body_gzip_b64:missing");
  for (const k of ["observed", "filtered", "api_bytes"] as const) {
    const v = m[k];
    if (v !== undefined && !(Number.isInteger(v) && (v as number) >= 0))
      errors.push(`${k}:invalid`);
  }
  if (
    m.observed !== undefined &&
    m.filtered !== undefined &&
    m.filtered > m.observed
  )
    errors.push("filtered:exceeds-observed");
  return errors.length === 0 ? { ok: true, msg: m } : { ok: false, errors };
}

/** The one job->CR-path mapping (zero-trust door: the SERVER computes
 *  the path and hands it to the collector, so collection changes never
 *  require a client update). Kept beside the queue contract because it
 *  IS part of the wire agreement with collectors. */
const CR_PATH_BY_ENDPOINT: Record<string, (key: string) => string> = {
  player: (key) => `/players/${encodeURIComponent(key)}`,
  player_battlelog: (key) => `/players/${encodeURIComponent(key)}/battlelog`,
  clan: (key) => `/clans/${encodeURIComponent(key)}`,
  currentriverrace: (key) =>
    `/clans/${encodeURIComponent(key)}/currentriverrace`,
  riverracelog: (key) => `/clans/${encodeURIComponent(key)}/riverracelog`,
  cards: () => `/cards`,
  // The leaderboard paths went with leaderboard capture (Jamie,
  // 2026-10-02); crPathForJob refuses those endpoints by name
  // (RETIRED_RECORDING_ENDPOINTS) for any old lease or archive.
  // What is on (0069): the events running right now, which the API
  // forgets the moment they end. The tournaments read went the same way
  // as the boards (2026-11-13): nothing projected it since 0094.
  events: () => `/events`,
};

export function crPathForJob(job: {
  endpoint: string;
  entity_key: string;
}): string | null {
  if (isRetiredRecordingEndpoint(job.endpoint)) return null;
  const build = CR_PATH_BY_ENDPOINT[job.endpoint];
  return build ? build(job.entity_key) : null;
}
