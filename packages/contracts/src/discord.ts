/**
 * Discord webhooks, the one shape for everything Elixir posts to Discord:
 * Actions in a clan's Discord (Clan, 2026-10-10) and the timeline
 * cross-posted to a channel (2026-10-10, Jamie: a person syndicates THEIR
 * timeline, "not filtered").
 *
 * The webhook address is a credential (anyone holding it can post in that
 * channel). It is accepted only as Discord's own webhook address, kept
 * sealed, never logged, and only that address is ever called: the relay
 * re-parses it before every request, so nothing else reaches the network
 * through it.
 */
import { createHash } from "node:crypto";

/** Discord's own webhook address, on any of its hostnames and API
 *  versions, optionally naming one thread of its channel
 *  (`?thread_id=<id>`: a thread, or a post in a forum channel; 2026-10-11).
 *  Any other query string is refused rather than dropped: it would change
 *  where, or how, the messages go. */
const WEBHOOK_URL =
  /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api(?:\/v\d{1,2})?\/webhooks\/([0-9]{15,25})\/([A-Za-z0-9_-]{40,120})(?:\/?\?thread_id=([0-9]{15,25}))?$/;

export interface DiscordWebhook {
  /** Normalized: https://discord.com/api/webhooks/<id>/<token>, with
   *  ?thread_id=<id> when it posts into one thread. */
  url: string;
  id: string;
  token: string;
  /** The thread every message goes to, or null for the channel itself. */
  thread_id: string | null;
}

/** A pasted webhook in its one canonical spelling, or null. */
export function parseDiscordWebhook(input: unknown): DiscordWebhook | null {
  if (typeof input !== "string") return null;
  // Trailing slashes go, walked from the end: a pattern anchored at the
  // end is tried from every character of a long run.
  const pasted = input.trim();
  let end = pasted.length;
  while (end > 0 && pasted.charAt(end - 1) === "/") end -= 1;
  const m = WEBHOOK_URL.exec(pasted.slice(0, end));
  if (!m) return null;
  const id = m[1] ?? "";
  const token = m[2] ?? "";
  const threadId = m[3] ?? null;
  const base = `https://discord.com/api/webhooks/${id}/${token}`;
  return {
    url: threadId ? `${base}?thread_id=${threadId}` : base,
    id,
    token,
    thread_id: threadId,
  };
}

/** The address of one call on a webhook: `path` under it (a message's
 *  `/messages/<id>`), with its thread and any other query. Built from the
 *  parsed parts, never by appending to a pasted string. */
export function discordWebhookCall(
  hook: DiscordWebhook,
  path = "",
  query: Record<string, string> = {},
): string {
  const params = new URLSearchParams(query);
  if (hook.thread_id) params.set("thread_id", hook.thread_id);
  const q = params.toString();
  return `https://discord.com/api/webhooks/${hook.id}/${hook.token}${path}${q ? `?${q}` : ""}`;
}

/** A short, stable name for one webhook that is not the credential:
 *  the first 16 hex of its sha256. The relay files message ids and its
 *  status under it, so a changed webhook starts fresh. */
export function webhookFingerprint(url: string): string {
  return createHash("sha256").update(url).digest("hex").slice(0, 16);
}

/** How the console shows a saved webhook: its id and the token's last
 *  four characters, never the whole token. */
export function webhookDisplay(url: string): string {
  const w = parseDiscordWebhook(url);
  if (!w) return "a Discord webhook";
  const shown = `discord.com/api/webhooks/${w.id}/…${w.token.slice(-4)}`;
  return w.thread_id ? `${shown} (thread ${w.thread_id})` : shown;
}

/** Discord's limit on a message's content. */
export const DISCORD_CONTENT_MAX = 2000;

/** A sealed value (AES-256-GCM): the webhook as the database and the
 *  outbox hold it. Only the web API (which seals it) and the relay
 *  (which opens it) hold the key. */
export interface SealedBox {
  v: 1;
  iv: string;
  tag: string;
  ct: string;
}

/** One message: a timeline item's line under its story id, or the
 *  test line a save sends (`key` hello-<uuid>). A key the relay has
 *  posted at this revision or later is skipped, a lower one edited. */
export interface TimelineDiscordPost {
  key: string;
  revision: number;
  content: string;
  /** A clan's activity line the clan's own model rewrote (2026-10-11):
   *  its delivery is marked so on the clan's page. */
  rewritten?: boolean;
  /** Its row in the quality ledger (0222, discord_post): the relay
   *  echoes it in the delivery history and in its receipt. */
  ledger_id?: string;
}

/** The object the sync (or a save's test line) writes to the outbox's
 *  timeline-discord/ lane: an account's timeline (`timeline`, `hello`),
 *  or a clan's activity in its own channel (`clan_activity`,
 *  `clan_hello`; Clan Settings, Social, 2026-10-10). */
export interface TimelineDiscordMessage {
  v: 1;
  kind: TimelineDiscordKind;
  /** The account, or for a clan's kinds its channel's id: the id the
   *  webhook is sealed to and the relay files its records under. */
  account_id: string;
  /** The webhook, sealed and bound to the account (or channel). */
  webhook: SealedBox;
  posts: TimelineDiscordPost[];
  /** A clan's activity the channel did not post, by one of its rules
   *  (2026-10-11, the editor): recorded in the delivery history with its
   *  reason, never sent to Discord. A message may carry only these. */
  skipped?: TimelineDiscordSkip[];
  /** Posts of this webhook to read back once, a day after they were
   *  posted (the quality ledger, 0222): the ledger row and the post's
   *  key, whose message id the relay keeps. Read after the delivery,
   *  never retried; a message may carry them with no posts of its own
   *  only beside posts or skips. */
  readback?: TimelineDiscordReadback[];
}

/** One post to read back: its quality ledger row and its key. */
export interface TimelineDiscordReadback {
  ledger_id: string;
  key: string;
}

/** The most posts one message asks the relay to read back. */
export const DISCORD_READBACK_MAX = 3;

/** One story a clan's channel skipped: its key, why (the words the page
 *  shows) and what it would have said. `rewritten`: the clan's own model
 *  chose to skip it (the editor, 2026-10-11), not one of Elixir's rules. */
export interface TimelineDiscordSkip {
  key: string;
  reason: string;
  excerpt?: string;
  rewritten?: boolean;
  /** Its row in the quality ledger (0222), echoed in the history. */
  ledger_id?: string;
}

export const TIMELINE_DISCORD_KINDS = [
  "timeline",
  "hello",
  "clan_activity",
  "clan_hello",
] as const;
export type TimelineDiscordKind = (typeof TIMELINE_DISCORD_KINDS)[number];

/** A clan's channel, whose webhook is sealed under the clan's purpose. */
export const isClanDiscordKind = (kind: string): boolean =>
  kind === "clan_activity" || kind === "clan_hello";

const POST_KEY = /^(?:tl_[a-f0-9]{20}|hello-[a-f0-9-]{36})$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** Lines in one outbox object: one relay run posts them well inside its
 *  time budget, at Discord's pace for one webhook. */
export const DISCORD_POSTS_MAX = 20;

const sealed = (b: SealedBox | undefined) =>
  typeof b === "object" &&
  b !== null &&
  b.v === 1 &&
  [b.iv, b.tag, b.ct].every(
    (s) => typeof s === "string" && s.length <= 1024 && B64.test(s),
  );

export function validateTimelineDiscordMessage(
  msg: unknown,
): { ok: true; msg: TimelineDiscordMessage } | { ok: false; errors: string[] } {
  const m = msg as TimelineDiscordMessage;
  if (typeof m !== "object" || m === null)
    return { ok: false, errors: [":not-an-object"] };
  const errors: string[] = [];
  if (m.v !== 1) errors.push("v:unsupported");
  if (!(TIMELINE_DISCORD_KINDS as readonly string[]).includes(m.kind))
    errors.push("kind:invalid");
  if (typeof m.account_id !== "string" || !UUID.test(m.account_id))
    errors.push("account_id:invalid");
  if (!sealed(m.webhook)) errors.push("webhook:invalid");
  const skips = m.skipped;
  if (
    skips !== undefined &&
    (!Array.isArray(skips) ||
      skips.length === 0 ||
      skips.length > DISCORD_POSTS_MAX)
  )
    errors.push("skipped:invalid");
  else
    (skips ?? []).forEach((k, i) => {
      if (typeof k?.key !== "string" || !POST_KEY.test(k.key))
        errors.push(`skipped[${i}].key:invalid`);
      if (
        typeof k?.reason !== "string" ||
        k.reason.length === 0 ||
        k.reason.length > REASON_MAX
      )
        errors.push(`skipped[${i}].reason:invalid`);
      if (
        k?.excerpt !== undefined &&
        (typeof k.excerpt !== "string" ||
          k.excerpt.length > DISCORD_CONTENT_MAX)
      )
        errors.push(`skipped[${i}].excerpt:invalid`);
      if (k?.rewritten !== undefined && k.rewritten !== true)
        errors.push(`skipped[${i}].rewritten:invalid`);
      if (
        k?.ledger_id !== undefined &&
        (typeof k.ledger_id !== "string" || !UUID.test(k.ledger_id))
      )
        errors.push(`skipped[${i}].ledger_id:invalid`);
    });
  const reads = m.readback;
  if (
    reads !== undefined &&
    (!Array.isArray(reads) ||
      reads.length === 0 ||
      reads.length > DISCORD_READBACK_MAX ||
      reads.some(
        (r) =>
          typeof r?.ledger_id !== "string" ||
          !UUID.test(r.ledger_id) ||
          typeof r?.key !== "string" ||
          !POST_KEY.test(r.key),
      ))
  )
    errors.push("readback:invalid");
  if (
    !Array.isArray(m.posts) ||
    (m.posts.length === 0 && !(Array.isArray(skips) && skips.length > 0)) ||
    m.posts.length > DISCORD_POSTS_MAX
  )
    errors.push("posts:invalid");
  else
    m.posts.forEach((p, i) => {
      if (typeof p?.key !== "string" || !POST_KEY.test(p.key))
        errors.push(`posts[${i}].key:invalid`);
      if (!Number.isInteger(p?.revision) || p.revision < 1)
        errors.push(`posts[${i}].revision:invalid`);
      if (
        typeof p?.content !== "string" ||
        p.content.length === 0 ||
        p.content.length > DISCORD_CONTENT_MAX
      )
        errors.push(`posts[${i}].content:invalid`);
      if (p?.rewritten !== undefined && typeof p.rewritten !== "boolean")
        errors.push(`posts[${i}].rewritten:invalid`);
      if (
        p?.ledger_id !== undefined &&
        (typeof p.ledger_id !== "string" || !UUID.test(p.ledger_id))
      )
        errors.push(`posts[${i}].ledger_id:invalid`);
    });
  return errors.length === 0 ? { ok: true, msg: m } : { ok: false, errors };
}

/** Where the relay keeps one post's Discord message id: in the outbox
 *  bucket, outside the notified timeline-discord/ prefix. */
export function timelineDiscordStateKey(
  accountId: string,
  fingerprint: string,
  key: string,
): string {
  return `timeline-discord-state/${accountId}/${fingerprint}/${key}.json`;
}

/** One webhook's pace record, shared by every destination that posts
 *  through it (two people's timelines, say), so a reused
 *  webhook is paced as the one channel it is. */
export function timelineDiscordPaceKey(fingerprint: string): string {
  return `timeline-discord-state/pace/${fingerprint}.json`;
}

/** Where the relay says how the account's last delivery went. */
export function timelineDiscordStatusKey(accountId: string): string {
  return `timeline-discord-state/${accountId}/status.json`;
}

/** The relay's last word on an account's webhook: `ok` after a
 *  delivery, `gone` when Discord said the webhook no longer exists or
 *  refused it, `forum` when it posts to a forum channel, which takes no
 *  plain message (the sync then turns the cross-posting off for either),
 *  `failing` when Discord refused a message for another reason (that
 *  line is skipped; the rest are still delivered). */
export interface TimelineDiscordStatus {
  state: "ok" | "gone" | "forum" | "failing";
  webhook: string;
  at: string;
  http_status?: number;
  posted?: number;
  edited?: number;
  /** Discord's own words for the last refusal, when it gave any. */
  reason?: string;
}

/** Discord's error code for a message sent to a forum channel's webhook
 *  without naming a post: a forum takes threads, not plain messages. */
export const DISCORD_FORUM_NEEDS_THREAD = 220001;

/** Where the relay keeps the account's (or clan channel's) recent
 *  deliveries, for the page that set it up. */
export function timelineDiscordHistoryKey(accountId: string): string {
  return `timeline-discord-state/${accountId}/history.json`;
}

/** One delivery as its page shows it: a line posted or edited, refused
 *  by Discord (with Discord's reason), unknown (sent, but no answer came;
 *  never sent again), not delivered (given up after its retries), or
 *  skipped (a clan's channel chose not to post it, with its reason;
 *  never sent, and not a delivery missed). */
export type DiscordDeliveryOutcome =
  "posted" | "edited" | "refused" | "unknown" | "not_delivered" | "skipped";

export interface DiscordDelivery {
  at: string;
  outcome: DiscordDeliveryOutcome;
  /** What it was about: a timeline item's id, an Action's number. */
  ref?: string;
  http_status?: number;
  /** Discord's own words for a refusal, or ours for one never sent. */
  reason?: string;
  /** The line as posted, to EXCERPT_MAX characters. */
  excerpt?: string;
  /** The clan's own model rewrote the line (a clan's activity channel). */
  rewritten?: boolean;
  /** Its row in the quality ledger (0222): what a leader's rating of
   *  this delivery points at. */
  ledger_id?: string;
}

/** The last deliveries (newest first) and, by UTC day, how many were not
 *  delivered: bounded to DISCORD_HISTORY_MAX entries and
 *  DISCORD_HISTORY_DAYS days. */
export interface DiscordDeliveryHistory {
  entries: DiscordDelivery[];
  missed: Record<string, number>;
}

export const DISCORD_HISTORY_MAX = 20;
/** A clan's activity channel keeps more: its skips are listed beside its
 *  posts (2026-10-11, the editor). */
export const DISCORD_CLAN_HISTORY_MAX = 40;
export const DISCORD_HISTORY_DAYS = 30;
// A Discord line is rarely longer: the page shows what was posted, and
// for a clan's activity channel what the clan's model wrote (2026-10-11).
const EXCERPT_MAX = 500;
const REASON_MAX = 200;
const MISSED: ReadonlySet<string> = new Set([
  "refused",
  "unknown",
  "not_delivered",
]);

const clip = (s: unknown, n: number): string | undefined => {
  if (typeof s !== "string" || s.length === 0) return undefined;
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};

/** `history` with `added` (oldest first) recorded, bounded. Pure. */
export function addDiscordDeliveries(
  history: DiscordDeliveryHistory | null | undefined,
  added: DiscordDelivery[],
  nowMs: number,
  max: number = DISCORD_HISTORY_MAX,
): DiscordDeliveryHistory {
  const cutoff = nowMs - DISCORD_HISTORY_DAYS * 86_400_000;
  const day = (iso: string) => iso.slice(0, 10);
  const missed: Record<string, number> = {};
  for (const [d, n] of Object.entries(history?.missed ?? {}))
    if (Date.parse(`${d}T23:59:59Z`) >= cutoff && Number.isInteger(n) && n > 0)
      missed[d] = n;
  // A skip is recorded once: a story's skip already listed is not again.
  const listed = new Set(
    (history?.entries ?? [])
      .filter((e) => e.outcome === "skipped")
      .map((e) => `${e.ref}|${e.reason}`),
  );
  const fresh = added.flatMap((e) => {
    if (e.outcome === "skipped") {
      const id = `${String(e.ref ?? "").slice(0, 40)}|${clip(e.reason, REASON_MAX)}`;
      if (listed.has(id)) return [];
      listed.add(id);
    }
    const out: DiscordDelivery = { at: e.at, outcome: e.outcome };
    if (e.ref) out.ref = String(e.ref).slice(0, 40);
    if (Number.isInteger(e.http_status) && e.http_status)
      out.http_status = e.http_status;
    const reason = clip(e.reason, REASON_MAX);
    if (reason) out.reason = reason;
    const excerpt = clip(e.excerpt, EXCERPT_MAX);
    if (excerpt) out.excerpt = excerpt;
    if (e.rewritten === true) out.rewritten = true;
    if (typeof e.ledger_id === "string" && UUID.test(e.ledger_id))
      out.ledger_id = e.ledger_id;
    if (MISSED.has(e.outcome)) missed[day(e.at)] = (missed[day(e.at)] ?? 0) + 1;
    return [out];
  });
  const entries = [...fresh.reverse(), ...(history?.entries ?? [])]
    .filter((e) => Date.parse(e.at) >= cutoff)
    .slice(0, max);
  return { entries, missed };
}

/** How many deliveries in the last DISCORD_HISTORY_DAYS were not made. */
export function discordNotDelivered(
  history: DiscordDeliveryHistory | null | undefined,
  nowMs: number,
): number {
  const cutoff = nowMs - DISCORD_HISTORY_DAYS * 86_400_000;
  let n = 0;
  for (const [d, c] of Object.entries(history?.missed ?? {}))
    if (Date.parse(`${d}T23:59:59Z`) >= cutoff) n += c;
  return n;
}
