/** The one mail shell, for every kind Elixir sends: the digest, the
 *  collector, actions and feedback mail, and the transactional sign-in code,
 *  welcome and operator notices the relay renders (2026-10-01, the
 *  redesign boards). A login and a digest are recognisably the same
 *  sender: the logo and the wordmark "Elixir", a quiet product label, one content panel, and one footer that says why
 *  the mail came, how to stop it (bulk kinds only), the send's own id
 *  and the Fan Content disclaimer.
 *
 *  Mail is not a browser. Tables and inline styles only: no flex, no
 *  grid, no background images, no external stylesheet, no SVG. Optional
 *  self-hosted font faces enhance supporting clients; layout stays inline. Images are https
 *  PNGs on Elixir's own origin, never data URIs and never Supercell's
 *  CDN, and each says what it is in its alt text. Dark only, by decision
 *  (Jamie, 2026-09-18, from the gallery). */
import { DISCLAIMER } from "@elixir-mcp/contracts";

export const SITE = "https://elixir.poapkings.com";
export const FONT = "Rubik,'Trebuchet MS',Arial,sans-serif";
const DISPLAY_FONT =
  "'Clash Royale','Arial Black','Trebuchet MS',Arial,sans-serif";
// Outlook's Word renderer never sees the font declarations: it uses the
// inline fallback stack instead of its Times New Roman font-face bug.
const FONT_FACES = `<!--[if !mso]><!--><style>
@font-face{font-family:'Clash Royale';font-style:normal;font-weight:400;src:url('${SITE}/assets/fonts/Clash_Regular.otf') format('opentype');font-display:swap;}
@font-face{font-family:Rubik;font-style:normal;font-weight:400 700;src:url('${SITE}/assets/fonts/Rubik-latin.woff2') format('woff2');font-display:swap;}
</style><!--<![endif]-->`;
export const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";

/** The mail palette, aligned with packages/design/src/tokens.css. Values
 *  are copied because mail cannot read a stylesheet. A win is blue and a loss rose, everywhere Elixir draws a
 *  record; gold marks the brand and verified players; violet is the primary action. */
export const M = {
  bg: "#121218",
  panel: "#1c1b23",
  edge: "#393540",
  ink: "#f4f3f7",
  muted: "#dedbe5",
  faint: "#b9b3c4",
  dim: "#aaa4b6",
  gold: "#f5c84c",
  action: "#bca5f5",
  actionOn: "#121218",
  row: "#2e2b35",
  box: "#17161d",
  well: "#15141b",
  pill: "#292730",
  raised: "#302d3a",
  ring: "#393540",
  link: "#bca5f5",
  win: "#7fb6f8",
  loss: "#fb7185",
  ok: "#4ade80",
  accent: "#bca5f5",
  warn: "#fcd34d",
  // Light green ink, as Elixir marks "you" everywhere.
  youInk: "#bbf7d0",
};

/** Jamie's logo, rendered at 48 and 96 px (apps/site/src/assets/mail),
 *  drawn at 36: the 96 file keeps it sharp on a 2x screen. */
const LOGO_URL = `${SITE}/assets/mail/elixir-96.png`;

export const esc = (v) =>
  String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** The source at the top right: the part of Elixir a mail belongs to, and
 *  when it comes. Settings' Emails page wears the same chip on each kind.
 *  Arena week and milestones were Stats' (Ladder's until 2026-11-12). */
export const MAIL_SOURCE = {
  clan_report: { product: "Clan", when: "Monday" },
  arena_week: { product: "Stats", when: "Tuesday" },
  digest_daily: { product: "Timeline", when: "Daily" },
  tracking_report: { product: "Timeline", when: "Weekly" },
  digest_season: { product: "Timeline", when: "Season" },
  collector_activity: { product: "Collectors", when: "Sunday" },
  milestone: { product: "Stats", when: "Milestone" },
  clan_actions_waiting: { product: "Clan", when: "Actions" },
  feedback_answer: { product: "Account", when: "Feedback" },
  activity_today: { product: "Timeline", when: "Cheers" },
  year_recap_ready: { product: "Timeline", when: "Once" },
  login: { product: "Account", when: "Sign in" },
  welcome: { product: "Account", when: "Welcome" },
  owner_notify: { product: "Admin", when: "Notice" },
};

/** When each scheduled kind is sent: the EventBridge crons in
 *  infra/template.yaml (pinned by test). A footer says it in the
 *  reader's own zone. day is 0 = Sunday. The three digests (2026-11-26,
 *  each its own kind) send at 11:00 UTC, an hour after the game's 10:00
 *  UTC reset: the daily brief every day (`every: "day"`), the weekly
 *  recap on Mondays (Jamie, 2026-11-13: "right after the weekly reset"),
 *  and the season recap on the Monday a season starts (`every:
 *  "season"`: its rule fires each Monday and the run sends only on the
 *  first Monday of the month, the season clock's rollover). */
export const MAIL_SCHEDULE = {
  digest_daily: { day: 1, hour: 11, minute: 0, every: "day" },
  tracking_report: { day: 1, hour: 11, minute: 0, every: "week" },
  digest_season: { day: 1, hour: 11, minute: 0, every: "season" },
  collector_activity: { day: 0, hour: 14, minute: 0, every: "week" },
};

/** "Central", "Eastern", "UTC": a zone's everyday name. */
function zoneName(timezone, at) {
  if (!timezone || /^(UTC|Etc\/(UTC|GMT|Zulu)|GMT)$/i.test(timezone))
    return "UTC";
  try {
    const part = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      timeZoneName: "longGeneric",
    })
      .formatToParts(at)
      .find((p) => p.type === "timeZoneName")?.value;
    if (!part) return timezone;
    if (/^GMT$|^GMT\+00:00$/.test(part)) return "UTC";
    return part.replace(/ Standard Time$| Time$/, "");
  } catch {
    return "UTC";
  }
}

/** A scheduled kind's send in the reader's zone, this week: {every,
 *  weekday, time, zone}, e.g. {every: "week", weekday: "Monday", time:
 *  "9:00 am", zone: "Central"}; `every` is the slot's (day, week or
 *  season). The weekday is the reader's (14:00 UTC on a Monday is
 *  already Tuesday in Sydney), and the hour follows daylight time. The
 *  footer says it, and the console's email rows use it. */
export function sendTime(kind, timezone = "UTC", now = new Date()) {
  const slot = MAIL_SCHEDULE[kind];
  if (!slot) return null;
  const at = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + (slot.day - now.getUTCDay()),
      slot.hour,
      slot.minute,
    ),
  );
  const tz = zoneName(timezone, at) === "UTC" ? "UTC" : timezone;
  let parts;
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      weekday: "long",
      hour: "numeric",
      minute: "2-digit",
    }).formatToParts(at);
  } catch {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      weekday: "long",
      hour: "numeric",
      minute: "2-digit",
    }).formatToParts(at);
  }
  const get = (t) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    every: slot.every,
    weekday: get("weekday"),
    time: `${get("hour")}:${get("minute")} ${get("dayPeriod").toLowerCase()}`,
    zone: zoneName(tz, at),
  };
}

/** The footer's first words: why this mail came, and when the next one
 *  does. The facts behind each line are the kind's recipients and its
 *  schedule (docs/email); this only says them. */
function whyLine(kind, timezone = "UTC", now = new Date()) {
  const t = sendTime(kind, timezone, now);
  const on = t ? `on ${t.weekday}s at ${t.time} ${t.zone}` : "";
  switch (kind) {
    case "collector_activity":
      return `You get this ${on}, while you run a collector.`;
    case "digest_daily":
      return t
        ? `You get this each day at ${t.time} ${t.zone}, after a day when someone you follow played or posted, you did, or your clan finished a race. Turn it off in Manage emails.`
        : "You get this each day after a day with news. Turn it off in Manage emails.";
    case "tracking_report":
      return `You get this ${on || "weekly"}, after a week when someone you follow played or posted, you did, or your clan had news. Turn it off in Manage emails.`;
    case "digest_season":
      return t
        ? `You get this when a new season starts, at ${t.time} ${t.zone} on its first day, after a season when someone you follow played or posted, you did, or your clan had news. Turn it off in Manage emails.`
        : "You get this when a new season starts. Turn it off in Manage emails.";
    case "clan_actions_waiting":
      return "You get this when an action in your clan waits for your decision.";
    case "feedback_answer":
      return "You get this when Elixir’s maintainer answers feedback you filed and you have not read the answer yet.";
    case "activity_today":
      return "You get this at most once a day, in the evening, when people cheered your play or followed you and you have not seen it in Elixir yet.";
    case "year_recap_ready":
      return "You get this mail once, when your year in Elixir is ready.";
    case "login":
      return "You get this because someone asked to sign in to Elixir with this address.";
    case "welcome":
      return "Sent once when your Elixir account is ready.";
    case "owner_notify":
      return "You get this because you run this Elixir.";
    default:
      return "You get this because it is on for your Elixir account.";
  }
}

/** The short id a footer shows: a person can quote it, and the link carries
 *  the whole id. */
const shortMailId = (id) => String(id ?? "").slice(0, 6);

// The footer's hrefs are Elixir's own URLs (the manage page, the signed
// one-click link, the send's record), printed as built.
const footLink = (href, text, extra = "") =>
  `<a href="${href}" style="color:${M.muted};${extra}">${text}</a>`;

/**
 * The page around a mail's body.
 *
 *  - kind: names the source (MAIL_SOURCE) and the footer's why-line.
 *  - title/subtitle: html (the caller escapes); a mail with no title
 *    (the sign-in code) leads with its body.
 *  - preheader: the hidden inbox preview, the same string the renderer
 *    returns as `preheader`. Its span's style starts `display:none`,
 *    which is how htmlToText drops it from the text part.
 *  - why: the footer's first line; defaults to whyLine(kind, timezone).
 *  - manage: {url, unsubscribe} on a bulk kind: the manage page and the
 *    one-click turn-off, already tagged as the caller wants. Transactional
 *    mail has none, and never an unsubscribe.
 *  - send: {id, record, report} when the send has an id. The footer shows
 *    the first six characters; the link carries the whole id.
 *  - pixel: the open pixel's tag, or "".
 */
export function mailShell({
  kind,
  docTitle,
  title = "",
  subtitle = "",
  preheader = "",
  body,
  why = null,
  source = null,
  timezone = "UTC",
  manage = null,
  send = null,
  pixel = "",
}) {
  const src = source ?? MAIL_SOURCE[kind] ?? { product: "Elixir", when: "" };
  const sourceLabel = src.product;
  const head = title
    ? `<h1 style="margin:0;font-family:${DISPLAY_FONT};font-size:24px;line-height:1.3;font-weight:400;color:${M.ink};">${title}</h1>
        ${subtitle ? `<p style="margin:6px 0 22px;font-family:${FONT};font-size:14px;line-height:1.5;color:${M.faint};">${subtitle}</p>` : `<div style="height:18px;line-height:18px;font-size:0;">&nbsp;</div>`}`
    : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark light"><meta name="supported-color-schemes" content="dark light"><title>${esc(docTitle ?? "Elixir")}</title>${FONT_FACES}</head>
<body style="margin:0;padding:0;background-color:${M.bg};-webkit-text-size-adjust:100%;">
<span style="display:none!important;visibility:hidden;opacity:0;color:transparent;height:0;width:0;max-height:0;max-width:0;overflow:hidden;mso-hide:all;">${esc(preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${M.bg}" style="background-color:${M.bg};"><tr><td align="center" style="padding:24px 12px 28px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">
  <tr><td style="padding:0 4px 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
      <td width="36" valign="middle" style="width:36px;"><img src="${LOGO_URL}" alt="" width="36" height="36" style="display:block;width:36px;height:36px;border:0;outline:none;text-decoration:none;" /></td>
      <td valign="middle" style="padding-left:12px;font-family:${DISPLAY_FONT};font-size:20px;line-height:1.2;font-weight:400;color:${M.gold};">Elixir</td>
      <td align="right" valign="middle"><span style="font-family:${FONT};font-size:14px;color:${M.faint};">${esc(sourceLabel)}</span></td>
    </tr></table>
  </td></tr>
  <tr><td bgcolor="${M.panel}" style="background-color:${M.panel};border:1px solid ${M.edge};border-radius:8px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
      <tr><td style="padding:24px 20px;overflow-wrap:anywhere;">
        ${head}
        ${body}
      </td></tr>
    </table>
  </td></tr>
  <tr><td style="padding:20px 20px 0;font-family:${FONT};font-size:12px;line-height:1.6;color:${M.faint};overflow-wrap:anywhere;">
    <p style="margin:0 0 8px;">${esc(why ?? whyLine(kind, timezone))}</p>
    ${
      manage || send
        ? `<p style="margin:0 0 8px;">${[
            manage ? footLink(manage.unsubscribe, "Turn off this mail") : null,
            manage ? footLink(manage.url, "Manage emails") : null,
            send ? footLink(send.report, "Send feedback") : null,
            send
              ? footLink(send.record, `Mail ${esc(shortMailId(send.id))}`)
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}</p>`
        : ""
    }
    <p style="margin:0;font-size:12px;">${esc(DISCLAIMER)}</p>
  </td></tr>
</table></td></tr></table>${pixel}</body></html>`;
}

/** Inline components every kind draws from. `T` tags a link into the
 *  site with the mail's campaign (render.mjs); the relay's transactional
 *  mail passes none and its links stay bare. */
export function mailParts(T = (u) => u) {
  const p = (html, { color = M.muted, size = 16, mb = 12, extra = "" } = {}) =>
    `<p style="margin:0 0 ${mb}px;font-family:${FONT};font-size:${size}px;line-height:1.6;color:${color};${extra}">${html}</p>`;
  const small = (html, extra = "") =>
    `<p style="margin:8px 0 0;font-family:${FONT};font-size:12px;line-height:1.55;color:${M.faint};${extra}">${html}</p>`;
  const h2 = (text, right = "") =>
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 12px;"><tr>
      <td><h2 style="margin:0;font-family:${FONT};font-size:20px;line-height:1.35;font-weight:700;color:${M.ink};">${esc(text)}</h2>
      ${right ? `<div style="margin-top:3px;font-family:${FONT};font-size:12px;line-height:1.5;color:${M.faint};">${right}</div>` : ""}</td></tr></table>`;
  const link = (url, text, extra = "") =>
    `<a href="${esc(T(url))}" style="color:${M.link};text-decoration:none;${extra}">${text}</a>`;
  /** One primary link. The text alternative prints its destination;
   *  HTML readers can copy the button's link without a duplicate URL. */
  const button = (label, url, { tag = true } = {}) => {
    const href = tag ? T(url) : url;
    return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 8px;max-width:100%;"><tr><td bgcolor="${M.action}" style="background-color:${M.action};border-radius:8px;">
      <a href="${esc(href)}" target="_blank" style="display:inline-block;padding:13px 20px;font-family:${FONT};font-size:16px;line-height:1.4;font-weight:700;color:${M.actionOn};text-decoration:none;border-radius:8px;">${esc(label)}</a></td></tr></table>`;
  };
  /** A rounded box on the panel (a deck, a battle, an action). */
  const box = (inner, { pad = "16px", mt = 0 } = {}) =>
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:${mt}px;"><tr><td bgcolor="${M.box}" style="background-color:${M.box};border-radius:8px;padding:${pad};">${inner}</td></tr></table>`;
  /** The coverage note: what the mail could and could not see. */
  const cov = (html) =>
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;"><tr><td style="border-left:2px solid ${M.edge};padding:0 0 0 12px;font-family:${FONT};font-size:12px;line-height:1.55;color:${M.faint};">${html}</td></tr></table>`;
  /** Rows: a title, a line under it, an optional right-hand cell; a
   *  hairline between them. `mark` is a small coloured square, the
   *  mail's stand-in for the board's icons (no SVG in mail). */
  const rows = (items) =>
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${items
      .map(
        (it, i) =>
          `<tr>${it.mark ? `<td width="18" valign="top" style="width:18px;padding:${i ? 14 : 4}px 0 0;"><div style="width:10px;height:10px;border-radius:3px;background-color:${it.mark};font-size:0;line-height:0;">&nbsp;</div></td>` : ""}<td valign="top" style="overflow-wrap:anywhere;padding:${i ? 10 : 0}px 0 10px;${i < items.length - 1 ? `border-bottom:1px solid ${M.row};` : ""}">
        <div style="font-family:${FONT};font-size:16px;font-weight:600;line-height:1.4;color:${M.ink};">${it.title}</div>
        ${it.text ? `<div style="font-family:${FONT};font-size:14px;line-height:1.5;color:${M.muted};margin-top:2px;">${it.text}</div>` : ""}</td>${it.right != null ? `<td align="right" valign="top" style="padding:${i ? 10 : 0}px 0 10px 10px;white-space:nowrap;font-family:${FONT};font-size:14px;color:${M.muted};${i < items.length - 1 ? `border-bottom:1px solid ${M.row};` : ""}">${it.right}</td>` : ""}</tr>`,
      )
      .join("")}</table>`;
  return { p, small, h2, link, button, box, cov, rows };
}
