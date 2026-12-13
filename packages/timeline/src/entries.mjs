/**
 * The timeline and its entries — synthesized at read time.
 *
 * Two layers (review 2026-09-13, Parts II–IV, ratified by Jamie):
 *
 *   - THE TIMELINE is the stream of things that happened, in order, each
 *     with an instant and a subject: the per-subject ledger (player_event,
 *     clan_event, account_event) plus a few items derived here that have a
 *     moment but no observer (a battle session, a quiet rung crossed, a
 *     return after silence).
 *   - THE ENTRIES are the summary of the unread span, one per subject: a
 *     sentence a person can read, always-present sections, named notables.
 *
 * Built from the record and the ledger when asked, per reader, so nothing
 * is fanned out, folded or pruned. The four tests every field passes: not
 * computable by the reader; assumes nothing about the reader's purpose;
 * synthesis over ticks; named. No field is an instruction, and none says
 * what time it is.
 *
 * Window semantics (§13.2): the window is what the record LEARNED between
 * `from` and `to`, keyed on commit time (`battle.created_at`) or the
 * ledger's `window_end` (basis observed), or what happened in it (basis
 * occurred). Every battle is told at its played time however late the
 * record learned it (Jamie, 2026-11-23); a late capture (learned a day or
 * more after play) is counted in late_captures, never judged a return
 * from, and a sitting of nothing else is never sent as news
 * (learnedLate). State facts are a diff of the latest snapshot at each
 * end.
 */

import {
  highlightItems,
  finishedStory,
  accountItems,
  peopleItems,
  collapseRepeats,
} from "./people.mjs";
import {
  LIFECYCLE_RECEIPT,
  storyId,
  iso,
  TIMELINE_CAP,
  timed,
  told,
  observedOf,
  inWindow,
  memberMomentOrder,
  MEMBER_MOMENTS_CAP,
} from "./identity.mjs";
import { mergeStories, finishItem, sortAt } from "./presentation.mjs";
import { prefetchPlayers } from "./player-reads.mjs";
import { buildClanEntry } from "./clan.mjs";
import { buildPlayerEntry } from "./player.mjs";
import { PLAYER_MOMENT_KINDS } from "./sources.mjs";
import { readFactItems, factItems } from "./facts.mjs";
import { SUPERSET } from "./story-format.mjs";
export {
  learnedLate,
  sessionSpark,
  sessionDeck,
  storedItem,
  restoredItem,
} from "./story-format.mjs";
export { SESSION_GAP_MS } from "@elixir-mcp/record/sessions";
export { ITEM_KINDS, storyId } from "./identity.mjs";
export {
  scoresOf,
  highlightVersus,
  readTimelineEvidence,
} from "./evidence.mjs";
export { subjectsFor, followedAccountIds } from "./subjects.mjs";
export { cleanEventName, warDeckTallyOpen } from "./sessions.mjs";
export { prefetchStatements } from "./player-reads.mjs";
export { buildPlayerEntry } from "./player.mjs";
export {
  clanLearnedQuery,
  clanMemberBattlesQuery,
  clanMostQuery,
  buildClanEntry,
} from "./clan.mjs";
export { peopleItems, playerHighlights } from "./people.mjs";
export { classifiedExitLinks, windowFacts, factItems } from "./facts.mjs";
export {
  shownAt,
  mergeStories,
  itemVisibility,
  isPublishable,
  localOf,
} from "./presentation.mjs";
export { NEWS_SOURCES, timelineNews } from "./news.mjs";

/**
 * The highlights a window of the subjects' timeline holds, finished as
 * buildTimeline finishes them (observed basis), for Home's and the
 * bell's reads (home-feed.mjs liveOver, bellOver): the read serves these
 * live in place of any it was handed, so a highlight posted, edited or
 * removed shows at once.
 */
export async function windowHighlights(
  db,
  subjects,
  { accountId, fromMs, toMs, timezone = "UTC" },
) {
  const items = await highlightItems(db, subjects, {
    accountId,
    fromMs,
    toMs,
  });
  return items.map((it) => finishedStory(it, fromMs, "observed", timezone));
}

/**
 * The attested facts a window of the subjects' timeline holds for this
 * reader, finished as buildTimeline finishes them (observed basis, the
 * same fact twice served once), for Home's and the bell's reads: who may
 * see a clan or leaders' fact is decided when it is read (factItems), so
 * the read serves these live in place of the stored ones, and a reader
 * who left a clan or lost a role stops seeing them at once (Codex on
 * #818).
 */
/** Human Timeline overlay. Stored stories, anonymous links and external feeds keep
 * game words. Only a current verified clan seat can fetch these paragraphs. */
export async function clanStoriesFor(
  db,
  items,
  subjects,
  { accountId, fromMs, toMs, timezone = "UTC", basis = "observed" },
) {
  const clans = subjects.filter((s) => s.kind === "clan").map((s) => s.tag);
  items = items.filter((it) => !it[LIFECYCLE_RECEIPT]);
  if (!accountId || !clans.length) return items;
  const { rows } = await db.query(
    `select l.occasion_id,l.clan_tag,l.player_tag,l.player_name,l.kind,l.paragraphs,l.observed_at,l.reported_at,
    l.published_at,l.event_id,l.classification,c.name as clan_name,f.fact_id,f.attester_tag,attester.name as reporter_name,
     exists(select 1 from claim p join account_block b on
        ((b.account_id=$2 and b.blocked_account_id=p.account_id) or (b.blocked_account_id=$2 and b.account_id=p.account_id))
        where p.player_tag=l.player_tag and p.status='verified') as blocked
    from clan_lifecycle l join clan c using(clan_tag)
    left join attested_fact f on f.source='clan.poapkings.com' and f.source_ref='action:'||l.action_id and f.clan_tag=l.clan_tag
    left join player attester on attester.player_tag=f.attester_tag
    where l.clan_tag=any($1::text[]) and l.published_at is not null and
      (l.published_at between $3 and $4 or l.observed_at between $3 and $4 or l.reported_at between $3 and $4 or f.recorded_at between $3 and $4)
      and exists(select 1 from claim seat join clan_membership cm on cm.player_tag=seat.player_tag and cm.left_observed_at is null
        where seat.account_id=$2 and seat.status='verified' and (seat.is_primary or seat.relationship in ('primary','alt')) and cm.clan_tag=l.clan_tag)`,
    [clans, accountId, new Date(fromMs + 1), new Date(toMs)],
  );
  if (!rows.length) return items;
  const byId = new Map(mergeStories(items).map((it) => [it.id, it]));
  for (const row of rows) {
    if (row.fact_id) byId.delete(storyId("attested_fact", String(row.fact_id)));
    if (row.blocked) continue;
    const id = storyId("clan_event", `lifecycle:${row.occasion_id}`);
    const clan_story = {
      clan_tag: row.clan_tag,
      lines: row.paragraphs,
      reported_only: !row.event_id,
      restricted:
        !row.event_id ||
        row.kind === "demotion" ||
        row.classification === "kick" ||
        row.classification === "leave",
      ...(row.reported_at
        ? {
            reported_at: iso(row.reported_at),
            reported_by: row.reporter_name ?? row.attester_tag ?? null,
          }
        : {}),
    };
    const base = byId.get(id);
    if (base) {
      byId.set(id, { ...base, clan_story });
      continue;
    }
    const at = iso(row.observed_at ?? row.reported_at);
    if (Date.parse(at) <= fromMs || Date.parse(at) > toMs) continue;
    const kind =
      row.kind === "welcome"
        ? "member_joined"
        : row.kind === "departure"
          ? "member_left"
          : "member_role_changed";
    const promotion = row.kind === "promotion";
    const item = {
      id,
      revision: 1,
      at,
      observed_at: at,
      kind,
      section: "roster",
      subject_tag: row.clan_tag,
      subject_name: row.clan_name,
      subjects: [
        { kind: "clan", tag: row.clan_tag, name: row.clan_name },
        { kind: "player", tag: row.player_tag, name: row.player_name },
      ],
      facts: {
        player_tag: row.player_tag,
        name: row.player_name,
        ...(kind === "member_role_changed"
          ? {
              role_before: promotion ? "member" : "elder",
              role_after: promotion ? "elder" : "member",
              direction: promotion ? "promoted" : "demoted",
            }
          : {}),
      },
      clan_story,
    };
    finishItem(item, { fromMs, basis, timezone });
    byId.set(id, item);
  }
  return [...byId.values()];
}

/**
 * The timeline and its entries for a list of subjects over one window.
 * Player subjects with nothing to say are listed under `quiet` rather than
 * given an entry (§13.4); clan subjects always get one, because a clan's
 * silence is itself the clan's activity. Items are newest first, and
 * the cap keeps the newest.
 */
/** The timeline's cap. The timeline is a stream of what is new, read
 *  newest first by everyone (Jamie, 2026-09-23; contract 7.0.0), so a
 *  window past the cap keeps its newest items and the rest are counted,
 *  not paged: a reader catching up lands on the present. `items` is
 *  newest first. */
export function capTimeline(items, cap = TIMELINE_CAP) {
  return {
    kept: items.slice(0, cap),
    cut: items.slice(cap),
  };
}

export async function buildTimeline(
  db,
  subjects,
  {
    fromMs,
    toMs,
    timezone = "UTC",
    accountId = null,
    pageGameReader = null,
    perf = null,
    filter = null,
    memberTag = null,
    // A person reading with a session or their own consent, not a key
    // (factItems: leaders-only facts). False unless the caller says so.
    interactive = false,
    // No account: the clan's own channel, reading its clan's facts as a
    // member does (factItems).
    clanMember = false,
    // What the window selects by (ledgerWindowSql): what the record
    // learned in it, or what happened in it.
    basis = "observed",
    // Each player entry also carries battles.mode_records. Off for every
    // door: elixir_timeline's entries do not have it.
    modeRecords = false,
    clanStories = false,
    // Players whose highlights the read also serves, with no entry of
    // their own: Clan's Feed passes its current members (slice 8, #766),
    // whose highlights a clan subject alone does not carry.
    highlightTags = [],
    // The account's own administration (claims, recording started or
    // stopped, sign-ins, answers to feedback): served unless the caller
    // says not. Home's feed and the RSS feed leave it out at the read;
    // the bell tells it (2026-11-12). Every other door keeps it.
    accountLines = true,
    // People items (peopleItems): whose account-level activity to serve,
    // `{ accounts, players }`: account ids, and whether the followed
    // players' verifications come too. Null: none (MCP and the feeds that
    // leave Elixir never serve them).
    people = null,
    // Off only for the test that holds a batched read to the per-player
    // one.
    batchPlayers = true,
    // Late captures counted (a clan entry's, with its battles learned
    // after the window, and a player entry's battles.late_captures): off
    // only when the caller serves no entry, only items. A late capture (a
    // battle learned a day or more after it was played) is told at its
    // played time like any other on every read (2026-11-23); a return is
    // never judged from one (timelyOf), and a sitting of nothing else is
    // never sent as news (learnedLate).
    lateCounts = true,
    // Items kept after the filter. TIMELINE_CAP is sized to MCP's result
    // cap; the digest, which keeps no response under it and picks its own
    // few per person, reads further (DIGEST_TIMELINE_CAP), so a busy
    // week's sittings never push a highlight out of the mail.
    cap = TIMELINE_CAP,
    // Followed players' stories from their stored rows (stage 4 of the
    // stored Timeline, 2026-11-25): `{ read, now }`, where `read` is
    // story-store.mjs readPlayersStories (passed in, so this module does
    // not import the store that imports it). A player whose rows are
    // proven current is not built; the rest are, as today. For items-only
    // callers (Home's week): `entries` and `quiet` leave the stored
    // players out. Null: every player is built.
    storedPlayers = null,
    // Followed clans' stories from their stored rows (stage 6 of the
    // stored Timeline, 2026-11-27): `{ read, now }`, where `read` is
    // story-store.mjs readClansStories. A clan whose rows are proven
    // current has its window cut from them for its subject's scope
    // (clanWindowItems) and gets no entry; the rest are built, as today.
    // Never with `memberTag` (a member's own clan view is always built).
    // For items-only callers that pass `lateCounts: false`, as the clan's
    // write does (Home's week). Null: every clan is built.
    storedClans = null,
    // A clan's stored telling (buildClanEntry's `stored`): the store's
    // own clan build (story-store.mjs) and nothing else.
    clanStored = false,
  },
) {
  const entries = [];
  const quiet = [];
  const items = [];
  let more = 0;
  // Every item a cap left out, so the caller can say where a reader must
  // continue from (Gym #120) and count only what its filters would show.
  const dropped = [];
  const playerTags = [
    ...new Set(subjects.filter((s) => s.kind !== "clan").map((s) => s.tag)),
  ];
  const clanTags = [
    ...new Set(subjects.filter((s) => s.kind === "clan").map((s) => s.tag)),
  ];
  const fromStore = storedPlayers
    ? await storedSubjectStories(
        db,
        playerTags,
        storedPlayers,
        { fromMs, toMs, basis },
        {
          // Entry items are public; people items and attested facts are
          // read live by buildTimeline (peopleItems, factItems), never
          // from a row.
          visibilities: ["public"],
          omitSections: ["people", "attested"],
        },
      )
    : null;
  // A member's own clan view never reads clan rows: every clan is built.
  const fromClanStore = !storedClans
    ? null
    : memberTag === null
      ? await storedSubjectStories(db, clanTags, storedClans, {
          fromMs,
          toMs,
          basis,
        })
      : {
          items: new Map(),
          counts: {
            stored: 0,
            computed: clanTags.length ? { member: clanTags.length } : {},
            ms: 0,
          },
        };
  const builtTags = fromStore
    ? playerTags.filter((t) => !fromStore.items.has(t))
    : playerTags;
  // Two players or more read their battles, profiles and names in one
  // batch (G1, 2026-11-12); one player reads alone, as it always did.
  const batch =
    batchPlayers && builtTags.length > 1
      ? await timed(perf, "players.batch", () =>
          prefetchPlayers(db, builtTags, { fromMs, toMs, basis }),
        )
      : null;
  for (const s of subjects) {
    const stored = s.kind !== "clan" ? fromStore?.items.get(s.tag) : null;
    if (stored) {
      // Where buildPlayerEntry puts the reader's nickname: on every item.
      items.push(
        ...saidStories(stored).map((it) =>
          s.nickname ? { ...it, nickname: s.nickname } : { ...it },
        ),
      );
      continue;
    }
    if (s.kind === "clan") {
      const rows = fromClanStore?.items.get(s.tag);
      if (rows) {
        // The window cut for this reader's scope, at the clan's place in
        // the loop, as a build's items would come; no entry.
        const cut = clanWindowItems(rows, {
          fromMs,
          toMs,
          basis,
          scope: s.scope,
        });
        items.push(...cut.items);
        more += cut.more;
        dropped.push(...cut.dropped);
        continue;
      }
      const built = await buildClanEntry(db, {
        tag: s.tag,
        scope: s.scope,
        fromMs,
        toMs,
        timezone,
        perf,
        memberTag,
        basis,
        lateCounts,
        stored: clanStored,
      });
      entries.push(built.entry);
      items.push(...built.items);
      more += built.more;
      dropped.push(...(built.dropped ?? []));
      continue;
    }
    const built = await buildPlayerEntry(db, {
      tag: s.tag,
      relationship: s.relationship ?? null,
      nickname: s.nickname ?? null,
      fromMs,
      toMs,
      timezone,
      perf,
      basis,
      modeRecords,
      prefetched: batch?.get(s.tag) ?? null,
      lateCounts,
    });
    const e = built.entry;
    // A moment item is something said, whatever the entry counts: a
    // player whose window held only a season's finish, a maxed card or a
    // deck switch was listed quiet and their item dropped (found 13.8.0).
    // A promotion or a war week alone is something said too (13.10.0).
    // The one item an entry builds while saying nothing is a quiet
    // crossing; saidStories says the same of a player's stored rows.
    const said =
      built.items.some(
        (it) =>
          PLAYER_MOMENT_KINDS.includes(it.kind) ||
          it.kind === "member_role_changed" ||
          it.kind === "war_week_played" ||
          it.kind === "week_form",
      ) ||
      built.items.some(
        (it) =>
          it.evidence?.kind === "crossing" &&
          it.evidence.status === "proved" &&
          it.evidence.attachment_revision > 1,
      ) ||
      e.battles.played > 0 ||
      e.notables.length > 0 ||
      e.clan.changes.length > 0 ||
      e.collection.unlocked.items.length > 0 ||
      e.collection.forms_unlocked.items.length > 0;
    if (said) {
      entries.push(e);
      items.push(...built.items);
    } else
      quiet.push({
        tag: e.subject_tag,
        name: e.name,
        nickname: e.nickname,
        relationship: e.relationship,
        days_quiet: e.presence.days_quiet,
        days_since_poll: e.presence.days_since_poll,
      });
  }
  if (accountLines)
    items.push(...(await accountItems(db, accountId, fromMs, toMs)));
  if (people)
    items.push(
      ...(await peopleItems(db, {
        accounts: people.accounts ?? [],
        playerTags: people.players ? playerTags : [],
        fromMs,
        toMs,
      })),
    );
  items.push(
    ...(await highlightItems(db, subjects, {
      accountId,
      fromMs,
      toMs,
      basis,
      alsoTags: highlightTags,
    })),
  );
  if (pageGameReader) {
    items.push(
      ...(await readFactItems(db, subjects, {
        fromMs,
        toMs,
        basis,
        inClan: [],
        leads: [],
        playerTags: subjects
          .filter((s) => s.kind === "player")
          .map((s) => s.tag),
        dropReader: pageGameReader,
        onlyDrop: true,
      })),
    );
  }
  items.push(
    ...(await factItems(db, subjects, {
      accountId,
      fromMs,
      toMs,
      interactive,
      clanMember,
      basis,
    })),
  );
  const finished = await finishTimeline(db, tellItems(items), {
    subjects,
    accountId,
    clanStories,
    filter,
    fromMs,
    toMs,
    timezone,
    basis,
    cap,
    more,
    dropped,
    entries,
    quiet,
  });
  if (fromStore) {
    finished.stored_players = fromStore.counts;
    // Players served as written (asWritten), whose write the caller
    // wakes. Never logged.
    if (fromStore.behind.length) finished.stored_behind = fromStore.behind;
  }
  if (fromClanStore) {
    finished.stored_clans = fromClanStore.counts;
    if (fromClanStore.behind?.length)
      finished.stored_clans_behind = fromClanStore.behind;
  }
  return finished;
}

/** Where a stored read's own time and statements end (stage 4). */
const STORED_READ_STATEMENT_MS = 500;

/**
 * The stored rows of `tags` for one window, through `read`
 * (readPlayersStories, or readClansStories for clans) under a statement
 * budget, with `extra` options for the read. Answers
 * `{ items: Map(tag -> items), behind, counts }`, the
 * counts `{ stored, computed: { <reason>: n }, ms }` and, when the read
 * failed, `error` (its class, never its message). A failed read serves
 * nothing: every subject is built, under reason `error`.
 */
async function storedSubjectStories(
  db,
  tags,
  {
    read,
    now = Date.now(),
    statementMs = STORED_READ_STATEMENT_MS,
    // A reader's own probe budget, and the refusals it serves as written
    // (readPlayersStories' asWritten).
    probesMs = undefined,
    asWritten = undefined,
  },
  { fromMs, toMs, basis },
  extra = {},
) {
  const started = Date.now();
  const out = {
    items: new Map(),
    // Tags served as written (`asWritten`), whose write the caller wakes.
    behind: [],
    counts: { stored: 0, computed: {}, ms: 0 },
  };
  const computed = (reason) => {
    out.counts.computed[reason] = (out.counts.computed[reason] ?? 0) + 1;
  };
  if (!tags.length) return out;
  try {
    const answers = await read(db, tags, {
      fromMs,
      toMs,
      basis,
      ...extra,
      ...(probesMs === undefined ? {} : { probesMs }),
      ...(asWritten === undefined ? {} : { asWritten }),
      now,
      statementMs,
    });
    for (const tag of tags) {
      const a = answers.get(tag);
      if (a?.ok) {
        out.items.set(tag, a.items);
        out.counts.stored += 1;
        if (a.behind) {
          out.behind.push(tag);
          const w = (out.counts.as_written ??= {});
          w[a.behind] = (w[a.behind] ?? 0) + 1;
        }
      } else computed(a?.reason ?? "missing");
    }
  } catch (err) {
    out.items.clear();
    out.behind = [];
    out.counts = { stored: 0, computed: { error: tags.length }, ms: 0 };
    out.counts.error = err?.code ?? err?.name ?? "error";
  }
  out.counts.ms = Date.now() - started;
  return out;
}

/** Built items as stories: in the order they happened, each saying when
 *  the record observed it, repeats collapsed, told (their ids), and a
 *  crossing's late proof folded into its original observation. */
function tellItems(built) {
  let items = [...built];
  items.sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
  // The same moment written twice (feedback #48, still in the 09-14
  // ledger rows, Gym #121): identical subject, kind and facts is one
  // moment, kept at its first instant. Nothing is deleted; the read
  // serves it once.
  // Every item says when the record observed it; an item that is not a
  // polled moment (a battle session, a join) was observed at its instant.
  for (const it of items) it.observed_at ??= it.at;
  items = collapseRepeats(items);
  // The story fields, after the dedupe (#111), first on each item.
  items = items.map(told);
  // A late proof and its original observation are one moment. Keep the
  // latest evidence under the original id, including legacy duplicate rows.
  const origins = new Map();
  return items.filter((it) => {
    if (!it.evidence || it.evidence.kind !== "crossing") return true;
    const key = `${it.subject_tag}|${it.id}`;
    const kept = origins.get(key);
    if (!kept) {
      origins.set(key, it);
      return true;
    }
    if (
      it.evidence.observed_at > kept.evidence.observed_at ||
      (it.evidence.status === "proved" && kept.evidence.status !== "proved")
    )
      Object.assign(kept, it);
    return false;
  });
}

/** A told timeline as a door serves it: the caller's filter, one item
 *  per story, newest first by sort_at, the cap cut in the order the basis
 *  selects by, and each kept item finished for the reader. buildTimeline
 *  and a read of stored stories (storedTimeline) end here alike. */
async function finishTimeline(
  db,
  input,
  {
    subjects,
    accountId = null,
    clanStories = false,
    filter = null,
    fromMs,
    toMs,
    timezone,
    basis,
    cap,
    more = 0,
    dropped = [],
    entries = [],
    quiet = [],
  },
) {
  let items = input;
  // The caller's filter (kinds, sections, a member) applies BEFORE the
  // cap (Gym #244: the cap counted items the filter then removed, so a
  // filtered reader got 18 of 50 items and a busy-window note).
  if (clanStories && accountId)
    items = await clanStoriesFor(db, items, subjects, {
      accountId,
      fromMs,
      toMs,
      timezone,
      basis,
    });
  if (filter) items = items.filter(filter);
  // One item per story (#374): a member followed as a player and seen on
  // their clan's timeline was two items under one id.
  items = mergeStories(items);
  for (const it of items) it.sort_at = sortAt(it);
  // Served newest first by when the story last moved (sort_at). Stories
  // that moved at one instant go by when each happened, then by id: a
  // total order, so a read of stored rows (storedTimeline), which carry
  // no build order, serves what a build serves.
  const sortMs = (it) => Date.parse(it.sort_at ?? it.at);
  items.sort(
    (a, b) =>
      sortMs(b) - sortMs(a) ||
      (a.at ?? "").localeCompare(b.at ?? "") ||
      String(a.id).localeCompare(String(b.id)),
  );
  // The cap cuts in the order the window SELECTS by (Gym #317): cut by
  // `at`, an item learned 17 h late was the oldest left out, its
  // observed_at became the boundary, and a continuation to that instant
  // held the same item and served nothing, forever. An occurred read
  // selects by sort_at, so it cuts by it. Display order stays sort_at.
  const pageMs = basis === "occurred" ? sortMs : observedOf;
  const { kept, cut } = capTimeline(
    [...items].sort((a, b) => pageMs(b) - pageMs(a)),
    cap,
  );
  const keptSet = new Set(kept);
  dropped.push(...cut);
  items = items.filter((it) => keptSet.has(it));
  for (const it of items) finishItem(it, { fromMs, basis, timezone });
  return {
    window: { from: iso(fromMs), to: iso(toMs) },
    timeline: items,
    timeline_more: more + cut.length,
    timeline_dropped: dropped.map((it) => {
      const t = it.id === undefined ? told(it) : it;
      t.sort_at ??= sortAt(t);
      return t;
    }),
    entries,
    quiet,
  };
}

/**
 * One player's stored stories as a build of the same window tells them.
 * buildTimeline lists a player quiet, and drops what their entry built,
 * when the entry says nothing in the window (its `said`). The one item an
 * entry builds while saying nothing is a quiet crossing, so a crossing is
 * told only beside another story of the entry's. The store's 35-day build
 * holds battles a week's read does not, so a row can hold a crossing a
 * week's build would drop: this drops it. An attested fact is not the
 * entry's (factItems). Takes items or rows: it reads `kind` and `section`.
 */
export function saidStories(stories) {
  const said = stories.some(
    (s) => s.kind !== "quiet_crossed" && s.section !== "attested",
  );
  return said ? stories : stories.filter((s) => s.kind !== "quiet_crossed");
}

/**
 * One player's timeline from their stored stories (stage 3 of the stored
 * Timeline, 2026-11-24): what buildTimeline answers for that one player
 * subject, from `stored` (story-store.mjs readSubjectStories' items, as
 * the builder finished them) in place of a build. What the store never
 * holds is read live, as the builder reads it: with `people.players`, the
 * player's verification (peopleItems: an account's claim, which can be
 * removed at any time); with `pageGameReader`, the player's completed
 * Drop games that reader may see. A crossing the window's build would
 * not tell is dropped (saidStories). Then the builder's own tail
 * (finishTimeline): the caller's filter, sort_at, newest first in its one
 * total order, the cap and the reader's zone. `entries` and `quiet` are
 * empty: the store keeps items only. A battle_highlight is never stored
 * and never added, so `timeline_more` here does not count highlights past
 * the cap (the player page drops them anyway).
 */
export async function storedTimeline(
  db,
  tag,
  stored,
  {
    fromMs,
    toMs,
    timezone = "UTC",
    basis = "occurred",
    people = null,
    pageGameReader = null,
    filter = null,
    cap = TIMELINE_CAP,
  },
) {
  const subjects = [
    { kind: "player", tag, relationship: null, nickname: null },
  ];
  const live = [];
  if (people?.players)
    live.push(
      ...(await peopleItems(db, {
        accounts: [],
        playerTags: [tag],
        fromMs,
        toMs,
      })),
    );
  if (pageGameReader)
    live.push(
      ...(await readFactItems(db, subjects, {
        fromMs,
        toMs,
        basis,
        inClan: [],
        leads: [],
        playerTags: [tag],
        dropReader: pageGameReader,
        onlyDrop: true,
      })),
    );
  return finishTimeline(db, [...saidStories(stored), ...tellItems(live)], {
    subjects,
    filter,
    fromMs,
    toMs,
    timezone,
    basis,
    cap,
  });
}
const unsuperset = ({ [SUPERSET]: _s, ...it }) => it;
/** Kinds an activity-scope clan never tells: buildClanEntry reads
 *  presence for comprehensive clans only. */
const PRESENCE_KINDS = new Set(["quiet_crossed", "returned"]);

/**
 * A clan's stored standout as a window's build tells it (stage 5 of the
 * stored Timeline, 2026-11-26), or null when the window learned none of
 * its crossings. A build keeps a standout when a rung was crossed by a
 * battle the window selects: played in it (occurred) or learned in it
 * (observed). Its `at` is the first such crossing's battle, its
 * `observed_at` the latest of their learned instants, and `facts.newly`
 * their labels; everything else is the sitting's and the same in any
 * window. The stored item keeps every crossing (SUPERSET) for this.
 */
export function standoutInWindow(item, { fromMs, toMs, basis }) {
  const newly = (item[SUPERSET]?.crossings ?? []).filter((c) =>
    basis === "occurred"
      ? inWindow(c.at, fromMs, toMs)
      : c.learned_at !== null && inWindow(c.learned_at, fromMs, toMs),
  );
  if (!newly.length) return null;
  return {
    ...item,
    at: newly[0].at,
    observed_at: iso(
      Math.max(...newly.map((c) => Date.parse(c.learned_at ?? c.at))),
    ),
    facts: { ...item.facts, newly: newly.map((c) => c.label) },
  };
}

/**
 * One window of a clan's stored items (restoredItem's, SUPERSET kept), as
 * buildClanEntry would select it for a reader of `scope`, with
 * buildTimeline's `more` and `dropped`. Pure: each kind by the instant
 * its build selects by.
 *
 *  - The ledger (roster and war): observed, its row's window_end in the
 *    window; occurred, `at` in it and window_end after `from`.
 *  - Member moments: observed, `observed_at` in the window; occurred,
 *    `at` in it and `observed_at` after `from`. Then MEMBER_MOMENTS_CAP,
 *    in the builder's order (memberMomentOrder).
 *  - Standouts: standoutInWindow.
 *  - Returns: observed, the instant the record learned the battle that
 *    ended the gap, which is the item's `observed_at`; occurred, `at`.
 *  - Quiet crossings: `at`, on either basis.
 *
 * An activity-scope reader gets no presence (quiet_crossed, returned).
 * What a window's build decides that rows cannot hold (the note lists
 * it) is left to the comparison.
 */
export function clanWindowItems(
  items,
  { fromMs, toMs, basis, scope = "comprehensive" },
) {
  const occurred = basis === "occurred";
  const kept = [];
  const moments = [];
  for (const it of items) {
    if (scope !== "comprehensive" && PRESENCE_KINDS.has(it.kind)) continue;
    const sup = it[SUPERSET];
    if (it.kind === "session_standout") {
      const told = standoutInWindow(it, { fromMs, toMs, basis });
      if (told) kept.push(unsuperset(told));
    } else if (it.kind === "returned") {
      const learned = sup?.learned_at ?? it.at;
      if (inWindow(occurred ? it.at : learned, fromMs, toMs))
        kept.push(
          unsuperset({ ...it, observed_at: occurred ? it.at : learned }),
        );
    } else if (sup?.window_end) {
      if (
        occurred
          ? inWindow(it.at, fromMs, toMs) && Date.parse(sup.window_end) > fromMs
          : inWindow(sup.window_end, fromMs, toMs)
      )
        kept.push(unsuperset(it));
    } else if (it.section === "standouts") {
      const seen = it.observed_at ?? it.at;
      if (
        occurred
          ? inWindow(it.at, fromMs, toMs) && Date.parse(seen) > fromMs
          : inWindow(seen, fromMs, toMs)
      )
        moments.push(unsuperset(it));
    } else if (inWindow(it.at, fromMs, toMs)) kept.push(unsuperset(it));
  }
  moments.sort(memberMomentOrder);
  return {
    items: [...kept, ...moments.slice(0, MEMBER_MOMENTS_CAP)],
    more: Math.max(0, moments.length - MEMBER_MOMENTS_CAP),
    dropped: moments.slice(MEMBER_MOMENTS_CAP),
  };
}

/**
 * One clan's timeline for a window from its stored items (stage 5,
 * 2026-11-26): clanWindowItems, then the builder's own tail
 * (finishTimeline). Compared with a build in shadow (story-clans.mjs);
 * no door serves it yet. Entries and quiet are empty.
 */
export async function storedClanTimeline(
  db,
  tag,
  stored,
  {
    fromMs,
    toMs,
    basis,
    scope = "comprehensive",
    timezone = "UTC",
    filter = null,
    cap = TIMELINE_CAP,
  },
) {
  const cut = clanWindowItems(stored, { fromMs, toMs, basis, scope });
  return finishTimeline(db, cut.items, {
    subjects: [{ kind: "clan", tag, scope }],
    filter,
    fromMs,
    toMs,
    timezone,
    basis,
    cap,
    more: cut.more,
    dropped: cut.dropped,
  });
}

/** Entries only: the ops preview and the console read this shape. */
export async function buildEntries(db, subjects, opts) {
  const out = await buildTimeline(db, subjects, opts);
  return { window: out.window, entries: out.entries, quiet: out.quiet };
}
