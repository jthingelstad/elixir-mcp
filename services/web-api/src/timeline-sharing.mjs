/** Authorized creation and capability-only public reading of one item.
 * Client facts are never used. A cache/renderer is not the authority over
 * publication, moderation, account status or the retained record.
 */
import { normalizeTag } from "@elixir-mcp/contracts";
import { storyId, subjectsFor } from "@elixir-mcp/tools/activity/entries";
import { SITTINGS } from "@elixir-mcp/ui/session-story";
import { memberItemPath } from "@elixir-mcp/ui/item-link";
import { readPublishedPost, readVisiblePost } from "@elixir-mcp/posts";
import {
  ensureShare,
  publicItem,
  publicClanRecap,
  publicRecap,
  readShare,
  shareableItem,
} from "@elixir-mcp/sharing";
import {
  ITEM_ID,
  recapItemId,
  recapOfItemId,
  shareUrl,
} from "@elixir-mcp/sharing/paths";
import { readClanRecapView, readRecapView } from "./year-recap-view.mjs";
import { itemPerson as person, readRecordedItem } from "./timeline-items.mjs";
import { readSitting } from "./routes/player.mjs";
import { readPublicBattle } from "./battle-page.mjs";

const DAY = 86400_000;

/** Read by an exact story id before the cap, from one bounded scope. */
async function canonicalItem(
  db,
  target,
  { plain = false, now = Date.now(), storyRead = null } = {},
) {
  if (target.source === "battle") {
    const read = await readPublicBattle(db, target.battleId, { around: false });
    if (read.status !== 200) return null;
    return {
      id: storyId("battle", read.battle.id),
      kind: "battle",
      visibility: "public",
      at: read.battle.battle_time,
      ...read,
      subjects: read.sides.flatMap((s) =>
        s.players.map((p) => ({
          kind: "player",
          tag: p.player_tag,
          name: p.name,
        })),
      ),
    };
  }
  if (target.source === "post")
    return readPublishedPost(db, target.postId, { plain });
  const at = Date.parse(target.anchorAt);
  if (!Number.isFinite(at) || at < now - 366 * DAY || at > now + DAY)
    return null;
  if (target.source === "game" && SITTINGS.has(target.kind)) {
    const read = await readSitting(
      db,
      target.subjectTag,
      {
        id: target.itemId,
        at: new Date(at).toISOString(),
        publicOnly: true,
        timezone: "UTC",
        storyRead,
      },
      now,
    );
    return read && !read.error && read.shareable ? read.item : null;
  }
  return readRecordedItem(db, target, { now });
}

/** A player's year recap as its shared link carries it (0325): the stored
 *  row's game facts and the player's game name, projected by
 *  publicRecap. Jamie, 2026-12-06: "we're fine sharing all this... It's
 *  the intention." Null when there is no row of a version this build
 *  serves. */
async function sharedRecap(db, itemId) {
  const ref = recapOfItemId(itemId);
  if (!ref) return null;
  if (ref.kind === "clan") {
    // A clan's year (2026-12-06): its current members only, never the
    // sharer's own part (publicClanRecap).
    const view = await readClanRecapView(db, { tag: ref.tag, year: ref.year });
    return view ? publicClanRecap({ id: itemId, ...view }) : null;
  }
  if (ref.kind !== "player") return null;
  const view = await readRecapView(db, { tag: ref.tag, year: ref.year });
  return view ? publicRecap({ id: itemId, ...view }) : null;
}

/** A member shares a player's recap of a year: every member can read it
 *  (routes/year-recap.mjs), so every member can share it. Nothing the
 *  client sends is kept but the subject and year that pick the row. */
async function createRecapShare(db, input) {
  const kind = input.subject?.kind;
  if (kind !== "player" && kind !== "clan") return null;
  let tag;
  try {
    tag = normalizeTag(String(input.subject.tag ?? ""));
  } catch {
    return null;
  }
  const year = Number(input.year);
  const itemId = recapItemId(kind, tag, year);
  if (!itemId || !(await sharedRecap(db, itemId))) return null;
  return ensureShare(db, {
    itemId,
    kind: "year_recap",
    source: "recap",
    subjectKind: kind,
    subjectTag: tag,
    anchorAt: new Date(Date.UTC(year, 0, 1)).toISOString(),
  });
}

export async function createItemShare(db, accountId, input, options = {}) {
  if (input?.source === "recap") return createRecapShare(db, input);
  if (input?.source !== "battle" && !ITEM_ID.test(String(input?.item_id ?? "")))
    return null;
  let target;
  if (input.source === "battle") {
    const read = await readPublicBattle(db, input.battle_ref, {
      around: false,
    });
    if (read.status !== 200) return null;
    target = {
      itemId: storyId("battle", read.battle.id),
      kind: "battle",
      source: "battle",
      battleId: read.battle.id,
      anchorAt: read.battle.battle_time,
    };
  } else if (input.source === "post") {
    const subjects = await subjectsFor(db, accountId);
    const item = await readVisiblePost(db, accountId, input.post_id, {
      subjects,
      plain: options.plain === true,
      visibleOnly: true,
      open: true,
    });
    if (!item || item.id !== input.item_id) return null;
    target = {
      itemId: item.id,
      kind: "post",
      source: "post",
      postId: item.post.id,
      anchorAt: item.at,
    };
  } else if (input.source === "people") {
    if (!(await person(db, input.account, accountId))) return null;
    target = {
      itemId: input.item_id,
      kind: input.kind,
      source: "people",
      accountPageId: input.account,
      anchorAt: input.at,
    };
  } else if (input.source === "game") {
    if (!["player", "clan"].includes(input.subject?.kind)) return null;
    let tag;
    try {
      tag = normalizeTag(input.subject.tag);
    } catch {
      return null;
    }
    target = {
      itemId: input.item_id,
      kind: input.kind,
      source: "game",
      subjectKind: input.subject.kind,
      subjectTag: tag,
      anchorAt: input.at,
    };
  } else return null;
  const item = await canonicalItem(db, target, options);
  if (!shareableItem(item) || item.id !== target.itemId) return null;
  // Only canonical names/times/kinds persist. The submitted kind or time
  // selected a read; it did not supply a public payload.
  target.kind = item.kind;
  target.anchorAt = SITTINGS.has(item.kind)
    ? item.facts.started_at
    : (item.sort_at ?? item.at);
  return ensureShare(db, target);
}

export async function readSharedItem(db, id, options = {}) {
  const ref = await readShare(db, id);
  if (!ref) return null;
  if (ref.source === "recap") {
    const recap = await sharedRecap(db, ref.item_id);
    const of = recapOfItemId(ref.item_id);
    return recap
      ? {
          item: recap,
          url: shareUrl(id),
          member_url:
            of.kind === "clan"
              ? `/clan/${encodeURIComponent(of.tag.slice(1))}/${of.year}`
              : `/home/player/${encodeURIComponent(of.tag.slice(1))}/${of.year}`,
        }
      : null;
  }
  const item = await canonicalItem(
    db,
    {
      itemId: ref.item_id,
      kind: ref.item_kind,
      source: ref.source,
      subjectKind: ref.subject_kind,
      subjectTag: ref.subject_tag,
      accountPageId: ref.account_page_id,
      postId: ref.post_id,
      anchorAt: ref.anchor_at,
      battleId: ref.battle_id,
    },
    options,
  );
  const projected = item?.id === ref.item_id ? publicItem(item) : null;
  const memberUrl =
    ref.source === "battle"
      ? `/battle/${ref.battle_id}`
      : memberItemPath({
          item_id: ref.item_id,
          kind: ref.item_kind,
          source: ref.source,
          ...(ref.subject_tag
            ? { subject: { kind: ref.subject_kind, tag: ref.subject_tag } }
            : {}),
          ...(ref.account_page_id ? { account: ref.account_page_id } : {}),
          ...(ref.post_id ? { post_id: ref.post_id } : {}),
          at: new Date(ref.anchor_at).toISOString(),
        });
  return projected
    ? { item: projected, url: shareUrl(id), member_url: memberUrl }
    : null;
}
