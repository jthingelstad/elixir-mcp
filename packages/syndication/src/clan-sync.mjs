/** A clan's activity, told in the clan's own Discord channel (Clan
 *  ▸ Social ▸ Discord; Jamie, 2026-10-10: a lighter, in-Elixir version of
 *  the elixir-mcp-discord agent, "event driven not schedule based on
 *  activity landing in the clan timeline").
 *
 *  The channel is an editor, not a syndication of the timeline (Jamie,
 *  2026-10-11: "it can't just be syndication of the timeline ... it can
 *  either use AI or it can use some code to figure out a better way to
 *  frame up what's happening"). Each run groups the clan's new timeline
 *  items into stories (`buildStories`, clan-engine stories.mjs): one
 *  member's one battle, same-kind milestones across members, a sitting
 *  that grows. It skips some by rule, each skip and its reason recorded
 *  in the delivery history, holds a story until it has been quiet a few
 *  minutes (a wake on the timeline-hold queue, which delays it five), and
 *  edits a story's post in place only when the story truly grows.
 *  Elixir writes each story itself (`renderStory`, with what the record
 *  adds: `storyContext`), with no clock time; each post ends with one
 *  link back to Elixir that Discord never previews (`story-link.mjs`,
 *  Jamie 2026-11-12); the timeline
 *  cross-post (sync.mjs) keeps its one line per item, links and all.
 *
 *  Run by the timeline-sync Lambda when a wake (wake.mjs) names the clan.
 *  It reads the clan's timeline as its members read it (`clanMember`:
 *  clan-visible facts, never a leaders-only one), from its own pointer,
 *  keeps the categories in effect (the leaders' switches over the
 *  policy's defaults, `activityCategories`), and writes timeline-discord/
 *  outbox objects of kind `clan_activity` for the relay, which posts a
 *  new story and edits a grown one.
 *
 *  A departure is posted as the roster tells it ("departed"); a leader's
 *  word on it is never a post of its own: it edits the departure's post
 *  to say "was removed" or "left on their own" (Jamie: a kick is never
 *  told as a leave). When both arrive in one run, the departure is
 *  posted once, already classified.
 *
 *  With the clan's model on, the model is the editor (clan-engine
 *  editor.mjs): it is handed the run's stories, each with Elixir's own
 *  post and what Elixir knows (the clan, `clanContext`; the items'
 *  facts; its members' records, `clanStoryFacts`; how often the channel
 *  told of them this week), may look things up in the clan's record for
 *  two rounds (`editorResearch`, read-only), and answers in the third at
 *  the latest: posts, each telling one story or several together, and
 *  skips with a reason. Each round is one request of the model service's
 *  unattended use (`rewrite`: its caps, its record), and the run is one
 *  use against the day's cap. A story the model does not tell, or a post
 *  that fails the engine's checks, is Elixir's own; so is every story
 *  when the model cannot be used or the run's time runs short.
 *
 *  The model is asked outside any transaction: the run plans under the
 *  row's lock and commits, edits, then writes under the lock again, and
 *  writes nothing when the connection changed meanwhile. A session lock
 *  per clan keeps one run at a time across the wait. */
import { DISCORD_CONTENT_MAX, DISCORD_POSTS_MAX } from "@elixir-mcp/contracts";
import {
  ACTIVITY_CATEGORIES,
  DEPARTURE_CLASSIFIED,
  EDITOR_ROUNDS,
  EDITOR_STORIES_MAX,
  EDITOR_TODAY_MAX,
  STORY_EDIT_LATEST,
  STORY_EDIT_MS,
  STORY_RETOLD_MS,
  STORY_SKIPS,
  STORY_TODAY_MS,
  activityCategories,
  activityCategory,
  activityShareable,
  buildStories,
  clanContext,
  declaredGoals,
  editorAnswer,
  editorNext,
  editorPreviewRequest,
  editorRequest,
  editorStory,
  escapeDiscord,
  foldToday,
  leadSafe,
  renderStory,
  storyBattleId,
  storyReady,
  storyValue,
} from "@elixir-mcp/clan-engine";
import {
  buildTimeline,
  classifiedExitLinks,
  storyId,
  isPublishable,
  learnedLate,
  timelineNews,
} from "@elixir-mcp/timeline/entries";
import { postRevision, readCapped } from "./sync.mjs";
import { clanStoryFacts } from "./story-facts.mjs";
import { battleLinks } from "@elixir-mcp/record/battle-links";
import { TIMELINE_LOOKBACK_MS } from "@elixir-mcp/timeline/lookback";
import {
  clanPageUrl,
  storyBattleIds,
  storyLink,
  withLink,
} from "./story-link.mjs";
import { storyContext } from "./story-context.mjs";
import { agoWords, editorResearch, unescape } from "./editor-research.mjs";
import {
  aside,
  newLedgerId,
  readbackCandidates,
  recordPosts,
  recordRun,
  runRawKey,
} from "./quality.mjs";

const DAY_MS = 24 * 3600_000;
/** The timeline's reach, its one look-back (lookback.mjs): a pointer
 *  older than this reads from here. */
const REACH_MS = TIMELINE_LOOKBACK_MS;
const TOLD_KEEP_DAYS = 31;
/** A departure's post edited by a leader's word on it: above any
 *  revision the roster's own item reaches. */
const CLASSIFIED_REVISION = 1000;
/** A leader's word on a departure edits the departure nearest it, within
 *  this much (its left_at, or the word itself for a removal). */
const DEPARTURE_NEAR_MS = DAY_MS;
/** A member's recent moments told with a rewritten post, and for how
 *  many of a run's members (each is one timeline read before the
 *  model's wait). */
const REWRITE_MOMENTS_MAX = 3;
const REWRITE_MOMENT_MEMBERS = 8;
/** The stories a leader may preview in the clan's voice. */
const PREVIEW_MAX = 5;
/** How far back the channel's history about a member is told. */
const HISTORY_MS = 7 * DAY_MS;
/** A story the clan's model chose not to tell, as its told row says. */
const EDITOR_SKIP = "editor";
/** Time a round of the editor needs to start: the model's wait (at
 *  most 50 s, the bridge's) and the write after it. */
const EDITOR_ROUND_MS = 25_000;
/** An edited post's items are read again from this long before it was
 *  first posted (what it told was learned a few minutes before). */
const REREAD_MS = 3600_000;
/** The session lock's namespace ("clan"), beside the clan's tag. */
const LOCK_NS = 0x636c616e;

const observedMs = (it) => Date.parse(it.observed_at ?? it.at);
const memberTag = (it) => it.facts?.player_tag ?? null;
const byTime = (a, b) =>
  (a.sort_at ?? a.at ?? "").localeCompare(b.sort_at ?? b.at ?? "");

/** The wake id for a clan: its tag without the #, which S3 keys and
 *  queue logs read plainly. */
export const clanWakeId = (clanTag) => `clan-${String(clanTag).slice(1)}`;

/** A post's content: the story's words escaped for Discord (a name is
 *  shown as typed and never starts a heading or a list), within
 *  Discord's limit, and, for a post, the one link back to Elixir on its
 *  own line, never previewed (`story-link.mjs`). No stamp. A skip's
 *  excerpt is never posted and carries no link. */
const postContent = (text, link = null) =>
  withLink(leadSafe(escapeDiscord(text)).slice(0, DISCORD_CONTENT_MAX), link);

/** A model post telling several stories links where they all do, or to
 *  the clan's Feed when they differ. */
const mergedLink = (links, clanTag) => {
  const set = new Set(links.filter(Boolean));
  return set.size === 1 ? [...set][0] : clanPageUrl(clanTag, "feed");
};

async function inTransaction(db, fn) {
  await db.query("begin");
  try {
    const out = await fn();
    await db.query("commit");
    return out;
  } catch (err) {
    await db.query("rollback");
    throw err;
  }
}

const ROW_SQL = `select d.channel_id, d.webhook_sealed, d.webhook_fp, d.enabled,
            d.enabled_at, d.synced_to, d.updated_at, d.categories,
            d.rewrite, c.name as clan_name
       from clan_activity_discord d
       left join clan c on c.clan_tag = d.clan_tag
      where d.clan_tag = $1`;

/**
 * @param {import("pg").ClientBase} db
 * @param {string} clanTag
 * @param {{
 *   outbox: Function,
 *   readStatus?: (channelId: string) => Promise<object|null>,
 *   policyFor: (db: any, clanTag: string) => Promise<object|null>,
 *   pitchFor?: ((db: any, clanTag: string) => Promise<object|null>) | null,
 *   voiceFor?: ((db: any, clanTag: string) => Promise<string|null>) | null,
 *   rewrite?: ((db: any, clanTag: string, request: object,
 *     opts: { run: string, round: number }) => Promise<{ ok: boolean,
 *     answer?: object, calls?: object[], content?: object[],
 *     code?: string }>) | null,
 *   readHistory?: (channelId: string) => Promise<object|null>,
 *   remainingMs?: () => number,
 *   editor?: boolean,
 *   captureRun?: ((key: string, body: object) => Promise<unknown>) | null,
 *   now?: number,
 * }} deps
 *   `captureRun` keeps a model run's raw inputs and answers (the archive
 *   bucket's discord-runs/, 30 days) for the quality ledger.
 */
export async function syncClan(db, clanTag, given) {
  const deps = { ...given, now: given.now ?? Date.now() };
  const minute = `${clanWakeId(clanTag)}.${Math.floor(deps.now / 60_000)}`;
  // One run per clan at a time, held across the model's wait without a
  // transaction or a row lock (a leader's save is never held up by it).
  // A run that finds another under way comes back after the hold: never
  // waiting here, which would hold up the wakes batched with it.
  const {
    rows: [{ locked }],
  } = await db.query(
    "select pg_try_advisory_lock($1, hashtext($2)) as locked",
    [LOCK_NS, clanTag],
  );
  if (!locked) {
    await deps.outbox(
      "timeline-hold",
      { v: 1, clan_tag: clanTag },
      { id: minute, once: true },
    );
    return { skipped: "busy" };
  }
  try {
    const plan = await inTransaction(db, async () => {
      const p = await planRun(db, clanTag, deps);
      if (p.out || p.request || p.editor) return p;
      return { out: await writeRun(db, clanTag, deps, p, null) };
    });
    if (plan.out) return plan.out;
    // The clan's model edits on the editor's own queue, one clan a run.
    if (plan.editor) {
      await deps.outbox(
        "timeline-editor",
        { v: 1, clan_tag: clanTag },
        { id: minute, once: true },
      );
      return { editor: "queued", ready: plan.editor };
    }
    const run = `${clanWakeId(clanTag)}.${deps.now}`;
    const r = await edit(plan.request, {
      turn: (request, round) =>
        deps
          .rewrite(db, clanTag, request, { run, round })
          .catch(() => ({ ok: false, code: "error" })),
      research: editorResearch(db, clanTag, {
        nowMs: deps.now,
        history: () =>
          deps.readHistory?.(plan.row.channel_id) ?? Promise.resolve(null),
        except: plan.itemIds,
      }),
      remainingMs: deps.remainingMs,
    });
    return await inTransaction(db, async () => {
      // The connection as it is now: written only while it is the same.
      const {
        rows: [row],
      } = await db.query(`${ROW_SQL} for update of d`, [clanTag]);
      if (
        !row?.enabled ||
        row.webhook_fp !== plan.row.webhook_fp ||
        row.synced_to.getTime() !== plan.row.synced_to.getTime()
      ) {
        // Nothing of it is posted, but the run happened and cost the
        // clan: the quality ledger keeps it, as "changed".
        await recordChangedRun(db, clanTag, deps, plan, { ...r, run });
        return { skipped: "changed", rewrite_code: r.ok ? null : r.code };
      }
      // What the leaders chose to post is read again too: a category, or
      // the rewrite, turned off during the model's wait holds for these
      // stories. The pointer stays, so a fresh run tells what is still on.
      if (
        row.rewrite !== plan.row.rewrite ||
        JSON.stringify(row.categories) !== JSON.stringify(plan.row.categories)
      ) {
        await recordChangedRun(db, clanTag, deps, plan, { ...r, run });
        await deps.outbox(
          "timeline-hold",
          { v: 1, clan_tag: clanTag },
          { id: `${minute}.changed`, once: true },
        );
        return { skipped: "changed", rewrite_code: r.ok ? null : r.code };
      }
      return writeRun(db, clanTag, deps, { ...plan, row }, { ...r, run });
    });
  } finally {
    await db
      .query("select pg_advisory_unlock($1, hashtext($2))", [LOCK_NS, clanTag])
      .catch(() => {});
  }
}

/**
 * The editor's rounds: each a request to the clan's model; between them
 * the lookups it asked for, run read-only. Its answer by the last round,
 * or why there is none. `read` is every lookup's answer, which the
 * checks count as what the model was given; `trail` is each round as
 * the quality ledger keeps it (what was asked for and answered, its
 * model and about what it cost), and `messages` the conversation as it
 * stood at the last round.
 */
async function edit(request, { turn, research, remainingMs = null }) {
  let req = request;
  const read = [];
  const trail = [];
  let lookups = 0;
  let rounds = 0;
  const done = (out) => ({
    ...out,
    read,
    rounds,
    lookups,
    trail,
    messages: req.messages,
  });
  for (let round = 1; round <= EDITOR_ROUNDS; round += 1) {
    if (remainingMs && remainingMs() < EDITOR_ROUND_MS)
      return done({ ok: false, code: "deadline" });
    const r = await turn(req, round);
    rounds = round;
    const step = {
      round,
      ok: r?.ok === true,
      ...(r?.model ? { model: r.model } : {}),
      ...(r?.cost ? { cost: r.cost } : {}),
    };
    trail.push(step);
    if (!r?.ok) {
      step.code = r?.code ?? "error";
      return done({ ok: false, code: step.code });
    }
    if (r.answer !== undefined) {
      step.answer = r.answer;
      return done({ ok: true, answer: r.answer });
    }
    step.calls = r.calls ?? [];
    if (round === EDITOR_ROUNDS || !r.calls?.length)
      return done({ ok: false, code: "no_answer" });
    const results = await research(r.calls);
    step.results = results.map((x) => ({ id: x.id, text: `${x.text}` }));
    lookups += results.length;
    read.push(...results.map((x) => `${x.text}`));
    req = editorNext(req, r, results, round + 1);
  }
  return done({ ok: false, code: "no_answer" });
}

/** The categories in effect and the kinds they post. */
async function postingKinds(db, clanTag, row, policyFor) {
  const policy = await policyFor(db, clanTag);
  const categories = activityCategories(row.categories, policy?.values ?? null);
  const kinds = Object.entries(categories)
    .filter(([, on]) => on)
    .flatMap(([key]) => ACTIVITY_CATEGORIES[key].kinds);
  if (categories.members) kinds.push(DEPARTURE_CLASSIFIED);
  return { categories, kinds, policy };
}

/** The item a post is nearest to `ms`, within the departure window. */
function nearest(list, ms, atOf) {
  let best = null;
  let gap = Infinity;
  for (const x of list) {
    const d = Math.abs(atOf(x) - ms);
    if (Number.isFinite(d) && d <= DEPARTURE_NEAR_MS && d < gap) {
      best = x;
      gap = d;
    }
  }
  return best;
}

/**
 * What the channel told before about these items, and what it told this
 * week about their members: the memory `buildStories` decides with.
 */
async function storyMemory(db, clanTag, items, now) {
  const { rows: toldRows } = await db.query(
    `select t.item_id, t.revision, t.story_key, t.digest, t.skipped,
            t.skip_reason,
            (select count(*)::int from clan_activity_discord_told s
              where s.clan_tag = t.clan_tag and s.story_key = t.item_id)
              as story_size
       from clan_activity_discord_told t
      where t.clan_tag = $1 and t.item_id = any($2::text[])`,
    [clanTag, items.map((it) => it.id)],
  );
  const told = new Map(toldRows.map((r) => [r.item_id, r]));
  const players = [...new Set(items.map(memberTag).filter(Boolean))];
  const battles = [...new Set(items.map(storyBattleId).filter(Boolean))];
  const battlesTold = new Set();
  const valuesTold = new Set();
  if (players.length) {
    const { rows } = await db.query(
      `select kind, player_tag, battle_id, told_value
         from clan_activity_discord_told
        where clan_tag = $1 and not skipped and player_tag = any($2::text[])
          and (battle_id = any($3::text[])
               or (told_value is not null and item_at > $4))`,
      [clanTag, players, battles, new Date(now - STORY_RETOLD_MS)],
    );
    for (const r of rows) {
      if (r.battle_id) battlesTold.add(`${r.player_tag}|${r.battle_id}`);
      if (r.told_value)
        valuesTold.add(`${r.kind}|${r.player_tag}|${r.told_value}`);
    }
  }
  return { told, battlesTold, valuesTold };
}

/** A member's battles read for their day: today and the sitting that
 *  began before it. */
const TODAY_BATTLES_MS = STORY_TODAY_MS + 6 * 3600_000;

/**
 * What the channel posted about these members today (`foldToday`'s
 * `today`), each post newest first: when it was first posted, its
 * revision, the member's own moments, battles and kinds in it, whether
 * it tells their sitting, its words as last sent, and whether it may still be edited (one
 * member's, recent, one of the channel's newest, its items read again).
 * And each member's battle times today, which say what one sitting is.
 */
async function toldToday(db, clanTag, row, tags, now) {
  const posts = new Map();
  const battles = new Map();
  if (!tags.length) return { posts, battles };
  // Their battles, read even when nothing was posted about them today:
  // one run's move and sitting are one post by them too.
  const { rows: played } = await db.query(
    `select player_tag, battle_time from battle_participant
      where player_tag = any($1::text[]) and battle_time > $2
      order by battle_time`,
    [tags, new Date(now - TODAY_BATTLES_MS)],
  );
  for (const r of played)
    battles.set(r.player_tag, [
      ...(battles.get(r.player_tag) ?? []),
      r.battle_time.getTime(),
    ]);
  const since = new Date(now - STORY_TODAY_MS);
  const { rows } = await db.query(
    `select coalesce(story_key, item_id) as post_key, item_id, kind,
            player_tag, item_at, revision, battle_id, told_at
       from clan_activity_discord_told
      where clan_tag = $1 and not skipped and told_at > $2`,
    [clanTag, since],
  );
  const byKey = new Map();
  for (const r of rows) {
    const p = byKey.get(r.post_key) ?? {
      key: r.post_key,
      players: new Set(),
      item_ids: [],
      moments: [],
      revision: 0,
      told_ms: 0,
      of: new Map(),
    };
    if (r.player_tag) p.players.add(r.player_tag);
    p.item_ids.push(r.item_id);
    if (r.item_at) p.moments.push(r.item_at.getTime());
    // What it told about each member: a post the editor told for several
    // members is each one's own moments, battles and kinds (Codex on #542).
    const m = p.of.get(r.player_tag) ?? {
      moments: [],
      battles: [],
      sitting: false,
      kinds: [],
    };
    if (r.item_at) m.moments.push(r.item_at.getTime());
    if (r.battle_id) m.battles.push(r.battle_id);
    if (r.kind === "session_standout") m.sitting = true;
    if (!m.kinds.includes(r.kind)) m.kinds.push(r.kind);
    p.of.set(r.player_tag, m);
    p.revision = Math.max(p.revision, r.revision);
    p.told_ms = Math.max(p.told_ms, r.told_at.getTime());
    byKey.set(r.post_key, p);
  }
  const mine = [...byKey.values()].filter((p) =>
    tags.some((t) => p.players.has(t)),
  );
  if (!mine.length) return { posts, battles };
  // The channel's posts as the quality ledger has them: when each was
  // first posted, which are the newest, and their words as last sent.
  const { rows: sent } = await db.query(
    `select post_key,
            min(handed_at) filter (where action = 'post') as first_at,
            (array_agg(content order by handed_at desc))[1] as content
       from discord_post
      where clan_tag = $1 and feature = 'clan_activity' and webhook_fp = $2
        and action in ('post', 'edit') and handed_at > $3
      group by post_key`,
    [clanTag, row.webhook_fp, since],
  );
  const ledger = new Map(sent.map((r) => [r.post_key, r]));
  const newest = new Set(
    sent
      .filter((r) => r.first_at)
      .sort((a, b) => b.first_at - a.first_at)
      .slice(0, STORY_EDIT_LATEST)
      .map((r) => r.post_key),
  );
  for (const p of mine) {
    const l = ledger.get(p.key);
    p.first_ms = l?.first_at?.getTime() ?? p.told_ms;
    p.content = l?.content ? unescape(l.content) : null;
    p.editable =
      p.players.size === 1 &&
      newest.has(p.key) &&
      p.first_ms >= now - STORY_EDIT_MS;
    p.items = null;
  }
  // An edit tells what the post told: its items, read again.
  const editable = mine.filter((p) => p.editable);
  if (editable.length) {
    const ids = new Set(editable.flatMap((p) => p.item_ids));
    const { timeline } = await buildTimeline(
      db,
      [{ kind: "clan", tag: clanTag, scope: "comprehensive" }],
      {
        fromMs:
          Math.min(...editable.flatMap((p) => [p.first_ms, ...p.moments])) -
          REREAD_MS,
        toMs: now,
        clanMember: true,
        filter: (it) => ids.has(it.id),
      },
    );
    const found = new Map(timeline.map((it) => [it.id, it]));
    for (const p of editable) {
      const items = p.item_ids.map((id) => found.get(id));
      // Not all of it read again: it is not edited, never half told.
      p.items = items.every(Boolean) ? items.sort(byTime) : null;
      p.editable = p.items !== null;
    }
  }
  for (const p of mine.sort((a, b) => b.first_ms - a.first_ms))
    for (const t of p.players)
      if (tags.includes(t))
        posts.set(t, [...(posts.get(t) ?? []), { ...p, ...p.of.get(t) }]);
  return { posts, battles };
}

/** One told row: what the channel remembers of an item. */
const toldRow = (it, extra) => ({
  item_id: it.id,
  revision: postRevision(it),
  kind: it.kind,
  player_tag: memberTag(it),
  item_at: it.at ?? null,
  story_key: null,
  battle_id: storyBattleId(it),
  told_value: storyValue(it),
  digest: null,
  skipped: false,
  skip_reason: null,
  ...extra,
});

/**
 * The run under the row's lock: the stories to post (each a key, a
 * revision, its items and Elixir's words for it), what is skipped, what
 * is held, what to record as told, and, with the rewrite on, the request
 * for the clan's model. `out` when the run is over before posting
 * anything.
 */
async function planRun(
  db,
  clanTag,
  {
    readStatus = async () => null,
    policyFor,
    pitchFor = null,
    voiceFor = null,
    rewrite = null,
    editor = false,
    now = Date.now(),
  },
) {
  const {
    rows: [row],
  } = await db.query(`${ROW_SQL} for update of d`, [clanTag]);
  if (!row || !row.enabled) return { out: { skipped: "off" } };

  const status = await readStatus(row.channel_id);
  if (
    (status?.state === "gone" || status?.state === "forum") &&
    status.webhook === row.webhook_fp &&
    Date.parse(status.at) >= row.updated_at.getTime()
  ) {
    // A forum channel's webhook takes no plain message (2026-10-11).
    const reason = status.state === "forum" ? "webhook_forum" : "webhook_gone";
    await db.query(
      `update clan_activity_discord
          set enabled = false, disabled_reason = $3,
              disabled_at = $2
        where clan_tag = $1`,
      [clanTag, new Date(now), reason],
    );
    return { out: { disabled: reason } };
  }

  // What is on: the leaders' switches over the policy's defaults. No
  // policy, or nothing on, posts nothing, and the pointer moves on (no
  // backfill when a category is turned on later).
  const { categories, kinds, policy } = await postingKinds(
    db,
    clanTag,
    row,
    policyFor,
  );
  if (!kinds.length) {
    await advance(db, clanTag, now);
    return { out: { skipped: "nothing_on" } };
  }

  const enabledMs = row.enabled_at.getTime();
  const fromMs = Math.max(enabledMs, now - REACH_MS, row.synced_to.getTime());
  let toMs = now;
  const subjects = [{ kind: "clan", tag: clanTag, scope: "comprehensive" }];
  // A member sitting learned a day or more after play is not news for the
  // channel (it is told on Elixir at its played time). [engineering, 2026-11-23]
  const wanted = (it) =>
    isPublishable(it) &&
    !learnedLate(it) &&
    (activityShareable(it, categories) ||
      (it.kind === DEPARTURE_CLASSIFIED && categories.members));
  let narrowed = false;
  let items = [];
  if (
    fromMs < toMs &&
    (await timelineNews(db, subjects, { fromMs, toMs, kinds })).any
  ) {
    const got = await readCapped(
      (from, to) =>
        buildTimeline(db, subjects, {
          fromMs: from,
          toMs: to,
          clanMember: true,
          filter: wanted,
        }),
      fromMs,
      toMs,
    );
    ({ toMs, narrowed } = got);
    items = got.timeline.filter((it) => observedMs(it) > enabledMs);
  }

  const memory = await storyMemory(db, clanTag, items, now);
  const { told } = memory;
  const fresh = items
    .filter(
      (it) =>
        it.kind !== DEPARTURE_CLASSIFIED &&
        (told.get(it.id)?.revision ?? 0) < postRevision(it),
    )
    .sort(byTime);
  const classified = items
    .filter((it) => it.kind === DEPARTURE_CLASSIFIED && !told.has(it.id))
    .sort(byTime);

  const { stories, skips } = buildStories(fresh, memory);
  // A story is held until it has been quiet a few minutes: the items one
  // moment produces arrive as one post. The pointer stays before it.
  const waiting = [];
  const held = [];
  for (const s of stories)
    (storyReady(s, now, observedMs) ? waiting : held).push(s);
  // One member's sitting is one story a day (2026-10-12): what the
  // channel told about them today takes in more of it, or skips it.
  const today = await toldToday(
    db,
    clanTag,
    row,
    [...new Set(waiting.flatMap((s) => s.items.map(memberTag)))].filter(
      Boolean,
    ),
    now,
  );
  const folded = foldToday(waiting, today.posts, { battles: today.battles });
  const ready = folded.stories;
  skips.push(...folded.skips);

  // A post: the key and revision it goes under, and the story it tells.
  const posts = ready.map((s) => {
    const revision = Math.max(...s.items.map(postRevision));
    return {
      key: s.key,
      // An earlier post told with more: above any revision it was sent at.
      revision: s.edit ? Math.max(revision, s.base_revision + 1) : revision,
      story: s,
      // Told before: the relay edits its post (the quality ledger's action).
      retold: Boolean(s.edit) || told.has(s.key),
    };
  });
  const toldNow = [];
  for (const p of posts)
    for (const it of p.story.items)
      toldNow.push(
        toldRow(it, {
          story_key: p.key,
          digest: it.id === p.key ? p.story.digest : null,
          // An edit's revision is its post's, so the next one is above it.
          ...(p.story.edit && it.id === p.key ? { revision: p.revision } : {}),
        }),
      );
  for (const k of skips)
    toldNow.push(
      toldRow(k.item, {
        story_key: k.story_key,
        // A story told before that only grew stays told, not skipped.
        skipped: k.reason !== "only_grew",
        skip_reason: k.reason,
      }),
    );

  const heldWords = [];
  const links = await classifiedExitLinks(
    db,
    clanTag,
    classified,
    fromMs,
    toMs,
  );
  for (const c of classified) {
    const tag = memberTag(c);
    // The departure this word is about: the one nearest its left_at (a
    // leader's answer to a departure) or the word itself (a removal,
    // said as it is done), never just the player's latest.
    const link = links.get(c.id);
    const exact =
      link && storyId("clan_event", `lifecycle:${link.occasion_id}`);
    if (link && !link.event_id) {
      if (Date.parse(link.match_until) > now) heldWords.push(c);
      else toldNow.push(toldRow(c, { revision: 1, story_key: c.id }));
      continue;
    }
    const target = Date.parse(c.facts?.left_at ?? c.at);
    const departure = (s) =>
      s.items[0].kind === "member_left" &&
      memberTag(s.items[0]) === tag &&
      (!exact || s.items[0].id === exact);
    // Its departure is held: so is the word, told with it.
    if (
      tag &&
      nearest(held.filter(departure), target, (s) => Date.parse(s.items[0].at))
    ) {
      heldWords.push(c);
      continue;
    }
    toldNow.push(toldRow(c, { revision: 1, story_key: c.id }));
    if (!tag) continue;
    // Posted in this run: post it once, as the leader told it.
    const here = nearest(
      posts.filter((p) => departure(p.story)),
      target,
      (p) => Date.parse(p.story.items[0].at),
    );
    if (here) {
      here.story = { ...here.story, items: [c] };
      here.revision = CLASSIFIED_REVISION + 1;
      toldNow.find((t) => t.item_id === here.key).revision = here.revision;
      continue;
    }
    // Posted before: edit that post. A row told before 0220 has no
    // time; it is used only when it is the player's one departure.
    const { rows } = await db.query(
      `select item_id, revision, item_at from clan_activity_discord_told
        where clan_tag = $1 and kind = 'member_left' and player_tag = $2
          and not skipped`,
      [clanTag, tag],
    );
    const left = exact
      ? rows.find((r) => r.item_id === exact)
      : (nearest(
          rows.filter((r) => r.item_at),
          target,
          (r) => r.item_at.getTime(),
        ) ?? (rows.length === 1 && !rows[0].item_at ? rows[0] : null));
    if (!left) continue;
    const revision = Math.max(left.revision, CLASSIFIED_REVISION) + 1;
    posts.push({
      key: left.item_id,
      revision,
      story: { key: left.item_id, items: [c] },
      edit: true,
      retold: true,
    });
    toldNow.push({
      ...toldRow(c, {}),
      item_id: left.item_id,
      revision,
      kind: "member_left",
      item_at: left.item_at ? left.item_at.toISOString() : null,
      battle_id: null,
      told_value: null,
    });
  }

  // The pointer never passes a held story: its items are read again.
  const heldFrom = Math.min(
    ...[...held.flatMap((s) => s.items), ...heldWords]
      .map(observedMs)
      .filter(Number.isFinite),
  );
  if (heldFrom <= toMs) toMs = Math.max(fromMs, heldFrom - 1);

  // What the record adds, and Elixir's words for each story.
  const recorded = skips.filter((k) => k.record);
  const rosterTags = posts
    .flatMap((p) => p.story.items)
    .filter(
      (it) =>
        activityCategory(it) === "members" || it.kind === DEPARTURE_CLASSIFIED,
    )
    .map(memberTag);
  const modelOn = Boolean(posts.length && row.rewrite && rewrite);
  // Stories for the clan's model, outside its own queue: sent there,
  // and nothing is written here (that run reads them again).
  if (modelOn && !editor) return { editor: posts.length };
  const batch = modelOn ? posts.slice(0, EDITOR_STORIES_MAX) : [];
  const tags = [
    ...new Set(
      [
        ...rosterTags,
        ...batch.flatMap((p) => p.story.items.map(memberTag)),
      ].filter(Boolean),
    ),
  ];
  // One pg client: one query at a time (docs/ENGINEERING.md). Moments
  // are one timeline read per member inside the timeline-sync Lambda's
  // budget, before the model's wait: a few, for the first members, and
  // never the items this run is posting.
  const story =
    tags.length || modelOn
      ? await clanStoryFacts(db, clanTag, {
          playerTags: tags,
          nowMs: now,
          // A member's recent moments only while the channel posts
          // milestones: the leaders' switch holds for what the model may
          // tell, too.
          moments: modelOn &&
            categories.milestones === true && {
              max: REWRITE_MOMENTS_MAX,
              members: REWRITE_MOMENT_MEMBERS,
              except: batch.flatMap((p) => [
                p.key,
                ...p.story.items.map((it) => it.id),
              ]),
            },
        })
      : { clan: null, members: {} };
  const context = await storyContext(
    db,
    clanTag,
    posts.map((p) => p.story),
    { nowMs: now },
  );
  const ctxFor = (s) => ({
    ...(context.get(s.key) ?? {}),
    members: story.members,
    nowMs: now,
  });
  for (const p of posts) p.render = renderStory(p.story, ctxFor(p.story));
  // The page each post links back to: the record's battles, one read.
  const battles = await battleLinks(
    db,
    storyBattleIds(posts.map((p) => p.story)),
  );
  for (const p of posts)
    p.link = storyLink(p.story.items, { clanTag, battles });
  const skipped = recorded.map((k) => ({
    key: k.item.id,
    reason: STORY_SKIPS[k.reason] ?? k.reason,
    excerpt: renderStory({ key: k.item.id, items: [k.item] }, ctxFor({})),
    // For the quality ledger: what the skip was of.
    items: [k.item],
  }));

  const plan = {
    row,
    posts,
    skipped,
    held: held.length,
    toldNow,
    toMs,
    narrowed,
    request: null,
    itemIds: items.map((it) => it.id),
  };
  if (!modelOn) return plan;
  const built = await editorPackets(db, clanTag, row, batch, {
    policy,
    pitchFor,
    voiceFor,
    now,
    story,
    today: today.posts,
  });
  plan.stories = built.stories;
  plan.request = editorRequest({
    context: built.context,
    stories: built.stories,
  });
  return plan;
}

/**
 * What the clan's model is told for some posts: the clan block (the
 * cached prefix) and one packet per post, with Elixir's own words for
 * its story, its members' records and what the channel already told of
 * them this week. The clan's voice is its one setting (2026-10-20), read
 * through `voiceFor` (the drafts read the same one); a preview may try
 * another (`voice`).
 */
async function editorPackets(
  db,
  clanTag,
  row,
  posts,
  {
    policy = null,
    pitchFor = null,
    voiceFor = null,
    voice: trying = undefined,
    now = Date.now(),
    story,
    today = new Map(),
  },
) {
  const tags = [
    ...new Set(
      posts.flatMap((p) => p.story.items.map(memberTag)).filter(Boolean),
    ),
  ];
  const pitch = pitchFor ? await pitchFor(db, clanTag).catch(() => null) : null;
  const voice =
    trying !== undefined
      ? trying
      : voiceFor
        ? await voiceFor(db, clanTag).catch(() => null)
        : null;
  const history = tags.length
    ? (
        await db.query(
          `select kind, player_tag, count(*)::int as n
             from clan_activity_discord_told
            where clan_tag = $1 and player_tag = any($2::text[])
              and told_at > $3 and not skipped
              and (story_key is null or story_key = item_id)
            group by kind, player_tag`,
          [clanTag, tags, new Date(now - HISTORY_MS)],
        )
      ).rows
    : [];
  const context = clanContext({
    name: row.clan_name,
    pitch: pitch?.values ?? null,
    voice: voice || null,
    goals: policy ? declaredGoals(policy.values) : [],
    facts: story.clan,
  });
  const told = (kind, tag) =>
    history.find((h) => h.kind === kind && h.player_tag === tag)?.n ?? 0;
  const about = posts.map((p) => {
    const items = p.story.items;
    const departing = items.some(
      (it) => it.kind === "member_left" || it.kind === DEPARTURE_CLASSIFIED,
    );
    const people = [...new Set(items.map(memberTag).filter(Boolean))];
    return {
      members: people
        .map((tag) => story.members[tag])
        .filter(Boolean)
        .map((m) =>
          departing
            ? {
                ...m,
                scope: "contribution",
                war: m.war.filter((w) => w.decks_used > 0),
              }
            : m,
        ),
      history: people.map((tag) => ({
        kind: items[0].kind,
        name: story.members[tag]?.name ?? tag,
        // A grown story was told before: itself is not "another".
        count: Math.max(
          0,
          told(items[0].kind, tag) - (p.story.grown || p.revision > 1 ? 1 : 0),
        ),
      })),
      // The channel's other posts about them today, in its words; a
      // departure is told nothing but its own sentence.
      today: (departing ? [] : people).map((tag) => ({
        name: story.members[tag]?.name ?? tag,
        posts: (today.get(tag) ?? [])
          .filter(
            (x) =>
              x.key !== p.key &&
              x.content &&
              !items.some((it) => x.item_ids.includes(it.id)),
          )
          .slice(0, EDITOR_TODAY_MAX)
          .map((x) => ({ ago: agoWords(x.first_ms, now), text: x.content })),
      })),
    };
  });
  const stories = posts.map((p, i) =>
    editorStory(p, { ...about[i], edit: Boolean(p.edit || p.story.grown) }),
  );
  return { context, stories };
}

/** Move the clan's pointer on to `toMs`. */
const advance = (db, clanTag, toMs) =>
  db.query(
    `update clan_activity_discord set synced_to = greatest(synced_to, $2)
      where clan_tag = $1`,
    [clanTag, new Date(toMs)],
  );

/**
 * The planned stories written: with the clan's model on, as its edit
 * (posts in its words that passed the engine's checks, stories told
 * together, stories it skipped with its reason), and every story it did
 * not tell in Elixir's words; the skips handed to the relay for the
 * delivery history; everything recorded as told; the pointer moved on;
 * and a wake for the held stories.
 */
async function writeRun(
  db,
  clanTag,
  { outbox, captureRun = null, now = Date.now() },
  {
    row,
    posts,
    skipped = [],
    held = 0,
    toldNow,
    toMs,
    narrowed,
    stories = [],
    request = null,
  },
  r,
) {
  let edited = { posts: [], skips: [], refused: {} };
  let rewriteCode = null;
  if (request) {
    if (r?.ok)
      // What the model was given: the clan, and every lookup's answer
      // (each post's own stories are added by the checks).
      edited = editorAnswer(
        r.answer,
        stories,
        [request.context, ...(r.read ?? [])].join("\n"),
      );
    else rewriteCode = r?.code ?? "error";
  }
  // The model's posts: the first story's key, under the newest revision
  // of those it tells; a story told with another is recorded under it.
  const byKey = new Map(posts.map((p) => [p.key, p]));
  const toldBy = new Map();
  const content = [];
  const modelPost = new Map(edited.posts.map((e) => [e.key, e]));
  const modelSkip = new Map(edited.skips.map((k) => [k.key, k]));
  for (const e of edited.posts)
    for (const k of e.keys.slice(1)) toldBy.set(k, e.key);
  // The items each post tells, for the quality ledger: a merged post's
  // are every story's it tells.
  const told = new Map();
  for (const p of posts) {
    if (toldBy.has(p.key) || modelSkip.has(p.key)) continue;
    const e = modelPost.get(p.key);
    content.push({
      key: p.key,
      revision: e
        ? Math.max(...e.keys.map((k) => byKey.get(k)?.revision ?? 1))
        : p.revision,
      content: postContent(
        e ? e.text : p.render,
        e
          ? mergedLink(
              e.keys.map((k) => byKey.get(k)?.link),
              clanTag,
            )
          : p.link,
      ),
      ...(e ? { rewritten: true } : {}),
      ledger_id: newLedgerId(),
    });
    told.set(
      p.key,
      (e ? e.keys : [p.key]).flatMap((k) => byKey.get(k)?.story.items ?? []),
    );
  }
  for (const t of toldNow) {
    if (toldBy.has(t.story_key)) t.story_key = toldBy.get(t.story_key);
    else if (modelSkip.has(t.story_key)) {
      t.skipped = true;
      t.skip_reason = EDITOR_SKIP;
    }
  }
  const skips = [
    ...skipped.map((k) => ({
      key: k.key,
      reason: k.reason,
      ...(k.excerpt ? { excerpt: postContent(k.excerpt) } : {}),
      ledger_id: newLedgerId(),
    })),
    ...edited.skips.map((k) => ({
      key: k.key,
      reason: k.reason,
      excerpt: postContent(byKey.get(k.key).render),
      rewritten: true,
      ledger_id: newLedgerId(),
    })),
  ];
  const skippedItems = new Map([
    ...skipped.map((k) => [k.key, k.items ?? []]),
    ...edited.skips.map((k) => [k.key, byKey.get(k.key)?.story.items ?? []]),
  ]);
  await recordQuality(db, clanTag, {
    row,
    now,
    run: request ? (r?.run ?? null) : null,
    content,
    skips,
    told,
    skippedItems,
    retold: new Set(posts.filter((p) => p.retold).map((p) => p.key)),
  });
  if (request && r?.run)
    await recordEditorRun(db, clanTag, {
      captureRun,
      now,
      r,
      request,
      stories,
      edited,
      content,
      skips,
      merged: toldBy.size,
      outcome: rewriteCode ?? "ok",
    });
  const chunks = Math.max(
    Math.ceil(content.length / DISCORD_POSTS_MAX),
    Math.ceil(skips.length / DISCORD_POSTS_MAX),
  );
  // The quality ledger's read-back rides the delivery: up to three of
  // the channel's posts a day old, read after this run's.
  const readback = chunks
    ? ((await aside(db, "clan_activity_readback", () =>
        readbackCandidates(db, {
          destination: row.channel_id,
          webhook_fp: row.webhook_fp,
          nowMs: now,
        }),
      )) ?? [])
    : [];
  for (let i = 0; i < chunks; i += 1) {
    const part = (list) =>
      list.slice(i * DISCORD_POSTS_MAX, (i + 1) * DISCORD_POSTS_MAX);
    await outbox(
      "timeline-discord",
      {
        v: 1,
        kind: "clan_activity",
        account_id: row.channel_id,
        webhook: row.webhook_sealed,
        posts: part(content),
        ...(part(skips).length ? { skipped: part(skips) } : {}),
        ...(i === 0 && readback.length ? { readback } : {}),
      },
      { id: `${clanWakeId(clanTag)}.${now}.${i}` },
    );
  }
  if (toldNow.length)
    await db.query(
      `insert into clan_activity_discord_told
              (clan_tag, item_id, revision, kind, player_tag, item_at, told_at,
               story_key, battle_id, told_value, digest, skipped, skip_reason)
       select $1, x.item_id, x.revision, x.kind, x.player_tag, x.item_at, $2,
              x.story_key, x.battle_id, x.told_value, x.digest, x.skipped,
              x.skip_reason
         from unnest($3::text[], $4::int[], $5::text[], $6::text[],
                     $7::timestamptz[], $8::text[], $9::text[], $10::text[],
                     $11::text[], $12::boolean[], $13::text[])
           as x(item_id, revision, kind, player_tag, item_at, story_key,
                battle_id, told_value, digest, skipped, skip_reason)
       on conflict (clan_tag, item_id) do update
          set revision = greatest(clan_activity_discord_told.revision,
                                  excluded.revision),
              item_at = coalesce(excluded.item_at,
                                 clan_activity_discord_told.item_at),
              told_at = excluded.told_at,
              story_key = coalesce(excluded.story_key,
                                   clan_activity_discord_told.story_key),
              battle_id = coalesce(excluded.battle_id,
                                   clan_activity_discord_told.battle_id),
              told_value = coalesce(excluded.told_value,
                                    clan_activity_discord_told.told_value),
              digest = coalesce(excluded.digest,
                                clan_activity_discord_told.digest),
              skipped = clan_activity_discord_told.skipped or excluded.skipped,
              skip_reason = coalesce(
                excluded.skip_reason,
                case when clan_activity_discord_told.skipped
                     then clan_activity_discord_told.skip_reason end)`,
      [
        clanTag,
        new Date(now),
        toldNow.map((t) => t.item_id),
        toldNow.map((t) => t.revision),
        toldNow.map((t) => t.kind),
        toldNow.map((t) => t.player_tag),
        toldNow.map((t) => t.item_at),
        toldNow.map((t) => t.story_key),
        toldNow.map((t) => t.battle_id),
        toldNow.map((t) => t.told_value),
        toldNow.map((t) => t.digest),
        toldNow.map((t) => t.skipped),
        toldNow.map((t) => t.skip_reason),
      ],
    );
  await db.query(
    `delete from clan_activity_discord_told
      where clan_tag = $1 and told_at < $2`,
    [clanTag, new Date(now - TOLD_KEEP_DAYS * DAY_MS)],
  );
  await advance(db, clanTag, toMs);
  if (narrowed)
    await outbox(
      "timeline-sync",
      { v: 1, clan_tag: clanTag },
      { id: `${clanWakeId(clanTag)}.${now}.more` },
    );
  // A held story is told by a later run: the hold queue brings this
  // clan back in five minutes (one wake a minute, at most).
  if (held)
    await outbox(
      "timeline-hold",
      { v: 1, clan_tag: clanTag },
      { id: `${clanWakeId(clanTag)}.${Math.floor(now / 60_000)}`, once: true },
    );
  return {
    posted: content.length,
    skips: skips.length,
    held,
    rewritten: content.filter((c) => c.rewritten).length,
    merged: toldBy.size,
    model_skips: edited.skips.length,
    refused: edited.refused,
    rewrite_code: rewriteCode,
    rounds: r?.rounds ?? 0,
    lookups: r?.lookups ?? 0,
    narrowed,
  };
}

const newestAt = (items, of) => {
  const ms = items.map(of).filter(Number.isFinite);
  return ms.length ? new Date(Math.max(...ms)) : null;
};

/**
 * A run's posts and skips in the quality ledger (0222): each post as
 * handed to the relay (which answers it in a receipt), each skip with
 * its reason. Written beside the run, never in its way.
 */
async function recordQuality(
  db,
  clanTag,
  { row, now, run, content, skips, told, skippedItems, retold },
) {
  const base = {
    feature: "clan_activity",
    clan_tag: clanTag,
    destination: row.channel_id,
    webhook_fp: row.webhook_fp,
    handed_at: new Date(now),
    run_id: run,
  };
  const facts = (items) => ({
    items: items.map((it) => ({ id: it.id, kind: it.kind })),
    event_at: newestAt(items, (it) => Date.parse(it.at)),
    observed_at: newestAt(items, observedMs),
  });
  const rows = [
    ...content.map((c) => ({
      ...base,
      ...facts(told.get(c.key) ?? []),
      post_id: c.ledger_id,
      post_key: c.key,
      revision: c.revision,
      action: retold.has(c.key) ? "edit" : "post",
      mode: c.rewritten ? "model" : "code",
      content: c.content,
    })),
    ...skips.map((k) => ({
      ...base,
      ...facts(skippedItems.get(k.key) ?? []),
      post_id: k.ledger_id,
      post_key: k.key,
      revision: 0,
      action: "skip",
      mode: k.rewritten ? "model" : "code",
      content: k.excerpt ?? null,
      skip_reason: k.reason,
    })),
  ];
  await aside(db, "clan_activity", () => recordPosts(db, rows));
}

/**
 * A run whose connection changed while the model was answering (turned
 * off, replaced, or moved on by another run): nothing is posted, but
 * the run is recorded, its answer checked as it would have been, with
 * outcome "changed".
 */
async function recordChangedRun(
  db,
  clanTag,
  { captureRun = null, now = Date.now() },
  { request, stories = [] },
  r,
) {
  if (!request || !r?.run) return;
  const edited = r.ok
    ? editorAnswer(
        r.answer,
        stories,
        [request.context, ...(r.read ?? [])].join("\n"),
      )
    : { posts: [], skips: [], rejected: [] };
  await recordEditorRun(db, clanTag, {
    captureRun,
    now,
    r,
    request,
    stories,
    edited,
    content: [],
    skips: [],
    merged: 0,
    outcome: "changed",
  });
}

/**
 * A run of the clan's model in the quality ledger: its numbers and
 * refusals as a row, its raw inputs and answers in the archive bucket
 * (best effort; the row says where).
 */
async function recordEditorRun(
  db,
  clanTag,
  {
    captureRun,
    now,
    r,
    request,
    stories,
    edited,
    content,
    skips,
    merged,
    outcome,
  },
) {
  const trail = r.trail ?? [];
  const costs = trail.map((t) => t.cost).filter(Boolean);
  const model = trail.findLast((t) => t.model)?.model ?? null;
  const handed = new Set(stories.map((s) => s.key));
  const fallbacks = content.filter(
    (c) => !c.rewritten && handed.has(c.key),
  ).length;
  let rawKey = runRawKey(r.run, now);
  if (captureRun)
    try {
      await captureRun(rawKey, {
        v: 1,
        run_id: r.run,
        clan_tag: clanTag,
        at: new Date(now).toISOString(),
        model,
        outcome,
        context: request.context,
        stories,
        rounds: trail,
        messages: r.messages ?? request.messages,
        answer: r.answer ?? null,
        checked: {
          posts: edited.posts,
          skips: edited.skips,
          rejected: edited.rejected ?? [],
        },
        sent: content,
        skipped: skips,
      });
    } catch {
      console.error("clan_activity_capture_failed", clanTag);
      rawKey = null;
    }
  else rawKey = null;
  await aside(db, "clan_activity_run", () =>
    recordRun(db, {
      run_id: r.run,
      clan_tag: clanTag,
      at: new Date(now),
      model,
      outcome,
      rounds: r.rounds ?? 0,
      lookups: r.lookups ?? 0,
      stories: stories.length,
      posts: content.filter((c) => c.rewritten).length,
      merged,
      model_skips: edited.skips.length,
      fallbacks,
      refusals: edited.rejected ?? [],
      cost_usd: costs.length
        ? Math.round(costs.reduce((n, c) => n + (c.usd ?? 0), 0) * 1e4) / 1e4
        : null,
      cost_estimated: costs.some((c) => c.estimated),
      raw_key: rawKey,
    }),
  );
}

/**
 * The clan's last few stories as its model would edit them now, for a
 * leader to preview the editor in a voice (2026-10-11): the newest
 * `PREVIEW_MAX` stories the channel tells, from the last week, each with
 * Elixir's own words, the editor's packets (`stories`, for
 * `editorAnswer`) and the one request that edits them, with no lookups.
 * Nothing is posted or recorded here; the leader's use of the model is
 * recorded by the model service. `{ empty: true }` when there is nothing
 * to preview.
 */
export async function clanEditorPreview(
  db,
  clanTag,
  {
    policyFor,
    pitchFor = null,
    voiceFor = null,
    voice = undefined,
    now = Date.now(),
  },
) {
  const {
    rows: [row],
  } = await db.query(ROW_SQL, [clanTag]);
  if (!row) return { empty: true, reason: "not_connected" };
  const { categories, kinds, policy } = await postingKinds(
    db,
    clanTag,
    row,
    policyFor,
  );
  if (!kinds.length) return { empty: true, reason: "nothing_on" };
  const { timeline } = await buildTimeline(
    db,
    [{ kind: "clan", tag: clanTag, scope: "comprehensive" }],
    {
      fromMs: now - HISTORY_MS,
      toMs: now,
      clanMember: true,
      filter: (it) =>
        isPublishable(it) &&
        !learnedLate(it) &&
        it.kind !== DEPARTURE_CLASSIFIED &&
        activityShareable(it, categories),
    },
  );
  const { stories } = buildStories([...timeline].sort(byTime));
  const chosen = stories.slice(-PREVIEW_MAX);
  if (!chosen.length) return { empty: true, reason: "nothing_recent" };
  const posts = chosen.map((s) => ({
    key: s.key,
    revision: Math.max(...s.items.map(postRevision)),
    story: s,
  }));
  const tags = [
    ...new Set(chosen.flatMap((s) => s.items.map(memberTag)).filter(Boolean)),
  ];
  // Told what a real post is told.
  const story = await clanStoryFacts(db, clanTag, {
    playerTags: tags,
    nowMs: now,
    moments: categories.milestones === true && {
      max: REWRITE_MOMENTS_MAX,
      members: REWRITE_MOMENT_MEMBERS,
      except: posts.flatMap((p) => [
        p.key,
        ...p.story.items.map((it) => it.id),
      ]),
    },
  });
  const context = await storyContext(db, clanTag, chosen, { nowMs: now });
  for (const p of posts)
    p.render = renderStory(p.story, {
      ...(context.get(p.key) ?? {}),
      members: story.members,
      nowMs: now,
    });
  // The clan's saved voice, or one a leader is trying.
  const built = await editorPackets(db, clanTag, row, posts, {
    policy,
    pitchFor,
    voiceFor,
    voice,
    now,
    story,
  });
  return {
    empty: false,
    posts: posts.map((p) => ({
      key: p.key,
      kind: p.story.items[0].kind,
      at: p.story.items[0].at,
      elixir: p.render,
    })),
    stories: built.stories,
    request: editorPreviewRequest({
      context: built.context,
      stories: built.stories,
    }),
  };
}
