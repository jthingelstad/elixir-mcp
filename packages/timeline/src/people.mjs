import { ts } from "./sources.mjs";
import {
  iso,
  STORY,
  moment,
  storyId,
  dedupeKey,
  LEDGERS,
} from "./identity.mjs";
import { stampById } from "@elixir-mcp/stamps/catalog";
import { battlePostRows, battleOfRow } from "@elixir-mcp/posts/battle";
import { battleLinks } from "@elixir-mcp/record/battle-links";
import { postUrl } from "@elixir-mcp/contracts";
import { VERSUS } from "./evidence.mjs";
import { finishItem } from "./presentation.mjs";
import { EVIDENCE } from "./story-format.mjs";

/* ------------------------------------------------------------------ */
/* The timeline                                                        */
/* ------------------------------------------------------------------ */

/** Account events of one kind this close together are one item (#376:
 *  six connections revoked in one second were six items). An answer to
 *  feedback is never folded (#536): each carries its own words. */
const ACCOUNT_BURST_MS = 60_000;
/** The feedback answer's kind in the account ledger. */
const FEEDBACK_RESPONDED = "feedback_responded";
/** How much of the filer's message an answer item carries: the lead the
 *  answer mail prints. */
const FEEDBACK_MESSAGE_LEAD = 600;
export async function accountItems(db, accountId, fromMs, toMs) {
  if (!accountId) return [];
  // The app a connection event is about, by the name its client gave
  // (the account's own administration: never published). An answer to
  // feedback reads its item as filed, which answer of the item's it is
  // (its revision), and whether a later answer has replaced it.
  const { rows } = await db.query(
    `select e.event_id, e.kind, e.detail, e.created_at, oc.client_name as app,
            fb.feedback_id as fb_id, fb.area as fb_area, fb.category as fb_category,
            fb.message as fb_message, fb.created_at as fb_filed_at,
            fb.response as fb_response, fb.shipped_in as fb_shipped_in,
            fa.answer_no, fa.answers
       from account_event e
       left join oauth_family f on f.family_id::text = e.detail->>'family_id'
       left join oauth_client oc
         on oc.client_id = coalesce(f.client_id, e.detail->>'client_id')
       left join feedback fb
         on e.kind = '${FEEDBACK_RESPONDED}'
        and fb.account_id = e.account_id
        and fb.feedback_id = case when e.detail->>'feedback_id' ~ '^[0-9]{1,18}$'
                                  then (e.detail->>'feedback_id')::bigint end
       left join lateral (
         select count(*) filter (where a.event_id <= e.event_id)::int as answer_no,
                count(*)::int as answers
           from account_event a
          where fb.feedback_id is not null
            and a.account_id = e.account_id and a.kind = '${FEEDBACK_RESPONDED}'
            and a.detail->>'feedback_id' = e.detail->>'feedback_id') fa on true
      where e.account_id = $1 and e.created_at >= ${ts(fromMs + 1)} and e.created_at < ${ts(toMs + 1)}
      order by e.event_id`,
    [accountId],
  );
  const bursts = [];
  // An item answered twice in the window is told once, at its later
  // answer: one story, the higher revision (timeline principle 2).
  const answers = new Map();
  for (const r of rows) {
    if (r.kind === FEEDBACK_RESPONDED) {
      const id = r.detail?.feedback_id;
      const told = id === undefined ? undefined : answers.get(String(id));
      if (told) told.rows = [r];
      else {
        const one = { kind: r.kind, rows: [r], single: true };
        bursts.push(one);
        if (id !== undefined) answers.set(String(id), one);
      }
      continue;
    }
    const last = bursts.at(-1);
    if (
      last &&
      !last.single &&
      last.kind === r.kind &&
      r.created_at.getTime() - last.rows.at(-1).created_at.getTime() <=
        ACCOUNT_BURST_MS
    )
      last.rows.push(r);
    else bursts.push({ kind: r.kind, rows: [r] });
  }
  return bursts.map(({ kind, rows: group }) => {
    const first = group[0];
    if (kind === FEEDBACK_RESPONDED) return answerItem(first);
    const apps = [...new Set(group.map((r) => r.app).filter(Boolean))];
    return {
      subject_tag: null,
      subject_name: "your account",
      subjects: [],
      at: iso(first.created_at),
      observed_at: iso(group.at(-1).created_at),
      kind: `account_${kind}`,
      section: "account",
      facts: { ...(first.detail ?? {}), count: group.length, apps },
      [STORY]: moment("account_event", String(first.event_id)),
    };
  });
}

/**
 * People items (Jamie, 2026-11-15): what an account did that its
 * followers see, section `people`, visibility `member` (signed-in Elixir
 * members, never cross-posted). Served only when the caller names whose:
 * `accounts` (account ids: followed accounts, or the one account a page is
 * about) and `playerTags` (followed players: their verification alone).
 *
 * - `player_verified`: an account verified a player as itself, primary or
 *   alt. "Verifying a player means NOBODY else can claim it", so it is
 *   told to the account's followers and the player's. One story per
 *   verification, whichever way the reader follows.
 * - `stamp_earned`: a Stamp level earned live (a launch backfill's legacy
 *   grants are not news).
 * - `place_set`: the account saved its place. The place itself is Clan's
 *   and never in the item; the account's page reads the current one.
 *
 * Each names the account by its page id (the passport id, never the
 * account UUID) and by the player it is: its primary, verified or claimed.
 */
const PERSON_IDENTITY_SQL = `
  select a.account_id, ap.passport_id as page_id,
         pc.player_tag as primary_tag, pp.name as primary_name,
         pc.status = 'verified' as primary_verified
    from account a
    join account_passport ap on ap.account_id = a.account_id
    left join claim pc on pc.account_id = a.account_id and pc.is_primary
    left join player pp on pp.player_tag = pc.player_tag
   where a.account_id = any($1::uuid[])
     and a.kind = 'person' and a.status = 'approved'`;

const personFacts = (who) => ({
  account_id: who.page_id,
  account_player_tag: who.primary_tag ?? null,
  account_name: who.primary_name ?? null,
  account_verified: who.primary_verified === true,
});

const personSubjects = (who) =>
  who.primary_tag
    ? [{ kind: "player", tag: who.primary_tag, name: who.primary_name ?? null }]
    : [];

export async function peopleItems(
  db,
  { accounts = [], playerTags = [], fromMs, toMs },
) {
  const ids = [...new Set(accounts.filter(Boolean))];
  const tags = [...new Set(playerTags.filter(Boolean))];
  if (!ids.length && !tags.length) return [];
  const between = (col) =>
    `${col} >= ${ts(fromMs + 1)} and ${col} < ${ts(toMs + 1)}`;
  const items = [];
  const { rows: verified } = await db.query(
    `select c.player_tag, p.name, c.account_id, c.verified_at,
            case when c.is_primary then 'primary' else c.relationship end
              as relationship,
            ap.passport_id as page_id,
            pc.player_tag as primary_tag, pp.name as primary_name,
            pc.status = 'verified' as primary_verified
       from claim c
       join account a on a.account_id = c.account_id
                     and a.kind = 'person' and a.status = 'approved'
       join account_passport ap on ap.account_id = c.account_id
       left join player p on p.player_tag = c.player_tag
       left join claim pc on pc.account_id = c.account_id and pc.is_primary
       left join player pp on pp.player_tag = pc.player_tag
      where c.status = 'verified'
        and (c.is_primary or c.relationship in ('primary', 'alt'))
        and (c.account_id = any($1::uuid[]) or c.player_tag = any($2::text[]))
        and ${between("c.verified_at")}`,
    [ids, tags],
  );
  const { rows: stamps } = ids.length
    ? await db.query(
        `select account_id, stamp_id, level::int as level, earned_at
           from account_stamp_earned
          where account_id = any($1::uuid[]) and legacy_before is null
            and ${between("earned_at")}
          order by earned_at, stamp_id, level`,
        [ids],
      )
    : { rows: [] };
  const { rows: places } = ids.length
    ? await db.query(
        `select distinct on (account_id) account_id, event_id, created_at
           from account_event
          where account_id = any($1::uuid[]) and kind = 'place_set'
            and ${between("created_at")}
          order by account_id, created_at desc`,
        [ids],
      )
    : { rows: [] };
  // A verification carries its account's identity in its own row; a Stamp
  // or a place reads it once for every account named.
  const named = [
    ...new Set([
      ...stamps.map((r) => r.account_id),
      ...places.map((r) => r.account_id),
    ]),
  ];
  const { rows: people } = named.length
    ? await db.query(PERSON_IDENTITY_SQL, [named])
    : { rows: [] };
  const whoOf = new Map(people.map((r) => [r.account_id, r]));
  for (const r of verified) {
    const who = r;
    items.push({
      subject_tag: r.player_tag,
      subject_name: r.name ?? null,
      subjects: [{ kind: "player", tag: r.player_tag, name: r.name ?? null }],
      at: iso(r.verified_at),
      kind: "player_verified",
      section: "people",
      facts: {
        player_tag: r.player_tag,
        name: r.name ?? null,
        relationship: r.relationship,
        ...personFacts(who),
      },
      [STORY]: moment("player_verified", r.player_tag, iso(r.verified_at)),
    });
  }
  // A burst of levels earned at one instant (a first reconcile) is one
  // item per account, naming each Stamp at its highest level.
  const bursts = new Map();
  for (const r of stamps) {
    const key = `${r.account_id}|${iso(r.earned_at)}`;
    const b = bursts.get(key) ?? { r, earned: new Map() };
    b.earned.set(r.stamp_id, Math.max(b.earned.get(r.stamp_id) ?? 0, r.level));
    bursts.set(key, b);
  }
  for (const { r, earned } of bursts.values()) {
    const who = whoOf.get(r.account_id);
    if (!who) continue;
    const list = [...earned].map(([id, level]) => ({
      stamp_id: id,
      name: stampById(id)?.name ?? id,
      level,
    }));
    items.push({
      subject_tag: who.primary_tag ?? null,
      subject_name: who.primary_name ?? null,
      subjects: personSubjects(who),
      at: iso(r.earned_at),
      kind: "stamp_earned",
      section: "people",
      facts: { stamps: list, ...personFacts(who) },
      [STORY]: moment("stamp_earned", who.page_id, iso(r.earned_at)),
    });
  }
  for (const r of places) {
    const who = whoOf.get(r.account_id);
    if (!who) continue;
    items.push({
      subject_tag: who.primary_tag ?? null,
      subject_name: who.primary_name ?? null,
      subjects: personSubjects(who),
      at: iso(r.created_at),
      kind: "place_set",
      section: "people",
      facts: personFacts(who),
      [STORY]: moment("account_event", String(r.event_id)),
    });
  }
  return items;
}

/**
 * The posts about a battle the followed players wrote in the window: since
 * 2026-11-17 a highlight is a post with a battle attached (account_post,
 * 0292), and the timeline serves each as it served a highlight, kind
 * `battle_highlight`, the one single-battle item, carrying the player's
 * words and the battle it names. The MCP vocabulary keeps its name; a
 * rename is a major, which is Jamie's call. It happened when it was
 * posted (`at`, and the occurred window); the record last learned it when
 * its words last changed (`observed_at`, and the observed window), so an
 * edit is the same story, at the same instant, grown to the post's
 * revision: a poller is served the correction and a cross-posted line is
 * edited in place. Its id is the post's own item id (a highlight's old
 * timeline id, kept by 0292), so cheers and comments name one item. Only
 * a visible post by an approved person, never one by anyone in a block
 * with the reader. Its share link is the owner's alone: served only when
 * the reader is the account that posted it.
 * Section "battles"; public, like the battle it names.
 */
export async function highlightItems(
  db,
  subjects,
  { accountId, fromMs, toMs, basis = "observed", alsoTags = [] },
) {
  const players = [
    ...new Set([
      ...subjects.filter((s) => s.kind === "player").map((s) => s.tag),
      ...alsoTags,
    ]),
  ];
  if (players.length === 0) return [];
  const col =
    basis === "occurred"
      ? "p.created_at"
      : "coalesce(p.updated_at, p.created_at)";
  const rows = await battlePostRows(
    db,
    `p.player_tag = any($2::text[])
        and ${col} >= ${ts(fromMs + 1)} and ${col} < ${ts(toMs + 1)}
      order by ${col}`,
    [players],
    accountId ?? null,
  );
  if (rows.length === 0) return [];
  const links = await battleLinks(
    db,
    rows.map((r) => r.battle_id),
  );
  return rows.map((r) => {
    const { battle, versus } = battleOfRow(r, links);
    return {
      subject_tag: r.player_tag,
      subject_name: r.name ?? r.player_tag,
      subjects: [{ tag: r.player_tag, kind: "player", name: r.name ?? null }],
      at: iso(r.created_at),
      observed_at: iso(r.updated_at),
      kind: "battle_highlight",
      section: "battles",
      facts: {
        player_tag: r.player_tag,
        name: r.name ?? null,
        // The post's id (0292: a highlight is a post with a battle
        // attached). highlight_id carries the same value, so a reader
        // keyed on it still finds one id per highlight; before 0292 it was
        // the highlight's uuid.
        highlight_id: r.post_id,
        post_id: r.post_id,
        words: r.words,
        battle,
        ...(r.yours && r.share_id ? { share_url: postUrl(r.share_id) } : {}),
      },
      ...(versus ? { [VERSUS]: versus } : {}),
      [STORY]: {
        id: r.item_id,
        revision: Math.max(1, Number(r.revision) || 1),
      },
    };
  });
}

/**
 * A player's highlights (their posts about battles), newest first, for
 * players_highlights (slice 6, #764): every one they posted, not a window's, finished as the timeline
 * serves an item. The calling tool selects only the public battle fields.
 */
export async function playerHighlights(
  db,
  tag,
  { accountId, timezone = "UTC", limit = 30, now = Date.now() },
) {
  const items = await highlightItems(db, [{ kind: "player", tag }], {
    accountId,
    fromMs: -1,
    toMs: now,
    basis: "occurred",
  });
  return items
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, limit)
    .map((it) => finishedStory(it, -1, "occurred", timezone));
}

/** A highlight or an attested fact as the timeline serves it: its story
 *  as id and revision, then the fields every served item carries. */
export function finishedStory(it, fromMs, basis, timezone) {
  const { [STORY]: story, ...rest } = it;
  const out = {
    id: story.id ?? storyId(...story.key),
    revision: story.revision ?? 1,
    ...rest,
  };
  out.observed_at ??= out.at;
  finishItem(out, { fromMs, basis, timezone });
  return out;
}
/** The same moment written twice (feedback #48, Gym #121) is one: kept at
 *  its first instant (`items` sorted by `at`), with the newer evidence and
 *  the lowest ledger row's story (#111). The builder's, and Home's live
 *  facts' (Codex on #824), so both name one fact by one id. */
export function collapseRepeats(items) {
  const seen = new Map();
  return items.filter((it) => {
    const key = dedupeKey(it);
    const kept = seen.get(key);
    if (kept) {
      if (
        it.evidence &&
        kept.evidence &&
        it.evidence.observed_at > kept.evidence.observed_at
      )
        Object.assign(kept, {
          evidence: it.evidence,
          [EVIDENCE]: it[EVIDENCE],
          observed_at: it.observed_at,
        });
      // The collapsed row's story is the lower ledger row's, whichever
      // of the two came first by instant (#111).
      const [a, b] = [kept[STORY]?.key, it[STORY]?.key];
      if (
        a &&
        b &&
        a[0] === b[0] &&
        LEDGERS.has(a[0]) &&
        BigInt(b[1]) < BigInt(a[1])
      )
        kept[STORY] = it[STORY];
      return false;
    }
    seen.set(key, it);
    return true;
  });
}

/**
 * One answer to feedback as its item (#536 stage 2): the item as filed
 * and the answer as given. Its story is the feedback item, so a revised
 * answer is the same id at a higher revision. The words are the event's
 * (from 11.13.0); an event from before carries none, and its words are
 * the item's own only while it is still the latest answer, else null.
 */
function answerItem(r) {
  const d = r.detail ?? {};
  const found = r.fb_id !== null && r.fb_id !== undefined;
  const latest = found && r.answer_no === r.answers;
  const said = (key, current) =>
    key in d ? (d[key] ?? null) : latest ? (current ?? null) : null;
  const message =
    r.fb_message === null || r.fb_message === undefined
      ? null
      : String(r.fb_message).slice(0, FEEDBACK_MESSAGE_LEAD);
  return {
    subject_tag: null,
    subject_name: "your account",
    subjects: [],
    at: iso(r.created_at),
    observed_at: iso(r.created_at),
    kind: `account_${FEEDBACK_RESPONDED}`,
    section: "account",
    facts: {
      feedback_id: d.feedback_id ?? null,
      status: d.status ?? null,
      response: said("response", r.fb_response),
      shipped_in: said("shipped_in", r.fb_shipped_in),
      area: r.fb_area ?? null,
      category: r.fb_category ?? null,
      message,
      filed_at: iso(r.fb_filed_at),
      answered_at: iso(r.created_at),
      count: 1,
      apps: [],
    },
    // An event that names no item of the account's keeps its own story.
    [STORY]: !found
      ? moment("account_event", String(r.event_id))
      : {
          key: ["feedback", String(r.fb_id)],
          revision: Math.max(1, r.answer_no),
        },
  };
}
