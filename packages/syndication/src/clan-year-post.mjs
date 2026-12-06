/** A leader shares the clan's year (2026-12-06,
 *  docs/notes/2026-12-06-year-recap-leader.md): a line to paste in clan
 *  chat, and the year posted to the clan's Discord.
 *
 *  Both say only what the clan's shared link shows anyone: the public
 *  projection (publicClanRecap) of the stored recap, its headline facts
 *  (clanRecapHeadlines), never a member's name, the reader's own part or
 *  Clan state.
 *
 *  The chat line goes through the game's chat rules (clan-engine
 *  `chat.mjs`): 200 characters at most, nothing the filter blanks, and no
 *  link, because the game's filter eats links ("links ... never go in").
 *  A clanmate finds the year in Elixir, where the line sends them.
 *
 *  The Discord post is a Leader's or Co-Leader's act, after a confirm,
 *  and only to the clan's activity channel (Clan ▸ Social ▸ Discord)
 *  while it is connected and on: no webhook, no button. It goes the way
 *  every clan activity post goes (battle-post-share.mjs): an outbox
 *  object on the timeline-discord/ lane, kind `clan_activity`, the
 *  webhook still sealed, embeds suppressed by the relay; the words and
 *  one masked link to the clan's shared year. Text and the link only: the
 *  relay posts JSON, and the share picture would need a file on the
 *  outbox object, the contract's validator, the relay and the webhook
 *  client to take multipart; not built. A repeat within REPOST_AFTER_MS
 *  is refused (year_recap_discord, 0328); after it, a leader may post
 *  again (the year moves nightly until January 1, and "Final" after).
 */
import { createHash } from "node:crypto";
import {
  CHAT_MAX,
  chatSafe,
  clipChat,
  escapeDiscord,
} from "@elixir-mcp/clan-engine";
import { clanRecapHeadlines } from "@elixir-mcp/ui/year-recap";
import { withLink } from "./story-link.mjs";
import { aside, newLedgerId, recordPosts } from "./quality.mjs";

/** A second post of the same clan's year waits this long. */
export const REPOST_AFTER_MS = 60 * 60_000;

const n = (v) => Number(v).toLocaleString("en-US");

/** The headline facts as short phrases, war first. */
function phrases(facts) {
  const f = facts ?? {};
  const out = [];
  const weeks = f.war?.weeks;
  const won = f.war?.first_places;
  if (Number.isInteger(weeks) && weeks > 0)
    out.push(
      won === weeks
        ? `first place in all ${n(weeks)} war weeks`
        : Number.isInteger(won) && won > 0
          ? `first place in ${n(won)} of ${n(weeks)} war weeks`
          : `${n(weeks)} war ${weeks === 1 ? "week" : "weeks"}`,
    );
  const members = f.members_now ?? f.growth?.members?.to;
  if (Number.isInteger(members) && members > 0)
    out.push(`${n(members)} members`);
  const given = f.growth?.donations_per_week?.to;
  if (Number.isInteger(given) && given > 0)
    out.push(`${n(given)} cards donated a week`);
  return out;
}

/**
 * The line a leader pastes in clan chat, from the public projection's
 * name, year and facts: plain text, the game's rules applied, at most
 * CHAT_MAX characters, no link. Ends with where a clanmate's own year is.
 */
export function clanYearChatLine({ name, clanTag, year, facts }) {
  const who = String(name ?? "").trim() || String(clanTag ?? "");
  const said = phrases(facts);
  const close = "Your own year is waiting in Elixir.";
  const head = `${who} ${year}`;
  // The facts give way first, then the name is clipped: the close stays.
  for (let k = said.length; k >= 0; k -= 1) {
    const line = chatSafe(
      k
        ? `${head}: ${said.slice(0, k).join(", ")}. ${close}`
        : `${head}. ${close}`,
    );
    if (line.length <= CHAT_MAX) return line;
  }
  const room = CHAT_MAX - close.length - 1;
  return `${clipChat(chatSafe(head), room)} ${close}`;
}

/** The Discord message: the clan's name (escaped), its year in a line,
 *  and the masked link to the shared year, never previewed. */
export function clanYearDiscordContent({ name, clanTag, year, facts, url }) {
  const who = escapeDiscord(String(name ?? "").trim()) || clanTag;
  const lines = [`**${who}’s ${year}** in Elixir`];
  const heads = clanRecapHeadlines(facts);
  if (heads.length)
    lines.push(heads.map((h) => `${h.value} ${h.label}`).join(" · "));
  lines.push("A line for every member, and each of you can get your own.");
  return withLink(lines.join("\n"), url);
}

/** The relay's key for one post of a clan's year: one per hand-off, so a
 *  post after the window is a new message, and a repeated hand-off of
 *  the same one is one post. */
export const clanYearPostKey = (clanTag, year, atMs) =>
  `tl_${createHash("sha256")
    .update(`clan-year:${clanTag}:${year}:${atMs}`)
    .digest("hex")
    .slice(0, 20)}`;

/** The clan's activity channel when it is connected and on, else null.
 *  A leader's own act: the channel's categories (what Elixir posts by
 *  itself) do not gate it. */
async function openChannel(db, clanTag) {
  const {
    rows: [row],
  } = await db.query(
    `select channel_id, webhook_sealed, webhook_fp, enabled
       from clan_activity_discord where clan_tag = $1`,
    [clanTag],
  );
  return row?.enabled && row.webhook_sealed ? row : null;
}

/** What the clan's year page shows its leader about Discord: whether a
 *  post may go now, when the last went, and from when another may. */
export async function clanYearDiscordState(
  db,
  clanTag,
  year,
  { now = Date.now() } = {},
) {
  const channel = await openChannel(db, clanTag);
  const {
    rows: [last],
  } = await db.query(
    "select posted_at from year_recap_discord where clan_tag = $1 and year = $2",
    [clanTag, year],
  );
  const posted = last?.posted_at ?? null;
  const again = posted ? posted.getTime() + REPOST_AFTER_MS : null;
  return {
    connected: Boolean(channel),
    available: Boolean(channel) && (again === null || now >= again),
    posted_at: posted?.toISOString() ?? null,
    again_at:
      again !== null && now < again ? new Date(again).toISOString() : null,
  };
}

const fail = (status, error, message, extra = {}) => ({
  status,
  error,
  message,
  ...extra,
});

/**
 * Post the clan's year to its Discord: a leader's act (the caller checks
 * the role). `recap` is the public projection; `shareUrl()` mints or
 * finds the clan's shared link. Answers `{status, posted_at}` or a
 * refusal `{status, error, message}`: `not_connected` (no channel),
 * `too_soon` (within the window, with `again_at`).
 */
export async function postClanYearToDiscord(
  db,
  {
    clanTag,
    year,
    recap,
    shareUrl,
    outbox,
    accountId = null,
    now = Date.now(),
  },
) {
  if (!outbox)
    return fail(503, "unavailable", "Discord posting is not set up.");
  if (!recap?.recap)
    return fail(404, "not_found", "Elixir has no recap of that clan's year.");
  await db.query("begin");
  try {
    const out = await post(db, {
      clanTag,
      year,
      recap,
      shareUrl,
      outbox,
      accountId,
      now,
    });
    await db.query(out.error ? "rollback" : "commit");
    return out;
  } catch (err) {
    await db.query("rollback").catch(() => {});
    throw err;
  }
}

async function post(
  db,
  { clanTag, year, recap, shareUrl, outbox, accountId, now },
) {
  const row = await openChannel(db, clanTag);
  if (!row)
    return fail(
      409,
      "not_connected",
      "Connect the clan's Discord in Social first.",
    );
  const at = new Date(now);
  // One statement claims the post: a row inside the window stays as it
  // is and returns nothing, so two leaders at once post once.
  const {
    rows: [claimed],
  } = await db.query(
    `insert into year_recap_discord (clan_tag, year, posted_at)
     values ($1, $2, $3)
     on conflict (clan_tag, year) do update set posted_at = excluded.posted_at
      where year_recap_discord.posted_at <= $3 - make_interval(secs => $4)
     returning posted_at`,
    [clanTag, year, at, REPOST_AFTER_MS / 1000],
  );
  if (!claimed) {
    const {
      rows: [last],
    } = await db.query(
      "select posted_at from year_recap_discord where clan_tag = $1 and year = $2",
      [clanTag, year],
    );
    return fail(
      429,
      "too_soon",
      "The clan's year went to Discord within the hour.",
      {
        posted_at: last.posted_at.toISOString(),
        again_at: new Date(
          last.posted_at.getTime() + REPOST_AFTER_MS,
        ).toISOString(),
      },
    );
  }
  const url = await shareUrl();
  const clan = recap.subjects?.find((s) => s.kind === "clan");
  const content = clanYearDiscordContent({
    name: clan?.name ?? null,
    clanTag,
    year,
    facts: recap.recap,
    url,
  });
  const key = clanYearPostKey(clanTag, year, now);
  const ledgerId = newLedgerId();
  await aside(db, "clan_year_discord", () =>
    recordPosts(db, [
      {
        post_id: ledgerId,
        feature: "clan_activity",
        account_id: accountId,
        clan_tag: clanTag,
        destination: row.channel_id,
        webhook_fp: row.webhook_fp,
        post_key: key,
        revision: 1,
        action: "post",
        mode: "code",
        items: [{ id: recap.id, kind: "year_recap" }],
        content,
        event_at: at,
        observed_at: at,
        handed_at: at,
      },
    ]),
  );
  // Written last, inside the transaction: a failed write rolls the claim
  // back, and the key keeps a repeated hand-off to one post.
  await outbox(
    "timeline-discord",
    {
      v: 1,
      kind: "clan_activity",
      account_id: row.channel_id,
      webhook: row.webhook_sealed,
      posts: [{ key, revision: 1, content, ledger_id: ledgerId }],
    },
    {
      id: `clan-year-${String(clanTag).replace(/^#/, "")}-${year}-${now}`,
      once: true,
    },
  );
  return { status: 200, posted_at: at.toISOString() };
}
