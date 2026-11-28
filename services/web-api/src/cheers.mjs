/**
 * Cheers (social slice 7, #765): a signed-in person's one reaction to a
 * timeline item, from a fixed set that all celebrate (Jamie, 2026-11-12: "Yes, six
 * cheers (Recommended)", grown to twenty on 2026-11-17, "Reactions are
 * glyphs alone; a larger set"; DECISIONS "Reactions, not comments"). One per
 * person per item: cheering again with another changes it, with the same
 * one or none takes it back.
 *
 * Who sees what: every reader of an item sees how many of each cheer it
 * has, and their own; nobody sees who cheered. Counts are per item (the
 * timeline's story id names the happening, never the reader), never per
 * recipient. Writing a cheer is this module's and the web's alone; nothing
 * here reaches Discord or mail. The counts are read through
 * @elixir-mcp/tools/activity/cheers, which MCP's elixir_cheers reads
 * (12.0.0): a person's MCP client reads the counts, never who, and
 * never gives a cheer.
 *
 * A cheer is stored on an actual recorded Timeline item the person may
 * read. Its source locator is resolved to the canonical identity and
 * current audience; submitted facts grant nothing. The older subject-only
 * transport retains its narrow current-feed read. Taking a cheer back
 * needs no item read.
 */
import { visibleClanInteractionSql } from "@elixir-mcp/record/clan-lifecycle";
import { blockedSql } from "@elixir-mcp/claims";
import { normalizeTag } from "@elixir-mcp/contracts";
import { resolveBattleRef } from "@elixir-mcp/record/battle-links";
import {
  buildTimeline,
  itemVisibility,
  shownAt,
} from "@elixir-mcp/tools/activity/entries";
import {
  CHEER_KEYS,
  ITEM_ID_RE,
  cheerable,
  cheersFor,
  withCheers as withRecordedCheers,
} from "@elixir-mcp/tools/activity/cheers";
import {
  STORY_READ_PROBES_MS,
  buildFromStories,
} from "@elixir-mcp/tools/activity/story-reads";
import { proofOf } from "./feed.mjs";
import { timelineItemRef } from "./timeline-item-ref.mjs";
import { visiblePost } from "./posts.mjs";
import {
  visibleBattlePosts,
  visiblePlayerBattlePosts,
} from "@elixir-mcp/posts";
import { blockedSocialItems, resolveMemberItem } from "./timeline-items.mjs";

export { CHEER_KEYS };
/** Counts stay visible as game facts; a block or a non-person surface
 * never receives an active social control in its first response. */
export async function withCheers(
  db,
  items,
  accountId,
  { allowed = true } = {},
) {
  const counted = await withRecordedCheers(db, items, accountId);
  const blocked =
    accountId && allowed
      ? await blockedSocialItems(db, accountId, counted)
      : new Set();
  return counted.map((it) =>
    cheerable(it)
      ? {
          ...it,
          can_cheer: Boolean(accountId && allowed && !blocked.has(it.id)),
        }
      : it,
  );
}
const KEYS = new Set(CHEER_KEYS);

/** Pages' cheer reads one person may make in an hour: one for each player
 *  page or battle page opened, each a slice of the feed rebuilt. */
export const CHEER_READS_PER_HOUR = 240;

/** Cheers one person may set or take back in an hour. A tap rebuilds a
 *  slice of the feed, so the cap is about cost as well as abuse. */
export const CHEERS_PER_HOUR = 120;

/** The person's own feed now, for some of its subjects: the last seven
 *  days, the same build the feed made, only the items that take cheers.
 *  `tags` names the subjects (a page sends the item's subject tags; only the
 *  account's own follows count). Empty when the person follows none. */
export async function feedItemsFor(db, { accountId, tags, subjects }) {
  const asked = new Set(tags);
  const mine = subjects.filter((s) => asked.has(s.tag));
  if (mine.length === 0) return { items: [], tags: [] };
  const toMs = Date.now();
  // With TimelineStoryHome on, from the same stored rows Home's feed
  // served (stage 8), so the item a person cheers is the one they saw.
  const built = await buildFromStories({
    db,
    build: buildTimeline,
    subjects: mine,
    options: {
      fromMs: toMs - 7 * 86_400_000,
      toMs,
      accountId,
      interactive: true,
      // Home's feed leaves the account's administration out; so does this.
      accountLines: false,
      // Items only: no entry, so no late count to read.
      lateCounts: false,
    },
    name: "cheer",
    players: ["budget"],
    clans: ["budget", "news"],
    probesMs: STORY_READ_PROBES_MS,
  });
  return {
    items: (built.timeline ?? []).filter(cheerable),
    tags: mine.map((s) => s.tag),
  };
}

/** The item as the person's own feed holds it now, or null. A post the
 *  person may see is one too: its own read, no feed rebuilt (posts.mjs);
 *  a post about a battle always (0292: what was a highlight), a post
 *  about nothing in the record only while `posts` are on. */
export async function ownFeedItem(
  db,
  { accountId, itemId, tags, subjects, posts = false, item = null },
) {
  if (item !== null)
    return resolveMemberItem(db, { accountId, itemId, item, subjects, posts });
  const post = await visiblePost(db, accountId, itemId, subjects, {
    plain: posts,
  });
  if (post) return post;
  const { items } = await feedItemsFor(db, { accountId, tags, subjects });
  // A battle post's older game projection has the same id. It cannot
  // override a denied canonical post read, including an open report.
  const found =
    items.find(
      (it) =>
        it.id === itemId &&
        it.kind !== "post" &&
        it.kind !== "battle_highlight",
    ) ?? null;
  return found &&
    !(await blockedSocialItems(db, accountId, [found])).has(found.id)
    ? found
    : null;
}

/** Whether an item is about someone else: none of the players it names
 *  is one of the account's own (its primary or an alt, any status).
 *  Cheerleader counts cheers on other people's items only (#1015). */
export async function aboutSomeoneElse(db, accountId, item) {
  const tags = itemSubjectTags(item);
  if (tags.length === 0) return true;
  const { rows } = await db.query(
    `select 1 from claim
      where account_id = $1::uuid and player_tag = any($2::text[])
        and (is_primary or relationship in ('primary', 'alt'))
      limit 1`,
    [accountId, tags],
  );
  return rows.length === 0;
}

/** When the person's cheer on an item was first given, as stored. */
export async function cheeredAt(db, accountId, itemId) {
  const { rows } = await db.query(
    `select created_at from timeline_cheer
      where account_id = $1::uuid and item_id = $2::text`,
    [accountId, itemId],
  );
  return rows[0]?.created_at ?? null;
}

/** The player tags an item is about: its subject and the players it
 *  names, at most eight. */
export function itemSubjectTags(item) {
  const tags = [
    item?.subject_tag,
    ...(item?.subjects ?? []).map((s) => s?.tag),
  ].filter((t) => typeof t === "string" && t);
  return [...new Set(tags)].slice(0, 8);
}

/** Set, change or take back the person's cheer on an item; `cheer` null
 *  takes it back. `item` (the item as the person's feed holds it) stamps
 *  whose item it is (0280), so the activity mail can find the accounts
 *  whose items had cheers. Answers the item's counts after the write. */
export async function setCheer(db, accountId, itemId, cheer, item = null) {
  if (cheer === null)
    await db.query(
      `delete from timeline_cheer where account_id = $1 and item_id = $2`,
      [accountId, itemId],
    );
  else
    await db.query(
      `insert into timeline_cheer (account_id, item_id, cheer, subject_tags,audience_clan)
       values ($1, $2, $3, $4::text[],$5)
       on conflict (account_id, item_id)
       do update set cheer = excluded.cheer, updated_at = now(),
                     subject_tags = excluded.subject_tags, audience_clan=excluded.audience_clan`,
      // A post about nothing in the record stamps no players (2026-11-17):
      // the activity mail and push find their accounts by these tags, and
      // those posts reach neither; the web bell reads their cheers by the
      // post itself. A post about a battle stamps its player, as the
      // highlight it was did (0292), so its cheers keep reaching the mail,
      // push and the bell.
      [
        accountId,
        itemId,
        cheer,
        item ? stampedTags(item) : null,
        item?.clan_story?.restricted ? item.clan_story.clan_tag : null,
      ],
    );
  const found = (await cheersFor(db, [itemId], accountId)).get(itemId);
  return {
    item_id: itemId,
    cheers: found?.cheers ?? {},
    my_cheer: found?.my_cheer ?? null,
  };
}

/** The players a cheer on this item stamps: none for a post about
 *  nothing in the record, private Clan/People facts, or a Drop game whose
 *  current follower audience does not extend to game mail or push. */
export function stampedTags(item) {
  if (item.clan_story?.restricted || item.kind === "drop_game") return null;
  if (!["public", "player"].includes(itemVisibility(item))) return null;
  if (item.kind === "post" && !item.post?.battle) return null;
  return itemSubjectTags(item);
}

/** What the request names, or why it is refused. */
export function readCheerBody(body) {
  const itemId = String(body?.item_id ?? "");
  if (!ITEM_ID_RE.test(itemId))
    return { error: "invalid_item", message: "Name a timeline item." };
  const cheer = body?.cheer ?? null;
  if (cheer !== null && !KEYS.has(cheer))
    return {
      error: "invalid_cheer",
      message: `A cheer is one of ${CHEER_KEYS.join(", ")}, or null to take yours back.`,
    };
  const tags = [];
  for (const raw of Array.isArray(body?.subjects)
    ? body.subjects.slice(0, 8)
    : []) {
    try {
      tags.push(normalizeTag(String(raw)));
    } catch {
      // Not a tag: it names nothing the account follows.
    }
  }
  return { itemId, cheer, tags };
}

/** The actual recorded items visible on the member game page, each with its
 *  cheers: `{ items: [{ id, kind, at, text, cheers, my_cheer }], subjects }`
 *  (the sentence in game names, as the feed says it; never a nickname). `subjects` are
 *  the tags the page sends back with a cheer (the follows the items came
 *  through). A player page asks for the player (followed, or through the
 *  clan they are in now); a battle page for the battle's players and their
 *  clans, keeping only the items that battle proves or that post about it.
 *  Null when the page names nothing (an unknown battle). */
export async function cheersOnPage(db, { accountId, player, battle }) {
  let tags;
  let about;
  const now = Date.now();
  // Older items already carry social state on the main player response.
  // Keep the legacy fallback at its existing week, avoiding a second month.
  let fromMs = now - 7 * 86_400_000;
  let toMs = now;
  let postItems = [];
  if (player) {
    tags = [player];
    postItems = await visiblePlayerBattlePosts(db, accountId, player, {
      fromMs,
      toMs,
    });
    about = (it) =>
      it.subject_tag === player ||
      (it.subjects ?? []).some((s) => s.tag === player);
  } else {
    const ids = await resolveBattleRef(db, battle, 2);
    if (ids.length !== 1) return null;
    const id = ids[0];
    postItems = await visibleBattlePosts(db, accountId, id);
    const { rows } = await db.query(
      `select bp.player_tag, bp.battle_time, bp.clan_tag, cm.clan_tag as clan_now
         from battle_participant bp
         left join clan_membership cm on cm.player_tag = bp.player_tag
          and cm.left_observed_at is null
        where bp.battle_id = $1`,
      [id],
    );
    tags = [...new Set(rows.map((r) => r.player_tag))];
    const anchor = new Date(rows[0]?.battle_time).getTime();
    if (!Number.isFinite(anchor)) return null;
    fromMs = anchor - 2 * 86_400_000;
    toMs = Math.min(now, anchor + 2 * 86_400_000);
    about = (it) => it.facts?.battle?.battle_id === id || proofOf(it) === id;
  }
  const named = tags.map((tag) => ({ kind: "player", tag }));
  const found = await buildTimeline(db, named, {
    fromMs,
    toMs,
    basis: "occurred",
    accountId: null,
    accountLines: false,
    lateCounts: false,
    people: { accounts: [], players: true },
    // The game page shows these record items to every member. Authored
    // posts keep their separate live audience and cannot enter here via
    // the older battle_highlight game projection.
    filter: (it) =>
      it.kind !== "battle_highlight" &&
      it.kind !== "post" &&
      ["public", "member"].includes(itemVisibility(it)) &&
      about(it),
  });
  const items = await withCheers(
    db,
    [...found.timeline, ...postItems],
    accountId,
  );
  return {
    items: items.map((it) => ({
      id: it.id,
      kind: it.kind,
      at: shownAt(it) || it.at || null,
      text: String(it.text ?? ""),
      cheers: it.cheers,
      my_cheer: it.my_cheer,
      can_cheer: it.can_cheer,
      item_ref: timelineItemRef(it),
    })),
    subjects: tags,
  };
}

/** Your week's cheers (G4, 2026-11-12): how many cheers other people gave
 *  the items about your player since `fromMs` (Monday's reset), one number,
 *  never who. The items are rebuilt for the one player (the bell's way), so
 *  the count is of this week's items as anyone's feed shows them. */
export async function cheersReceived(db, accountId, tag, fromMs, toMs) {
  // From the player's stored rows with TimelineStoryHome on (stage 8):
  // the items cheered are the ones the feeds served from them.
  const built = await buildFromStories({
    db,
    build: buildTimeline,
    subjects: [
      { kind: "player", tag, relationship: "primary", nickname: null },
    ],
    options: {
      fromMs,
      toMs,
      accountId,
      interactive: true,
      accountLines: false,
      // Items only: no entry, so no late count to read.
      lateCounts: false,
    },
    name: "cheers_received",
    players: ["budget"],
    probesMs: STORY_READ_PROBES_MS,
  });
  const ids = (built.timeline ?? []).filter(cheerable).map((it) => it.id);
  if (ids.length === 0) return 0;
  const { rows } = await db.query(
    `select count(*)::int as n from timeline_cheer tc
      where item_id = any($1::text[]) and tc.account_id <> $2 and ${visibleClanInteractionSql("tc", "$2")}
        and not ${blockedSql("tc.account_id", "$2::uuid")}`,
    [ids, accountId],
  );
  return rows[0].n;
}
