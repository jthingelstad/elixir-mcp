/** The renderer: facts in, {subject, preheader, html} out, for the six
 *  product kinds. Every kind sits in the one mail shell (shell.mjs), the
 *  same one the relay's sign-in code and welcome use: the logo and the
 *  wordmark, a product label, one quiet panel, and the
 *  footer that carries the turn-off link, the short mail id and the
 *  disclaimer. Tables and inline styles only; a name opens the
 *  page that is this reader's door to it (make); the coverage note comes
 *  last. Dark only, by decision
 *  (Jamie, 2026-09-18, from the gallery). Each renderer hands the shell
 *  the same preheader it returns, so the inbox preview and the record of
 *  the send are one string. */
import shell from "@elixir-mcp/ui/shell.json" with { type: "json" };
import { pixelPath, pixelTag } from "./pixel.mjs";
import { SITE, FONT, MONO, M, esc, mailShell, mailParts } from "./shell.mjs";
import { monthDayAt, whenAt } from "@elixir-mcp/ui/time";
import { cardImg } from "./cards.mjs";
import { deckDisplayCards } from "@elixir-mcp/ui/deck-display";
import { memberPostUrl } from "@elixir-mcp/posts/paths";
import {
  compactSitting,
  deckCaption,
  modeChips,
  sessionChips,
  sessionHeadline,
  signedCount,
  trophyNet,
} from "@elixir-mcp/ui/session-story";
import {
  digestActivity,
  digestPostCount,
  isDigestPost,
} from "./digest-activity.mjs";
import { MAIL_PATHS } from "./paths.mjs";

export const KIND_LABELS = {
  clan_report: "Clan report",
  arena_week: "Your week in the Arena",
  digest_daily: "Daily brief",
  tracking_report: "Weekly recap",
  digest_season: "Season recap",
  collector_activity: "Collector activity",
  milestone: "Milestones",
  clan_actions_waiting: "Clan actions waiting",
  feedback_answer: "Answers to your feedback",
  activity_today: "Cheers on your play",
  year_recap_ready: "Your 2026 is ready",
};

/** The family's apps: a family app's own mail links back to it, and
 *  those links carry the campaign tag too (2026-09-25). Read from the
 *  kit's product manifest, the list the top bar draws: Elixir's own origin
 *  (Clan, part of Elixir, at /clan since 2026-09-28) and every
 *  product's own, so a product added there is tagged here too. */
const FAMILY_ORIGINS = [
  ...new Set([
    shell.origin,
    ...shell.products.map(
      (p) => new URL(p.href ?? p.path, shell.origin).origin,
    ),
  ]),
];

const n = (v) => (v == null ? "—" : Number(v).toLocaleString("en-US"));
const plural = (k, one, many = `${one}s`) => `${n(k)} ${k === 1 ? one : many}`;
const signed = (v) =>
  v == null ? "—" : v > 0 ? `+${n(v)}` : v < 0 ? `−${n(-v)}` : "0";
const pct = (v) => (v == null ? "—" : `${Math.round(v * 100)}%`);
// A player's name opens their player page for every reader (Jamie,
// 2026-11-12, #764: "Yes, one page"): /home/player/<tag without #> (apps/web
// lib/player.js). A clan's name still opens Clan or its record per reader
// (make: clanDoor).
const tagPath = (tag) =>
  encodeURIComponent(String(tag ?? "").replace(/^#/, ""));
const playerUrl = (tag) => `${SITE}/home/player/${tagPath(tag)}`;
// A clan's Feed: Clan for its members, the clan directory searched for it
// for anyone else (apps/web src/clan/App.jsx, 2026-11-12).
const clanUrl = (tag) => `${SITE}/clan/${tagPath(tag)}/feed`;
// Clan's own pages (apps/web src/clan/routes.jsx): the tag without its #.
const clanPageUrl = (tag, page) => `${SITE}/clan/${tagPath(tag)}/${page}`;
// The footer links a sent mail's record by its id, and Send feedback opens
// feedback with the mail attached (Jamie, 2026-09-19: "something not right?
// send feedback", one click). The send id is a product identifier, not a
// tracking one (ENGINEERING, "Product identifiers versus measurement"), so
// these links are tagged like every other link into the site; the page
// reports itself to analytics as its kind, never which record.
const sentMailUrl = (sendId, { report = false } = {}) =>
  report ? MAIL_PATHS.report(sendId) : MAIL_PATHS.record(sendId);

/** Links into the site carry the campaign tag Tinylytics reads
 *  (utm_source=email, utm_medium=<kind>, utm_campaign=<kind>-<period>),
 *  so the site's own cookieless analytics can say which mail brought
 *  someone in and to what. No pixel, no redirector: the tag is on the
 *  link, the count happens on the page (docs/email). */
export function tagLink(url, campaign) {
  if (!campaign || !FAMILY_ORIGINS.some((o) => url.startsWith(`${o}/`)))
    return url;
  const u = new URL(url);
  u.searchParams.set("utm_source", "email");
  u.searchParams.set("utm_medium", campaign.kind);
  u.searchParams.set("utm_campaign", `${campaign.kind}-${campaign.period}`);
  return u.toString();
}

function make(
  campaign = null,
  {
    pixel = true,
    timezone = "UTC",
    memberClans = [],
    now = Date.now(),
    playerVerifications = {},
  } = {},
) {
  // A clan's door is chosen per reader (structure, Mail links; A22, Q4): the
  // facts are the same for everyone a report goes to, so the choice is made
  // here and never stored. A render with no reader context (a page's preview,
  // an old send's replay) falls through to the record pages, which open for
  // anyone signed in. A player's name has one door for everyone (#764).
  const isMember = (clanTag) => memberClans.includes(clanTag);
  const playerDoor = (tag) => playerUrl(tag);
  const clanDoor = (tag) =>
    isMember(tag) ? clanPageUrl(tag, "war") : clanUrl(tag);
  // The member pages' one clock (packages/ui/time), so a mail and the
  // page it links to name a moment the same way: "Sat 8:42 pm" within a
  // week, "Fri Oct 23, 5:07 pm" older.
  const dayTime = (m) =>
    m?.at ? whenAt(m.at, timezone, { now }) : (m?.when ?? "");
  const date = (iso) => (iso ? monthDayAt(iso, timezone) : "");
  const T = (url) => tagLink(url, campaign);
  const verifiedMark = (tag) =>
    playerVerifications[tag] === true
      ? ` <span role="img" aria-label="Verified player" title="Verified player" style="color:${M.gold};font-size:14px;">✓</span>`
      : "";
  const P = (tag, name) =>
    `<a href="${T(playerDoor(tag))}" title="${esc(tag)}" style="color:${M.link};text-decoration:none;font-weight:600;">${esc(name)}${verifiedMark(tag)}</a>`;
  const K = (tag, name, url = clanDoor(tag)) =>
    `<a href="${T(url)}" title="${esc(tag)}" style="color:${M.link};text-decoration:none;font-weight:600;">${esc(name)}</a>`;
  const parts = mailParts(T);
  // A paragraph: extra CSS as a string, or the part's own options
  // ({size, color, mb, extra}).
  const p = (html, opt = "") =>
    parts.p(html, typeof opt === "string" ? { extra: opt } : opt);
  const { h2, small, box, rows, link } = parts;
  const list = (items) =>
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 0;">${items
      .map(
        (it) =>
          `<tr><td valign="top" style="font-family:${FONT};font-size:14px;color:${M.faint};padding:3px 8px 3px 0;">•</td><td style="font-family:${FONT};font-size:14px;line-height:1.5;color:${M.muted};padding:3px 0;">${it}</td></tr>`,
      )
      .join("")}</table>`;
  const button = (label, url) => parts.button(label, url);
  const cov = (text) => parts.cov(text);

  /** The shell, with this mail's links: the manage page and the one-click
   *  turn-off, the send's record, the open pixel. */
  function shell({
    kind,
    title,
    docTitle = null,
    subtitle,
    preheader,
    body,
    why = null,
    source = null,
    links,
  }) {
    const id = links.send_id;
    return mailShell({
      kind,
      docTitle: docTitle ?? String(title ?? "").replace(/<[^>]+>/g, ""),
      title,
      subtitle,
      preheader,
      body,
      why,
      source,
      timezone,
      manage: {
        url: T(links.manage),
        unsubscribe: links.unsubscribe,
      },
      send: id
        ? {
            id,
            record: T(sentMailUrl(id)),
            report: T(sentMailUrl(id, { report: true })),
          }
        : null,
      pixel:
        campaign && pixel
          ? pixelTag(pixelPath(campaign.kind, campaign.period))
          : "",
    });
  }
  return {
    T,
    P,
    verifiedMark,
    K,
    p,
    h2,
    small,
    list,
    button,
    cov,
    box,
    rows,
    link,
    shell,
    dayTime,
    date,
    isMember,
    clanDoor,
    timezone,
  };
}

/** A record: wins blue, losses rose, everywhere Elixir draws one. */
const recHtml = (w, l) =>
  `<span style="font-family:${MONO};font-weight:700;white-space:nowrap;"><span style="color:${M.win};">${n(w)}</span><span style="color:${M.faint};">–</span><span style="color:${M.loss};">${n(l)}</span></span>`;

// ---------------------------------------------------------------- kinds

/** Free text as a sentence: one full stop, never two. A moment's text
 *  is already a sentence ("took Arrows Mastery to level 10."), and a
 *  mail that joined two and added its own printed "10.." (Jamie's
 *  friends mail, 2026-10-07). Join clauses, then end the sentence once. */
const clause = (s) =>
  String(s ?? "")
    .trim()
    .replace(/[.\s]+$/, "");
const sentence = (s) => {
  const t = String(s ?? "").trim();
  return !t || /[.!?…]$/.test(t) ? t : `${t}.`;
};

/** The week's small firsts as counts ("3 cards unlocked, 2 badge
 *  levels"): card unlocks and badge levels no longer mail on their own
 *  (Jamie, 2026-10-08), so the weekly mail says how many. A legendary
 *  badge mails as a milestone and is no longer counted; an issue stored
 *  before then carries legendary_badges and renders it as before. */
function progressText(p) {
  if (!p) return "";
  const k = (v, one, many) => (v ? `${n(v)} ${v === 1 ? one : many}` : null);
  return [
    k(p.cards_unlocked, "card unlocked", "cards unlocked"),
    k(p.badge_levels, "badge level", "badge levels"),
    k(p.legendary_badges, "legendary badge", "legendary badges"),
  ]
    .filter(Boolean)
    .join(", ");
}

// A reader's own Timeline (Home's feed until 2026-11-17): every moment,
// newest first, the small ones the mail only counts.
const timelineUrl = () => `${SITE}/timeline`;

/** A sentence's first letter in capitals. */
const capFirst = (t) => (t ? `${t.charAt(0).toUpperCase()}${t.slice(1)}` : t);

/** A clan on the digest: a headline and at most three bullets, the
 *  clan sentence's own clauses in its own order, the rest counted with a
 *  link to the clan (2026-10-08). An issue stored before then has the
 *  sentence as one line. */
function clanBlock(k, c) {
  if (k.headline == null) return esc(k.line ?? "");
  const more = k.more
    ? c.small(
        `${c.link(c.clanDoor(k.tag), `${n(k.more)} more`)} on the clan’s page.`,
        "margin-top:2px;",
      )
    : "";
  return `<div>${esc(sentence(capFirst(k.headline)))}</div>${k.bullets?.length ? c.list(k.bullets.map((b) => esc(capFirst(clause(b))))) : ""}${more}`;
}

/** A post's words as the player wrote them, in a quiet quote. */
const quote = (words) =>
  `<div style="margin:6px 0 0;padding:2px 0 2px 10px;border-left:2px solid ${M.gold};font-family:${FONT};font-size:14px;line-height:1.5;color:${M.ink};">“${esc(words)}”</div>`;

/** One item of the digest: a post's words and attachments or the timeline's
 *  sentence, and the member post or battle destination. Every
 *  string is escaped here, at its output (DECISIONS "A name is escaped
 *  at its output"). */
function digestItem(it, c) {
  const when = it.at
    ? c.small(esc(c.dayTime({ at: it.at })), "margin-top:4px;")
    : "";
  const member =
    typeof it.member_path === "string" &&
    /^\/home\/item\/tl_[a-f0-9]{20}\?/.test(it.member_path)
      ? `${SITE}${it.member_path}`
      : null;
  if (it.kind === "post") {
    const url = member ?? memberPostUrl(it.post?.id);
    const cards = it.post?.deck?.cards ?? it.post?.cards ?? [];
    return `<div style="font-family:${FONT};font-size:14px;line-height:1.5;color:${M.muted};margin-top:12px;">${esc(it.post?.question ? "Question" : "Post")}</div>${when}${it.words ? quote(it.words) : ""}${it.post?.moment ? `<div style="font-family:${FONT};font-size:14px;line-height:1.5;margin-top:8px;">${esc(it.post.moment.text)}${c.small(esc(c.dayTime({ at: it.post.moment.at })))}</div>` : ""}${cards.length ? deckRow(cards, { names: true, slots: Boolean(it.post?.deck) }) : ""}${it.post?.deck?.label ? c.small(esc(it.post.deck.label)) : ""}${url ? `<div style="margin-top:8px;">${c.link(url, it.post?.question ? "Read and reply" : "Open post", `display:inline-block;min-height:44px;line-height:44px;font-family:${FONT};font-size:14px;font-weight:600;`)}</div>` : ""}`;
  }
  const battle = it.battle_url
    ? ` ${c.link(it.battle_url, "See the battle", "font-weight:600;")}`
    : "";
  return `<div style="font-family:${FONT};font-size:16px;line-height:1.5;color:${M.muted};margin-top:8px;">${esc(sentence(it.text))}${battle}</div>${when}${it.words ? quote(it.words) : ""}${member ? `<div style="margin-top:4px;">${c.link(member, "Open item and comments", `display:inline-block;min-height:44px;line-height:44px;font-family:${FONT};font-size:14px;font-weight:600;`)}</div>` : ""}`;
}

/** A sitting's own page on Elixir's origin, or null: the path the issue
 *  stored (session-story's sessionPathOf), never anything else. */
const sittingUrl = (path) =>
  typeof path === "string" &&
  /^\/home\/player\/[^/?#]+\/session\/[^/?#]+(\?|$)/.test(path)
    ? `${SITE}${path}`
    : null;

/** Up to eight cards in a row, the art as mirrored (never altered;
 *  width and height scale it), equal cells so the row fits a phone.
 *  Posts add a visible name caption for clients with images blocked;
 *  sittings keep the existing named-image alternative. */
const deckRow = (cards, { names = false, slots = true } = {}) => {
  const shown = (slots ? deckDisplayCards(cards) : cards).slice(0, 8);
  if (!shown.length) return "";
  const width = 100 / shown.length;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:8px;max-width:${Math.min(360, shown.length * 45)}px;"><tr>${shown
    .map(
      (card) =>
        `<td width="${width}%" valign="top" style="width:${width}%;padding:0 2px;font-family:${FONT};font-size:11px;line-height:1.3;color:${M.muted};">${cardImg(card, 42, { radius: 4, decorative: names })}</td>`,
    )
    .join(
      "",
    )}</tr></table>${names ? `<div style="margin-top:4px;font-family:${FONT};font-size:12px;line-height:1.5;color:${M.faint};">${shown.map((card) => esc(card.name ?? String(card.id))).join(" · ")}</div>` : ""}`;
};

/** A sitting in the digest, as the web's session card tells it
 *  (2026-11-16, @elixir-mcp/ui/session-story): the headline from its
 *  facts, linked to its own page; then the figures (record, trophies,
 *  when), the chips as plain text, and the deck played most with the other
 *  decks named. One or two battles is one line. `art` draws the deck's
 *  eight cards (one sitting a person, to keep the mail light). Every
 *  string is escaped here. */
function digestSitting(sit, c, { art = false, brief = false } = {}) {
  const f = sit.facts ?? {};
  const url = sittingUrl(sit.path);
  const head = esc(sessionHeadline(f));
  const title = url ? c.link(url, head, "font-weight:700;") : head;
  const net = trophyNet(f);
  const netHtml = (v) =>
    `<span style="color:${v > 0 ? M.win : v < 0 ? M.loss : M.faint};white-space:nowrap;">${esc(signedCount(v))} trophies</span>`;
  const when = sit.at ? esc(c.dayTime({ at: sit.at })) : "";
  const caption = deckCaption(f);
  const dot = ` <span style="color:${M.dim};">·</span> `;
  if (brief && !compactSitting(f))
    return `<div style="font-family:${FONT};font-size:14px;line-height:1.5;color:${M.faint};margin-top:8px;">${title}${net !== null ? ` ${netHtml(net)}` : ""}${when ? `${dot}${when}` : ""}</div>`;
  if (compactSitting(f)) {
    const tail = [
      ...modeChips(f).map((x) => esc(x.text)),
      caption ? esc(caption.label) : null,
      when || null,
    ].filter(Boolean);
    return `<div style="font-family:${FONT};font-size:14px;line-height:1.5;color:${M.faint};margin-top:8px;">${title}${net !== null ? ` ${netHtml(net)}` : ""}${tail.length ? `${dot}${tail.join(dot)}` : ""}</div>`;
  }
  const figures = [
    recHtml(f.won ?? 0, f.lost ?? 0),
    (f.drawn ?? 0) > 0 ? `${n(f.drawn)} drawn` : null,
    net !== null ? netHtml(net) : null,
    when || null,
  ].filter(Boolean);
  const chips = [...sessionChips(f, sit.scores ?? null), ...modeChips(f)];
  const deck =
    art && sit.deck?.cards?.length && sit.deck.label === caption?.label
      ? deckRow(sit.deck.cards)
      : "";
  const captionHtml = caption
    ? `<div style="font-family:${FONT};font-size:13px;line-height:1.5;color:${M.faint};margin-top:${deck ? 4 : 2}px;"><strong style="color:${M.muted};">${esc(caption.label)}</strong>${caption.count ? ` · ${esc(caption.count)}` : ""}${caption.more ? ` · ${esc(caption.more)}` : ""}</div>`
    : "";
  return `<div style="margin-top:12px;padding:0 0 0 10px;border-left:2px solid ${M.row};">
      <div style="font-family:${FONT};font-size:16px;line-height:1.4;">${title}</div>
      <div style="font-family:${FONT};font-size:13px;line-height:1.5;color:${M.faint};margin-top:2px;">${figures.join(dot)}</div>
      ${chips.length ? `<div style="font-family:${FONT};font-size:13px;line-height:1.5;color:${M.muted};margin-top:2px;">${chips.map((x) => esc(x.text)).join(dot)}</div>` : ""}
      ${deck}${captionHtml}
    </div>`;
}

/** A person's sittings: each as above, the deck's art on their biggest
 *  one, and how many more on their page. `mode` is the digest's budget
 *  for this person (digest): "full", "full" without `art`, "brief" (each
 *  sitting one line) or "count" (one line linking their page). */
function digestSittings(x, c, { mode = "full", art = true } = {}) {
  const list = Array.isArray(x.sittings) ? x.sittings : [];
  if (!list.length) return "";
  if (mode === "count") {
    const all = list.length + (x.more_sittings ?? 0);
    return c.small(
      `${n(all)} ${all === 1 ? "session" : "sessions"} on ${c.link(playerUrl(x.tag), "their page")}.`,
      "margin-top:6px;",
    );
  }
  let lead = -1;
  list.forEach((sit, i) => {
    const b = sit.facts?.battles ?? 0;
    if (
      !compactSitting(sit.facts ?? {}) &&
      sit.deck?.cards?.length &&
      (lead < 0 || b > (list[lead].facts?.battles ?? 0))
    )
      lead = i;
  });
  const more = x.more_sittings
    ? c.small(
        `${n(x.more_sittings)} more ${x.more_sittings === 1 ? "session" : "sessions"} on ${c.link(playerUrl(x.tag), "their page")}.`,
        "margin-top:6px;",
      )
    : "";
  return `${list
    .map((sit, i) =>
      digestSitting(sit, c, {
        art: art && mode === "full" && i === lead,
        brief: mode === "brief",
      }),
    )
    .join("")}${more}`;
}

/** A post can stand on its own even when the digest has no recorded play. */
function digestRecord(person, separator) {
  if (!person.battles)
    return digestPostCount(person) ? "" : "No battles recorded";
  return [
    plural(person.sessions, "session"),
    plural(person.battles, "battle"),
    recHtml(person.wins, person.losses),
  ].join(separator);
}

function digestPerson(x, c, sittings = {}) {
  const trophies = x.trophies
    ? `${n(x.trophies.to)} trophies${x.trophies.to !== x.trophies.from ? ` (${signed(x.trophies.to - x.trophies.from)})` : ""}`
    : "";
  const record = [digestRecord(x, " · "), trophies]
    .filter(Boolean)
    .join("<br>");
  const progress = progressText(x.progress);
  const more = x.more_items
    ? c.small(
        `${n(x.more_items)} more on ${c.link(timelineUrl(), "your timeline")}.`,
        "margin-top:4px;",
      )
    : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:16px;"><tr><td style="padding:16px 0 0;border-top:1px solid ${M.row};overflow-wrap:anywhere;">
    <div style="font-family:${FONT};font-size:16px;line-height:1.5;font-weight:700;">${c.P(x.tag, x.name)}${x.nickname ? ` <span style="font-weight:400;color:${M.faint};">(${esc(x.nickname)})</span>` : ""}</div>
    ${x.clanmate ? `<div style="font-family:${FONT};font-size:12px;line-height:1.5;color:${M.faint};">In ${c.K(x.clanmate.tag, x.clanmate.name ?? x.clanmate.tag)}</div>` : ""}
    ${(x.items ?? []).map((it) => digestItem(it, c)).join("")}
    ${digestSittings(x, c, sittings)}
    ${progress ? c.small(esc(sentence(capFirst(progress))), "margin-top:8px;") : ""}
    ${record ? c.small(record, "margin-top:8px;") : ""}${more}
  </td></tr></table>`;
}

/** The digest's budget for its people (2026-11-16, Codex on #1084): Gmail
 *  clips a message past about 102 KB of HTML, hiding the rest and the
 *  footer's turn-off link. People are drawn in order; each one's sittings
 *  are full while the people drawn so far stay under FULL_BYTES (the deck's
 *  art for the first ART_PEOPLE), one line each under BRIEF_BYTES, and a
 *  count with a link to their page past that. Past ITEMS_BYTES, a person's
 *  items are counted too, "N more on your timeline", as the mail already
 *  counts what it leaves out: long battle posts alone could pass the clip. */
const DIGEST_BUDGET = {
  FULL_BYTES: 40_000,
  BRIEF_BYTES: 60_000,
  ITEMS_BYTES: 75_000,
  ART_PEOPLE: 3,
};

/** HTML as Gmail counts it: UTF-8 bytes, not string length (a CJK
 *  post is three bytes a character; Codex on #1085). */
const bytes = (html) => Buffer.byteLength(html, "utf8");

function digestPeople(people, c) {
  let used = 0;
  let art = 0;
  return people
    .map((x) => {
      const has = Array.isArray(x.sittings) && x.sittings.length > 0;
      const tries = [
        {
          mode: "full",
          art: art < DIGEST_BUDGET.ART_PEOPLE,
          under: DIGEST_BUDGET.FULL_BYTES,
        },
        { mode: "brief", under: DIGEST_BUDGET.BRIEF_BYTES },
      ];
      let html = null;
      for (const t of has ? tries : []) {
        const out = digestPerson(x, c, t);
        if (used + bytes(out) <= t.under) {
          html = out;
          if (t.mode === "full" && t.art && out.includes("<img")) art += 1;
          break;
        }
      }
      html ??= digestPerson(x, c, { mode: has ? "count" : "full" });
      if (used + bytes(html) > DIGEST_BUDGET.ITEMS_BYTES && x.items?.length)
        html = digestPerson(
          {
            ...x,
            post_count: digestPostCount(x),
            items: [],
            more_items: x.items.length + (x.more_items ?? 0),
          },
          c,
          { mode: has ? "count" : "full" },
        );
      used += bytes(html);
      return html;
    })
    .join("");
}

function digestPreview(people) {
  for (const person of people) {
    const quote = (person.items ?? []).find(
      (it) => isDigestPost(it) && it.words,
    );
    if (quote) return `${person.name}: “${quote.words}”`;
  }
  return sentence(
    people
      .filter((x) => x.battles > 0)
      .slice(0, 4)
      .map((x) => `${x.name} ${plural(x.battles, "battle")}`)
      .join(", "),
  );
}

function digestYou(you, c) {
  const record = sentence(
    [
      digestRecord(you, ", "),
      you.trophies && you.trophies.to !== you.trophies.from
        ? `${signed(you.trophies.to - you.trophies.from)} trophies`
        : "",
    ]
      .filter(Boolean)
      .join(", "),
  );
  const alts = you.alts ?? [];
  const withAlts = alts.length
    ? `With ${alts.map((a) => `${c.P(a.tag, a.name)} (${n(a.battles)})`).join(" and ")}.`
    : "";
  const intro = [record, withAlts].filter(Boolean).join(" ");
  const items = [intro, ...(you.items ?? []).map((it) => digestItem(it, c))]
    .filter(Boolean)
    .join("<br>");
  return `${items}${you.progress ? c.small(esc(sentence(capFirst(progressText(you.progress)))), "margin-top:4px;") : ""}${alts
    .filter((a) => a.items?.length || a.progress)
    .map(
      (a) =>
        `<div style="margin-top:8px;font-family:${FONT};font-size:16px;font-weight:600;color:${M.ink};">${c.P(a.tag, a.name)}</div>${(a.items ?? []).map((it) => digestItem(it, c)).join("")}${a.progress ? c.small(esc(sentence(capFirst(progressText(a.progress)))), "margin-top:4px;") : ""}`,
    )
    .join("")}`;
}

/** How each digest names its stretch (2026-11-26, three emails): the
 *  word for the span, and the mail's title. */
const DIGEST_SPAN = {
  digest_daily: { span: "day", title: "Your day in Elixir" },
  tracking_report: { span: "week", title: "Your week in Elixir" },
  digest_season: { span: "season", title: "Your season in Elixir" },
};

/** The three digests of the people you follow (#767; three emails since
 *  2026-11-26): who played and posted, what they reached, the clans
 *  around the reader and their own stretch, for a day, a week or a
 *  season. One composition; the kind names the stretch. An issue stored
 *  by the friends mail before 2026-11-12 is served from its archived HTML
 *  (send records), never re-rendered here. */
const digestOf = (kind) => (f, c) => digest(kind, f, c);

function digest(kind, f, c) {
  const { span, title: spanTitle } = DIGEST_SPAN[kind];
  const people = f.people ?? [];
  const activity = f.followed_activity ?? digestActivity(people);
  const parts = [];
  if (activity.posters)
    parts.push(
      `${plural(activity.posts, "post")} from ${plural(activity.posters, "player")}`,
    );
  if (activity.players)
    parts.push(
      `${plural(activity.battles, "battle")} from ${plural(activity.players, "player")}`,
    );
  if (!parts.length)
    parts.push(
      `Updates from ${plural(people.length + (f.more_people ?? 0), "player")}`,
    );
  const summary = parts.join(" · ");
  // Keep each count with its players when a phone wraps the opening line.
  const summaryHtml = parts
    .map(
      (part) =>
        `<span style="display:inline-block;max-width:100%;">${esc(part)}</span>`,
    )
    .join(" · ");
  const from = people.length
    ? `${c.h2("From people you follow", `${n(people.length + (f.more_people ?? 0))}${f.account_follow_posts ? "" : ` of ${n(f.following ?? 0)}`} had something this ${span}`)}${digestPeople(people, c)}${
        f.more_people
          ? c.small(
              `${n(f.more_people)} more ${f.more_people === 1 ? "person" : "people"} you follow had something; ${c.link(`${SITE}/timeline`, "your Timeline")} has them all.`,
            )
          : ""
      }`
    : "";
  const you = f.you;
  const around = [
    ...(f.clans ?? []).map((k) => ({
      title: `${c.K(k.tag, k.name)}${you?.clan?.tag === k.tag ? `<span style="font-weight:400;color:${M.faint};">, your clan</span>` : ""}`,
      text: clanBlock(k, c),
      mark: M.link,
    })),
    ...(you
      ? [
          {
            title: `You, ${c.P(you.tag, you.name)}`,
            text: digestYou(you, c),
            mark: M.ok,
          },
        ]
      : []),
  ];
  const body = `${from}
    ${around.length ? `${c.h2("Around you")}${c.rows(around)}` : ""}
    ${c.button("Open your Timeline", `${SITE}/timeline`)}
    ${c.small(`Anyone with a player tag can be followed: ${c.link(`${SITE}/home/find`, "follow a friend")}. Everyone you follow: <a href="${c.T(MAIL_PATHS.players)}" style="color:${M.link};">Settings › Players</a>.`)}
    ${c.cov(esc(f.coverage ?? ""))}`;
  // The inbox preview: a post's words first, else who played.
  const lead = digestPreview(people);
  const preheader = lead
    ? lead.length > 140
      ? `${lead.slice(0, 139)}…`
      : lead
    : `Your ${span} in Elixir.`;
  const title = spanTitle;
  const since = c.date(f.window?.from);
  // The season recap names the season it closes (the game's own number).
  const seasonName = f.season?.id ? `Season ${n(f.season.id)}` : "";
  // With no one you follow in it, a clan's news names the clan (its
  // name is the clan's, never a person's); otherwise "your week".
  const clansOnly = !people.length && !you && (f.clans ?? []).length;
  return {
    subject: `${title}: ${people.length ? summary : clansOnly ? `${f.clans[0].name}${f.clans.length > 1 ? ` and ${n(f.clans.length - 1)} more` : ""}` : `your ${span}`}`,
    preheader,
    html: (links) =>
      c.shell({
        kind,
        title,
        subtitle: `${seasonName ? `${esc(seasonName)}<br>` : ""}${
          people.length
            ? `${summaryHtml}${since ? `<br>Since ${esc(since)}` : ""}`
            : `${since ? `Since ${esc(since)} · ` : ""}your ${span}`
        }`,
        preheader,
        body,
        links,
      }),
  };
}

/** A small markdown for the Top 100 body: headings, paragraphs, bold,
 *  bullet lists, pipe tables, links; player names in `players_index`
 *  become Browse links wherever they appear as text. */
function collectorSecurity(state) {
  return (
    {
      not_recorded:
        "Security status at this historical observation was not recorded.",
      signed:
        "Signed: reported binary matches a signed release named by Elixir.",
      dev_build:
        "Dev build: a local build, rather than a named signed release.",
      unverified: "Unverified: no binary hash reported.",
      mismatch:
        "Mismatch: reported binary hash does not match a named signed release for this version.",
    }[state] ?? "Unverified: no security report available."
  );
}

function collectorUpgrade(f, c) {
  const prefix = f.test ? "[Test replay] " : "";
  const subject = `${prefix}${f.name} upgraded: ${f.from_version} → ${f.to_version}`;
  const preheader = `${f.name} reported ${f.to_version}; previously ${f.from_version}.`;
  const release = f.release;
  const body = `${f.test ? c.cov("This is a test replay of a historical upgrade. No new upgrade was performed.") : ""}
    ${c.p(`Your collector <strong>${esc(f.name)}</strong> reported an upgrade from <strong>${esc(f.from_version)}</strong> to <strong>${esc(f.to_version)}</strong>.`)}
    ${c.small(`Seen ${esc(c.dayTime({ at: f.observed_at }))}.`)}
    ${c.h2("Security status")}${c.p(esc(collectorSecurity(f.signature_state)))}
    ${c.small("This uses the same self-reported version and binary hash as the collectors page. It does not prove the build is genuine.")}
    ${c.h2("Why this release")}${c.p(esc(release?.reason ?? "No upgrade reason was recorded. Elixir saw the installed version change; it cannot tell whether this host updated by itself or its operator changed it."))}
    ${release?.reason ? c.small("The reason above was supplied by the maintainer when naming this release; the installation mechanism on this host was not reported.") : ""}
    ${c.h2(release?.source_url?.includes("/compare/") ? "Changes between these releases" : "Target release changes")}${release?.changes ? c.p(esc(release.changes).replaceAll("\n", "<br>")) : c.p("Release notes were not recorded for this version.")}
    ${release?.release_url ? c.p(c.link(release.release_url, "Read the published release notes")) : ""}
    ${release?.source_url && release.source_url !== release.release_url ? c.p(c.link(release.source_url, "Read the source changes")) : ""}
    ${c.button("Open your collectors", MAIL_PATHS.collectors)}`;
  return {
    subject,
    preheader,
    html: (links) =>
      c.shell({
        kind: "collector_activity",
        title: `${f.test ? "Test: " : ""}${esc(f.name)} upgraded`,
        subtitle: `${esc(f.from_version)} → ${esc(f.to_version)}`,
        preheader,
        body,
        source: { product: "Collectors", when: f.test ? "Test" : "Upgrade" },
        why: "You get this when Elixir sees one of your collectors upgrade. This shares your collector email preference.",
        links,
      }),
  };
}

function collector(f, c) {
  if (f.event === "upgrade") return collectorUpgrade(f, c);
  const t = f.totals;
  const list = f.collectors ?? [];
  const k = list.length;
  // What each is doing now. An issue stored before 2026-10-01 carries
  // only the enrolment status, which is what it read then.
  const stateOf = (x) => x.state ?? x.status;
  const count = (...states) =>
    list.filter((x) => states.includes(stateOf(x))).length;
  const running = count("active", "probation");
  const silent = count("silent");
  const stopped = count("draining");
  const waiting = count("pending");
  const tally = [
    `${running} running`,
    silent ? `${silent} silent` : null,
    stopped ? `${stopped} stopped` : null,
    waiting ? `${waiting} waiting` : null,
  ]
    .filter(Boolean)
    .join(", ");
  const statusLine = (x) => {
    const s = stateOf(x);
    const extra = [
      `${n(x.fetches)} fetch${x.fetches === 1 ? "" : "es"} this week`,
      x.errors ? `${n(x.errors)} refused` : null,
      x.note ?? null,
      x.adding_fetches != null
        ? `${n(x.adding_fetches)} fetches with new facts`
        : null,
    ]
      .filter(Boolean)
      .map(esc)
      .join(" · ");
    const now =
      s === "active" || s === "probation"
        ? `<span style="color:${M.youInk};"><span style="display:inline-block;width:7px;height:7px;border-radius:999px;background-color:${M.ok};"></span>&nbsp; checking in${s === "probation" ? ", on probation" : ""}</span>`
        : s === "silent"
          ? `<span style="color:${M.warn};">silent${x.since ? ` since ${esc(c.dayTime({ at: x.since }))}` : ""}</span>`
          : s === "draining"
            ? `<span style="color:${M.faint};">stopped on purpose${x.since ? `, last checked in on ${esc(c.date(x.since))}` : ""}</span>`
            : s === "pending"
              ? `<span style="color:${M.faint};">enrolled, not yet running</span>`
              : `<span style="color:${M.faint};">${esc(s)}</span>`;
    return `${now}<span style="color:${M.faint};"> · ${extra}</span>`;
  };
  const rowsHtml = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${list
    .map((x, i) => {
      const line = i < k - 1 ? `border-bottom:1px solid ${M.row};` : "";
      return `<tr>
      <td width="36" valign="middle" style="width:36px;padding:9px 0;${line}">${x.card_id != null ? cardImg({ id: x.card_id, name: x.name, form: "base" }, 36, { radius: 5 }) : ""}</td>
      <td valign="middle" style="padding:9px 10px 9px 14px;${line}"><div style="font-family:${FONT};font-size:15px;font-weight:600;color:${M.ink};">${esc(x.name)}${x.version ? ` <span style="font-family:${MONO};font-size:11.5px;font-weight:400;color:${M.dim};">${esc(x.version)}</span>` : ""}</div>
        <div style="font-family:${FONT};font-size:12px;line-height:1.5;color:${M.faint};margin-top:3px;">${statusLine(x)}</div>
        ${x.signature_state ? `<div style="font-family:${FONT};font-size:12px;line-height:1.5;color:${x.signature_state === "mismatch" ? M.warn : M.faint};margin-top:4px;">${esc(collectorSecurity(x.signature_state))}</div>` : ""}</td>
    </tr>`;
    })
    .join("")}</table>`;
  // What running one earns: the Family tier, and nothing else (#539). An
  // issue stored before 2026-10-12 carries credits instead and says no
  // tier line; its retired points lines are not drawn.
  const tier = f.tier ?? null;
  const tierLine = !tier
    ? null
    : tier.granted
      ? `your limits are ${esc(tier.role)}, granted, which already sits above Family`
      : tier.family_earned
        ? "your active collector raises your limits to Family"
        : "an active collector raises your limits to Family, and none of yours is active right now";
  const firstStopped = list.find((x) => stateOf(x) === "draining");
  const firstSilent = list.find((x) => stateOf(x) === "silent");
  const body = `
    ${c.p(`<strong style="color:${M.ink};">${n(t.fetches)} fetches</strong> this week${t.of_fleet != null ? ` · ${pct(t.of_fleet)} of all collectors’ fetches` : ""}.`)}
    ${t.saved_share != null ? c.small(`${pct(t.saved_share)} of what your collectors read was blocked before it reached Elixir, as already recorded.`) : ""}
    ${rowsHtml}
    ${c.small("More collectors add resilience, not more Clash Royale budget: all collectors share one rate limit.")}
    ${c.small("Security status uses the self-reported version and binary hash; it does not prove the build is genuine. A signed build can still be behind the current release.")}
    ${tierLine ? `${c.h2("Your limits")}${c.p(`${tierLine[0].toUpperCase()}${tierLine.slice(1)}.`, "margin:0;")}` : ""}
    ${f.fleet_note ? c.small(esc(f.fleet_note)) : ""}
    ${c.button("Open your collectors", MAIL_PATHS.collectors)}
    ${c.cov(esc(f.coverage))}`;
  const preheader = [
    firstSilent
      ? `${firstSilent.name} has been silent${firstSilent.since ? ` since ${c.date(firstSilent.since)}` : ""}.`
      : null,
    firstStopped
      ? `${firstStopped.name} is stopped${firstStopped.since ? `, last checked in on ${c.date(firstStopped.since)}` : ""}.`
      : null,
    tier && !tier.granted && tier.family_earned
      ? "Your active collector raises your limits to Family."
      : null,
  ]
    .filter(Boolean)
    .join(" ");
  return {
    subject: `Your collectors, ${f.week.label}: ${tally}`,
    preheader,
    html: (links) =>
      c.shell({
        kind: "collector_activity",
        title: "Your collectors",
        subtitle: `${esc(f.week.label)} · ${k} enrolled: ${esc(tally.replace("running", "checking in"))}`,
        preheader,
        body,
        links,
      }),
  };
}

/**
 * clan_actions_waiting (2026-09-25; Jamie): Clan's morning mail to a
 * person who can act on something new in their clan. Clan composes the
 * words (a subject, a few plain lines, a link into Clan); the mail holds
 * the address, the switch and the unsubscribe, and renders the lines
 * itself, escaped: no markup crosses from the words.
 */
function clanActions(f, c) {
  const clan = f.clan?.name ?? f.clan?.tag ?? "your clan";
  const tag = f.clan.tag;
  const feed = clanPageUrl(tag, "feed");
  // Clan's lines are one action each, newest first, and past ten a last
  // line counting the rest. A line that is a string came from a Clan of
  // before 2026-11-06, new ones marked "(new)": it draws with no reason.
  const more = /^And (\d+) more\.$/;
  const lines = f.lines.map((l) =>
    typeof l === "string"
      ? { title: l.replace(/ \(new\)$/, ""), new: / \(new\)$/.test(l), raw: l }
      : l,
  );
  const actions = lines.filter((l) => !more.test(l.raw ?? ""));
  const rest = Number(
    lines.find((l) => more.test(l.raw ?? ""))?.raw.match(more)[1] ?? 0,
  );
  const total = actions.length + rest;
  const reasonOf = (l) =>
    String(l.reason ?? "").replace(/\{\{when:([^{}]+)\}\}/g, (_, at) =>
      c.dayTime({ at }),
    );
  const titleOf = (l) => {
    const words = `${esc(l.title)}${c.verifiedMark(l.player_tag)}`;
    return Number.isInteger(l.number)
      ? c.link(
          clanPageUrl(tag, `actions/${l.number}`),
          words,
          "font-weight:600;",
        )
      : words;
  };
  const body = `${c.rows(
    actions.map((l) => ({
      title: `${titleOf(l)}${l.new ? ` <span style="font-size:12px;font-weight:600;color:${M.link};">· New</span>` : ""}`,
      text: l.reason ? esc(reasonOf(l)) : "",
    })),
  )}
    ${rest ? c.small(`And ${n(rest)} more in ${c.link(feed, "Clan › Feed")}.`) : ""}
    ${c.button("Review in Clan", f.link)}
    ${c.cov(`Clan sends this each morning when something new is yours to decide. Only people who can act on these actions get it.`)}`;
  const preheader =
    actions.length === 1 && actions[0].reason
      ? reasonOf(actions[0])
      : actions
          .slice(0, 4)
          .map((l) => l.title)
          .join(" · ");
  return {
    subject: f.subject,
    preheader: preheader || f.subject,
    html: (links) =>
      c.shell({
        kind: "clan_actions_waiting",
        title: `${total === 1 ? "One action" : `${n(total)} actions`} waiting`,
        subtitle: `${c.K(tag, clan, feed)}`,
        preheader: preheader || f.subject,
        body,
        links,
      }),
  };
}

/**
 * feedback_answer (0204; Jamie, 2026-10-08): the maintainer answered
 * something the reader filed, from any part of Elixir. One mail per
 * answer, sent only when they have not already read it where they filed
 * it. Their own words come back as an excerpt; the answer whole, as
 * plain text (it was written as Markdown for the app's page).
 */
const FEEDBACK_AREA_LABEL = {
  mcp: "MCP",
  api: "the JSON API",
  console: "the app",
  ladder: "Stats",
  clan: "Clan",
  mail: "an email",
  docs: "the docs",
  recorder: "the recorder",
};
const FEEDBACK_STATUS_LABEL = {
  seen: "Seen",
  planned: "Planned",
  needs_info: "A question for you",
  done: "Done",
  declined: "Declined",
};
function feedbackAnswer(f, c) {
  const clip = (text, max) => {
    const one = String(text ?? "").trim();
    return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
  };
  const paragraphs = (text) =>
    String(text ?? "")
      .trim()
      .split(/\n\s*\n/)
      .map((para) => c.p(esc(para.trim()).replace(/\n/g, "<br>")))
      .join("");
  const status = FEEDBACK_STATUS_LABEL[f.status] ?? f.status;
  const where = FEEDBACK_AREA_LABEL[f.area] ?? "Elixir";
  const version = f.shipped_in
    ? `<span style="font-family:${MONO};">${esc(f.shipped_in)}</span>`
    : "";
  const shipped = version ? ` · shipped in ${version}` : "";
  const question = f.status === "needs_info";
  const body = `${question ? (version ? c.small(`Shipped in ${version}`, "margin:0 0 12px;") : "") : c.small(`${esc(status)}${shipped}`, "margin:0 0 12px;")}
    ${paragraphs(f.response)}
    ${c.button(question ? "Reply in Elixir" : "Open it in Elixir", f.link)}
    ${c.h2("You wrote")}
    ${c.box(c.p(esc(clip(f.message, 600)).replace(/\n/g, "<br>"), { mb: 0, color: M.muted }))}
    ${c.small("Reply from that page to continue the same thread.")}`;
  const preheader = clip(String(f.response ?? "").replace(/\s+/g, " "), 140);
  return {
    // needs_info (11.10.0) is a question, not an answer: say so first.
    subject: `${f.status === "needs_info" ? "A question about" : "Answered"}: “${clip(String(f.message ?? "").replace(/\s+/g, " "), 60)}”`,
    preheader,
    html: (links) =>
      c.shell({
        kind: "feedback_answer",
        title: question
          ? "A question about your feedback"
          : "Your feedback, answered",
        subtitle: `About ${esc(where)} · filed ${esc(c.date(f.filed_at))}`,
        preheader,
        body,
        links,
      }),
  };
}

/**
 * activity_today (2026-11-16; Jamie: "would we send something operational
 * about engagement on their posts today"): cheers on your own players'
 * items and new followers that you have not seen in Elixir. Counts only,
 * never who (DECISIONS "Reactions, not comments"). Each line links to its
 * item: a sitting's own page, else the battle when it has one, else the
 * player. Item text is the
 * timeline's own line (game names, never a nickname), escaped.
 */
function activityToday(f, c) {
  const cheers = Array.isArray(f.cheers) ? f.cheers : [];
  const followers = Array.isArray(f.followers) ? f.followers : [];
  const cheerTotal =
    cheers.reduce((s, i) => s + Number(i.fresh ?? 0), 0) +
    Number(f.more_cheers ?? 0);
  const followTotal = followers.reduce((s, p) => s + Number(p.count ?? 0), 0);
  const subjectParts = [
    cheerTotal ? plural(cheerTotal, "cheer") : null,
    followTotal ? plural(followTotal, "new follower") : null,
  ].filter(Boolean);
  const subject = `${subjectParts.join(" and ")} on your play`;
  // A battle's page on Elixir's own origin, else the player's page.
  const battleOn = (url) => {
    try {
      const u = new URL(String(url), SITE);
      return u.origin === new URL(SITE).origin ? u.toString() : null;
    } catch {
      return null;
    }
  };
  // A sitting opens its own page (2026-11-16); a moment its battle.
  const itemUrl = (i) =>
    sittingUrl(i.session_path) ||
    (i.battle_url && battleOn(i.battle_url)) ||
    (i.subject_tag ? playerUrl(i.subject_tag) : `${SITE}/timeline`);
  const cheerRows = cheers.map((i) => ({
    title: c.link(
      itemUrl(i),
      esc(plural(Number(i.fresh), "cheer")),
      "font-weight:600;",
    ),
    text: `${esc(String(i.text ?? ""))}${
      Number(i.total) > Number(i.fresh)
        ? ` · ${esc(plural(Number(i.total), "cheer"))} in all`
        : ""
    }`,
  }));
  const followRows = followers.map((p) => ({
    title: c.link(
      playerUrl(p.tag),
      esc(plural(Number(p.count), "new follower")),
      "font-weight:600;",
    ),
    text: `on ${esc(p.name ?? p.tag)}${c.verifiedMark(p.tag)}`,
  }));
  const body = `${cheerRows.length ? `${c.h2("Cheers")}${c.rows(cheerRows)}` : ""}
    ${followRows.length ? `${c.h2("New followers")}${c.rows(followRows)}` : ""}
    ${c.button("Open Elixir", `${SITE}/timeline`)}
    ${c.cov("Counts only: Elixir never tells anyone who cheered.")}`;
  const preheader = subjectParts.join(" and ");
  return {
    subject: subject.charAt(0).toUpperCase() + subject.slice(1),
    preheader,
    html: (links) =>
      c.shell({
        kind: "activity_today",
        title: "Cheers on your play",
        subtitle: esc(preheader),
        preheader,
        body,
        links,
      }),
  };
}

/**
 * year_recap_ready (2026-12-06, docs/notes/2026-12-06-year-recap-mail.md):
 * "Your 2026 is ready", one mail per account, sent once by hand on the mail
 * day ({year_recap_mail}). The facts are the account's read
 * (@elixir-mcp/record/year-recap-ready, readYearReady): its own player's
 * block with two or three facts from the stored row, its clan's block,
 * a line for each other own player with a recap, a leader's line pointing
 * at sharing the clan's year, or, for an account with no player of its
 * own, a short list of the players it follows. Facts only, game names
 * only; every link opens the page the year lives on.
 */
function yearRecapReady(f, c) {
  const year = Number(f.year);
  const yearUrl = (tag) => `${playerUrl(tag)}/${year}`;
  const clanYearUrl = (tag) => clanPageUrl(tag, String(year));
  const block = (label, title, line, button) =>
    c.box(
      `${c.small(esc(label), `margin-top:0;text-transform:uppercase;letter-spacing:.08em;color:${M.faint};`)}
      <h2 style="margin:6px 0 4px;font-family:${FONT};font-size:20px;line-height:1.35;font-weight:700;color:${M.ink};">${title}</h2>
      ${line ? c.p(esc(line), { size: 15, mb: 12 }) : ""}
      ${button}`,
      { mt: 12 },
    );
  const sentence = (parts) => {
    if (!parts?.length) return "";
    const t =
      parts.length === 1
        ? parts[0]
        : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
    return `${t.charAt(0).toUpperCase()}${t.slice(1)}.`;
  };
  if (f.shape === "following") {
    const followed = Array.isArray(f.followed) ? f.followed : [];
    const preheader = "A year of the players you follow.";
    const rows = followed.map((p) => ({
      title: c.link(yearUrl(p.tag), esc(p.name ?? p.tag), "font-weight:600;"),
      text: esc(p.headline ? sentence([p.headline]) : `Their ${year}`),
    }));
    const body = `${c.p("We looked back at the year of each player you follow in Clash Royale and made them something.")}
      ${c.rows(rows)}
      ${c.p("Tell them “great year”.", { mb: 0, extra: "margin-top:16px;" })}`;
    return {
      subject: `Their ${year} is ready`,
      preheader,
      html: (links) =>
        c.shell({
          kind: "year_recap_ready",
          title: "The players you follow had a year.",
          docTitle: `Their ${year} is ready`,
          subtitle: esc(preheader),
          preheader,
          body,
          links,
        }),
    };
  }
  const player = f.player;
  const clan = f.clan;
  const preheader = clan
    ? `Your year, and ${clan.name}’s year.`
    : "Your year in Clash Royale.";
  const alts = Array.isArray(f.alts) ? f.alts : [];
  const body = `${c.p("We looked back at your year in Clash Royale and made you something.")}
    ${block(
      "Your year",
      `${esc(player.name)}’s ${year}`,
      sentence(player.headlines),
      c.button(`Open your ${year}`, yearUrl(player.tag)),
    )}
    ${
      alts.length
        ? c.p(
            `Your other ${alts.length === 1 ? "player" : "players"}: ${alts
              .map((a) =>
                c.link(
                  yearUrl(a.tag),
                  `${esc(a.name)}’s ${year}`,
                  "font-weight:600;",
                ),
              )
              .join(", ")}.`,
            { size: 15, extra: "margin-top:16px;" },
          )
        : ""
    }
    ${
      clan
        ? block(
            "Your clan’s year",
            `${esc(clan.name)}’s ${year}`,
            clan.headline,
            c.button(`Open the clan’s ${year}`, clanYearUrl(clan.tag)),
          )
        : ""
    }
    ${
      clan?.leads
        ? c.box(
            `${c.small("You lead this clan", `margin-top:0;text-transform:uppercase;letter-spacing:.08em;color:${M.faint};`)}
            ${c.p(
              `Want the whole clan to see it? Its last card has Share: one link anyone can open, to post where your clan talks. There too: a line to copy into clan chat, and, when the clan’s Discord is connected, a button to post the year there. Nothing is shared until you say so. ${c.link(clanYearUrl(clan.tag), `Open ${esc(clan.name)}’s ${year}`, "font-weight:600;")}`,
              { size: 15, mb: 0, extra: "margin-top:6px;" },
            )}`,
            { mt: 12 },
          )
        : ""
    }`;
  return {
    subject: `Your ${year} is ready`,
    preheader,
    html: (links) =>
      c.shell({
        kind: "year_recap_ready",
        title: `Your ${year} is ready.`,
        docTitle: `Your ${year} is ready`,
        subtitle: esc(preheader),
        preheader,
        body,
        links,
      }),
  };
}

const RENDERERS = {
  digest_daily: digestOf("digest_daily"),
  tracking_report: digestOf("tracking_report"),
  digest_season: digestOf("digest_season"),
  collector_activity: collector,
  clan_actions_waiting: clanActions,
  feedback_answer: feedbackAnswer,
  activity_today: activityToday,
  year_recap_ready: yearRecapReady,
};

/** {subject, preheader, html} for a kind's facts. `links.unsubscribe`
 *  is the signed one-click URL for this recipient and kind;
 *  `links.manage` the account page; `links.period` (a week key, an
 *  issue date, a day) names the issue in the campaign tag on every link
 *  into the site and in the pixel's path; `links.send_id` (absent on a
 *  page render) is this send's own id, linked in the footer to its
 *  record in the console and to feedback about it. */
export function renderMail(kind, facts, links) {
  const fn = RENDERERS[kind];
  if (!fn) throw new Error(`renderMail: unknown kind ${kind}`);
  if (!links?.unsubscribe || !links?.manage)
    throw new Error(
      "renderMail: links.unsubscribe and links.manage are required",
    );
  const campaign = links.period ? { kind, period: String(links.period) } : null;
  // A preview may suppress the open pixel while retaining campaign links.
  const out = fn(
    facts,
    make(campaign, {
      pixel: links.pixel !== false,
      playerVerifications: facts.player_verifications ?? {},
      timezone: links.timezone ?? "UTC",
      memberClans: Array.isArray(links.member_clans) ? links.member_clans : [],
      ...(links.now === undefined ? {} : { now: Number(links.now) }),
    }),
  );
  return {
    subject: out.subject,
    preheader: out.preheader,
    html: out.html(links),
  };
}
