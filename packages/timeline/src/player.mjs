import {
  iso,
  firstEventIds,
  ledgerStory,
  moment,
  RETURN_AFTER_DAYS,
  leagueName,
  timed,
  capList,
  STANDOUT_CAP,
  STORY,
} from "./identity.mjs";
import {
  isMasteryBadge,
  badgeLabel,
  TWELVE_WIN_BADGES,
} from "@elixir-mcp/record/badge-names";
import {
  PLAYER_EVENT_COLUMNS,
  hydratePlayerEvents,
} from "@elixir-mcp/record/event-payloads";
import { ts, DAY_MS, QUIET_RUNGS_DAYS } from "./sources.mjs";
import {
  momentRow,
  lastBattleSql,
  WHO_SQL,
  playerBattles,
  windowSessions,
  playerLedger,
  arenaNamesFor,
  arenaIdsOf,
  clanMovesSql,
  playerPromotions,
  roleChangesSql,
  warWeeksSql,
  weekFormsSql,
  timelyOf,
  sittingOf,
} from "./player-reads.mjs";
import { daysSincePollSql } from "@elixir-mcp/record/read-facts";
import { modeGroupOf } from "@elixir-mcp/contracts";
import { nameSessions, snapshotAt, sessionFacts } from "./sessions.mjs";
import {
  crossed,
  BEST_TROPHIES_BAND,
  collectionLevelStep,
  CAREER_WINS_STEP,
} from "@elixir-mcp/record/profile-milestones";
import { formLabel, summarizePlayer } from "./summary.mjs";
import {
  sittingAnchors,
  deckOf,
  sittingStory,
  sessionEvidence,
  switchDecks,
  crossingEvidence,
} from "./evidence.mjs";
import { SPARK } from "./story-format.mjs";
import { weekFormFacts } from "@elixir-mcp/record/week-form-store";

/**
 * A player's badge moments of one day, told as one story per badge and one
 * for all their Mastery badges (the owner, 2026-11-17): a badge taken up
 * twice in a day is told once at its latest level, and a day of Mastery
 * rungs is one item ("Pip reached Mastery level 5 with 4 cards"), so one
 * busy player cannot flood a feed (one Trophy Road climb gave 74 badge
 * level-ups in a week).
 *
 * The day is the UTC day of the read that saw the level (a badge row is
 * never pinned to a battle). The story is read whole, whatever the
 * window holds of it: every told badge row of that player and day the
 * record had learned by the window's end, so two windows over one day
 * tell one story. Its id is its first row's, so a day of one badge keeps
 * the id that badge always had, and its revision is how many level-ups it
 * holds, so a story that grows is the same story at a higher revision.
 */
export const BADGE_GROUP = Symbol("badge_group");
const dayOf = (r) => iso(r.occurred_at ?? r.window_end).slice(0, 10);
const badgeGroupKey = (r) =>
  `${r.player_tag}|${dayOf(r)}|${isMasteryBadge(r.payload?.name) ? "Mastery" : r.payload?.name}`;

export async function tellBadges(db, rows, toMs) {
  const badges = rows.filter((r) => r.event_type === "badge_earned");
  if (badges.length === 0) return { rows, firstIds: new Map() };
  const days = new Map();
  for (const r of badges) days.set(`${r.player_tag}|${dayOf(r)}`, r);
  const pairs = [...days.values()];
  const { rows: raw } = await db.query(
    `select x.* from unnest($1::text[], $2::date[]) as t(p, d)
      cross join lateral (
        select ${PLAYER_EVENT_COLUMNS} from player_event e
         where e.player_tag = t.p and e.event_type = 'badge_earned'
           and e.window_end >= t.d::timestamp at time zone 'UTC'
           and e.window_end < (t.d + 1)::timestamp at time zone 'UTC'
           and coalesce(e.evidence_observed_at, e.window_end) < ${ts(toMs + 1)}
           and coalesce(e.occurred_at, e.window_end) < ${ts(toMs + 1)}
        offset 0) x
      order by x.event_id`,
    [pairs.map((r) => r.player_tag), pairs.map(dayOf)],
  );
  const whole = (await hydratePlayerEvents(db, raw)).filter(momentRow);
  const firstIds = await firstEventIds(db, "player_event", whole);
  const groups = new Map();
  for (const r of whole) {
    const key = badgeGroupKey(r);
    const g = groups.get(key) ?? new Map();
    // The same level-up written twice (a later poll re-emitting it) is
    // one: the read-time dedupe's origin.
    const origin = firstIds.get(String(r.event_id)) ?? String(r.event_id);
    if (!g.has(origin)) g.set(origin, r);
    groups.set(key, g);
  }
  const told = new Set();
  const out = [];
  for (const r of rows) {
    if (r.event_type !== "badge_earned") {
      out.push(r);
      continue;
    }
    const key = badgeGroupKey(r);
    if (told.has(key)) continue;
    told.add(key);
    const members = [...(groups.get(key)?.values() ?? [r])];
    // The story's latest row speaks for it; its member's name rides along
    // (the clan path reads it with the row).
    const latest = { ...members.at(-1), name: r.name };
    latest[BADGE_GROUP] = {
      rows: members,
      origin:
        firstIds.get(String(members[0].event_id)) ??
        String(members[0].event_id),
    };
    out.push(latest);
  }
  return { rows: out, firstIds };
}

/** How many badges a told story lists at most; `badge_count` says all. */
const BADGE_LIST_CAP = 10;

/** A told badge story's facts: its latest row's, and when it holds more
 *  than one level-up, the first level it rose from and, for more than one
 *  badge, each badge at its latest level, highest first. */
export function badgeStoryFacts(r) {
  const group = r[BADGE_GROUP];
  const facts = decorate("badge_earned", r.payload, new Map());
  if (!group || group.rows.length < 2) return facts;
  const byBadge = new Map();
  const maxLevel = new Map();
  for (const m of group.rows) {
    const cur = byBadge.get(m.payload.name);
    byBadge.set(m.payload.name, {
      badge: m.payload.name,
      badge_label: badgeLabel(m.payload.name),
      level: m.payload.level ?? null,
      prior_level: cur ? cur.prior_level : (m.payload.prior_level ?? null),
    });
    maxLevel.set(m.payload.name, m.payload.max_level ?? null);
  }
  const badges = [...byBadge.values()].sort(
    (a, b) => (b.level ?? 0) - (a.level ?? 0) || a.badge.localeCompare(b.badge),
  );
  if (badges.length === 1) {
    const [one] = badges;
    return {
      ...facts,
      ...(one.prior_level !== null ? { prior_level: one.prior_level } : {}),
    };
  }
  // The top-level badge facts are the highest badge's own, every one of
  // them: never another row's prior or max level beside its name.
  const [top] = badges;
  const rest = { ...facts };
  delete rest.level;
  delete rest.prior_level;
  delete rest.max_level;
  return {
    ...rest,
    badge: top.badge,
    badge_label: top.badge_label,
    ...(top.level !== null ? { level: top.level } : {}),
    ...(top.prior_level !== null ? { prior_level: top.prior_level } : {}),
    ...(maxLevel.get(top.badge) !== null
      ? { max_level: maxLevel.get(top.badge) }
      : {}),
    badges: badges.slice(0, BADGE_LIST_CAP),
    badge_count: badges.length,
  };
}

/** A told badge story's id: its first row's, at the revision of how many
 *  level-ups it holds. Any other row's, as ledgerStory says it. */
export const momentStory = (firstIds, r) => {
  const group = r[BADGE_GROUP];
  if (!group) return ledgerStory("player_event", firstIds, r);
  return {
    ...moment("player_event", group.origin),
    ...(group.rows.length > 1 ? { revision: group.rows.length } : {}),
  };
};

/** A player's presence; `read` is their share of presenceBatch, or null
 *  to read alone. */
async function presenceOf(db, tag, played, fromMs, toMs, read = null) {
  const lastBattle = read
    ? read.lastBattle
    : ((await db.query(lastBattleSql("$1", toMs), [tag])).rows[0]
        ?.last_battle ?? null);
  const daysQuiet = lastBattle
    ? Math.floor((toMs - lastBattle.getTime()) / DAY_MS)
    : null;
  let returned = null;
  // Every return in the window (stage 3 of the stored Timeline,
  // 2026-11-24): a timely battle after a gap of RETURN_AFTER_DAYS since the
  // player's previous battle of any kind, so a 35-day build tells the
  // return a 7-day read tells. The first battle's is `returned`, as the
  // entry has always said it.
  const returns = [];
  const priorTo = async (ms) =>
    (
      await db.query(
        `select max(bp.battle_time) as t from battle_participant bp
          where bp.player_tag = $1 and bp.battle_time < ${ts(ms)}`,
        [tag],
      )
    ).rows[0]?.t;
  const gapTo = (ms, t) => (t ? Math.floor((ms - t.getTime()) / DAY_MS) : null);
  if (played.length > 0) {
    const firstIn = played[0].battle_time.getTime();
    const gap = gapTo(firstIn, read ? read.prior : await priorTo(firstIn));
    if (gap !== null && gap >= RETURN_AFTER_DAYS) {
      returned = { after_days: gap, at: iso(firstIn) };
      returns.push(returned);
    }
  }
  // A later battle is a return only when the timely battle before it is a
  // gap's length away (the previous battle of any kind is no earlier), so
  // only those few are asked. Inside a window of RETURN_AFTER_DAYS or less
  // on the occurred basis there are none.
  for (let i = 1; i < played.length; i++) {
    const atMs = played[i].battle_time.getTime();
    if (atMs - played[i - 1].battle_time.getTime() < RETURN_AFTER_DAYS * DAY_MS)
      continue;
    const gap = gapTo(atMs, await priorTo(atMs));
    if (gap !== null && gap >= RETURN_AFTER_DAYS)
      returns.push({ after_days: gap, at: iso(atMs) });
  }
  const daysSincePoll = read
    ? read.daysSincePoll
    : ((
        await db.query(
          // Null only when no read at or before the window's end exists (Gym
          // #119: a negative day count read as nonsense). The last battle-log
          // read at or before the window's end (Gym #163: poll_state holds only
          // the latest read, so a past window had read null whenever a later
          // poll existed), from poll_state and the stretches unread (0259:
          // receipts are kept 28 days).
          `select ${daysSincePollSql("$1", ts(toMs), ts(toMs + 1))} as days_since_poll`,
          [tag],
        )
      ).rows[0]?.days_since_poll ?? null);
  // A rung crossed inside the window is a moment with an instant.
  let rungCrossed = null;
  if (lastBattle) {
    const last = lastBattle.getTime();
    const rung = QUIET_RUNGS_DAYS.filter(
      (r) => (toMs - last) / DAY_MS >= r && (fromMs - last) / DAY_MS < r,
    ).pop();
    if (rung !== undefined && (daysSincePoll === null || daysSincePoll < rung))
      rungCrossed = { rung, at: iso(last + rung * DAY_MS) };
  }
  return {
    last_battle_at: iso(lastBattle),
    days_quiet: daysQuiet,
    days_since_poll: daysSincePoll,
    returned_after_days: returned?.after_days ?? null,
    returned,
    returns,
    rungCrossed,
  };
}

function sectionOfKind(kind) {
  switch (kind) {
    case "badge_earned":
    case "legendary_badge_earned":
      return "badges";
    case "arena_changed":
    case "best_trophies_band":
      return "trophies";
    case "ranked_promotion":
    case "ranked_season_finished":
      return "ranked";
    case "collection_level_step":
    case "card_unlocked":
    case "card_form_unlocked":
    case "card_maxed":
    case "king_tower_leveled":
      return "collection";
    case "career_wins_step":
    case "challenge_best_run":
    case "twelve_win_run":
    case "deck_switched":
    case "card_first_win":
      return "battles";
    default:
      return "notables";
  }
}

export function decorate(kind, payload, arenaNames) {
  // The badge's or card's own name under its own key, so it never shadows
  // the member's `name` on a clan timeline ("Lava Hound unlocked Lava
  // Hound", 2026-09-16).
  // badge_label is the badge as a player says it (badge-names.mjs);
  // badge stays the API's identifier, which players_profile serves.
  if (kind === "badge_earned" || kind === "legendary_badge_earned") {
    const { name, ...rest } = payload;
    return { badge: name, badge_label: badgeLabel(name), ...rest };
  }
  if (kind === "twelve_win_run") {
    const { name, ...rest } = payload;
    return {
      badge: name,
      badge_label: badgeLabel(name),
      challenge: TWELVE_WIN_BADGES[name] ?? null,
      ...rest,
    };
  }
  if (
    kind === "card_unlocked" ||
    kind === "card_form_unlocked" ||
    kind === "card_maxed" ||
    kind === "card_first_win"
  ) {
    const { name, ...rest } = payload;
    return { card: name, ...rest };
  }
  // A deck switch says its decks by label; the hashes stay server-side.
  if (kind === "deck_switched") {
    return Object.fromEntries(
      Object.entries(payload).filter(([k]) => !k.endsWith("deck_hash")),
    );
  }
  // A step recorded before the step rule (2026-09-18) carries no step:
  // said as null, so the key is always there and the note explains it
  // (Gym #121).
  if (kind === "collection_level_step")
    return { ...payload, step: payload?.step ?? null };
  if (kind === "arena_changed")
    return {
      ...payload,
      from_name: arenaNames.get(payload.from) ?? null,
      to_name: payload.to_name ?? arenaNames.get(payload.to) ?? null,
    };
  if (kind === "ranked_promotion")
    return {
      ...payload,
      from_name: leagueName(payload.from),
      to_name: leagueName(payload.to),
    };
  if (kind === "ranked_season_finished")
    return { ...payload, league_name: leagueName(payload.league) };
  return payload;
}

/** A record per mode group, busiest first, from battles already read: no
 *  further read, so it holds for everyone however little time is left. */
function modeRecordsOf(played) {
  const by = new Map();
  for (const b of played) {
    const mode = modeGroupOf(b.type, b.event_tag);
    const row = by.get(mode) ?? { mode, battles: 0, wins: 0, losses: 0 };
    row.battles += 1;
    if (b.outcome === "win") row.wins += 1;
    else if (b.outcome === "loss") row.losses += 1;
    by.set(mode, row);
  }
  return [...by.values()].sort((a, b) => b.battles - a.battles);
}

export async function buildPlayerEntry(
  db,
  {
    tag,
    relationship = null,
    nickname = null,
    fromMs,
    toMs,
    timezone = "UTC",
    perf = null,
    basis = "observed",
    modeRecords = false,
    // This player's share of a batch read (prefetchPlayers), or null to
    // read alone.
    prefetched = null,
    // battles.late_captures counted, or null (buildTimeline's lateCounts).
    lateCounts = true,
  },
) {
  const who = prefetched?.who ?? (await db.query(WHO_SQL("$1"), [tag])).rows;
  const name = who[0]?.name ?? null;

  const {
    rows: played,
    wide,
    late,
  } = await timed(perf, "player.battles", () =>
    playerBattles(
      db,
      tag,
      fromMs,
      toMs,
      basis,
      prefetched?.battles,
      lateCounts,
    ),
  );
  const byMode = {};
  let won = 0;
  let lost = 0;
  let drawn = 0;
  let threeCrowns = 0;
  for (const b of played) {
    const group = modeGroupOf(b.type, b.event_tag);
    byMode[group] = (byMode[group] ?? 0) + 1;
    if (b.outcome === "win") won += 1;
    else if (b.outcome === "loss") lost += 1;
    else drawn += 1;
    if (b.outcome === "win" && b.crowns === 3) threeCrowns += 1;
  }
  const trophyNet = played
    .filter((b) => modeGroupOf(b.type, b.event_tag) === "ladder")
    .reduce((s, b) => s + (b.trophy_change ?? 0), 0);
  // Whole sittings from the wider fetch, kept when the window holds one
  // of their battles; the counts above are the window's own.
  const sessions = await timed(perf, "player.sessions", () =>
    nameSessions(db, windowSessions(wide, played, toMs), prefetched?.named),
  );

  const before = prefetched
    ? prefetched.before
    : await timed(perf, "player.snapshot", () => snapshotAt(db, tag, fromMs));
  const after = prefetched
    ? prefetched.after
    : await timed(perf, "player.snapshot", () => snapshotAt(db, tag, toMs));
  const diff = (key) =>
    before && after && after[key] !== null && before[key] !== null
      ? {
          from: before[key],
          to: after[key],
          changed: after[key] !== before[key],
        }
      : null;
  const trophies = diff("trophies");
  const best = diff("best_trophies");
  const arena = diff("arena_id");
  const league = diff("league");
  const rating = diff("rating");
  const rank = diff("rank");
  const collectionLevel = diff("collection_level");
  const wins = diff("wins");

  const ledger =
    prefetched?.ledger ??
    (await timed(perf, "player.ledger", () =>
      playerLedger(db, tag, fromMs, toMs, basis),
    ));
  const ofKind = (k) => ledger.filter((r) => r.event_type === k);
  const arenaNames =
    prefetched?.arenaNames ??
    (await arenaNamesFor(db, arenaIdsOf(before, after, ledger)));

  const moves =
    prefetched?.moves ??
    (await db.query(clanMovesSql("$1", fromMs, toMs), [tag])).rows;
  const clanChanges = [];
  const moveStories = new Map();
  for (const m of moves) {
    if (m.join_id)
      moveStories.set(`joined/${m.clan_tag}/${iso(m.joined_observed_at)}`, {
        id: m.join_id,
        size: m.joined_size,
      });
    if (m.exit_id)
      moveStories.set(`left/${m.clan_tag}/${iso(m.left_observed_at)}`, {
        id: m.exit_id,
      });
    const j = m.joined_observed_at.getTime();
    // A baseline row is Elixir's first sight of the player in the clan,
    // not a join it saw (0207; ingest/roster.mjs): no moment.
    if (j > fromMs && j <= toMs && !m.baseline)
      clanChanges.push({
        kind: "joined",
        clan_tag: m.clan_tag,
        clan_name: m.clan_name,
        at: iso(m.joined_observed_at),
      });
    const l = m.left_observed_at?.getTime();
    if (l && l > fromMs && l <= toMs)
      clanChanges.push({
        kind: "left",
        clan_tag: m.clan_tag,
        clan_name: m.clan_name,
        role: m.role,
        at: iso(m.left_observed_at),
      });
  }
  clanChanges.sort((a, b) => a.at.localeCompare(b.at));
  const promotions =
    prefetched?.promotions ??
    (await playerPromotions(
      db,
      (await db.query(roleChangesSql("$1", fromMs, toMs, basis), [tag])).rows,
    ));
  const warWeeks =
    prefetched?.warWeeks ??
    (await db.query(warWeeksSql("$1", fromMs, toMs, basis), [tag])).rows;
  // The player's stored week_form readings the window learned (0311).
  const weekForms =
    prefetched?.weekForms ??
    (await db.query(weekFormsSql("$1", fromMs, toMs, basis), [tag])).rows;

  const presence = await timed(perf, "player.presence", () =>
    presenceOf(
      db,
      tag,
      timelyOf(played),
      fromMs,
      toMs,
      prefetched?.presence ?? null,
    ),
  );
  const warBattles = played.filter(
    (b) => modeGroupOf(b.type, b.event_tag) === "war",
  );

  const notables = [];
  if (best?.changed && crossed(best.from, best.to, BEST_TROPHIES_BAND))
    notables.push({ kind: "best_trophies_band", value: best.to });
  if (arena?.changed && arena.to > arena.from)
    notables.push({
      kind: "arena_promotion",
      from: arenaNames.get(arena.from) ?? null,
      to: arenaNames.get(arena.to) ?? null,
    });
  if (league?.changed && league.to > league.from)
    notables.push({ kind: "ranked_promotion", league: leagueName(league.to) });
  if (
    collectionLevel?.changed &&
    crossed(
      collectionLevel.from,
      collectionLevel.to,
      collectionLevelStep(collectionLevel.to),
    )
  )
    notables.push({ kind: "collection_level", value: collectionLevel.to });
  if (wins?.changed && crossed(wins.from, wins.to, CAREER_WINS_STEP))
    notables.push({ kind: "career_wins", value: wins.to });
  for (const r of ofKind("legendary_badge_earned"))
    notables.push({ kind: "legendary_badge", name: r.payload.name });
  const badgeUps = ofKind("badge_earned");
  if (badgeUps.length > 0)
    notables.push({
      kind: "badge_level",
      count: badgeUps.length,
      names: badgeUps.slice(0, 3).map((r) => r.payload.name),
    });
  for (const c of clanChanges)
    notables.push({ kind: `clan_${c.kind}`, clan_name: c.clan_name });
  if (presence.returned_after_days !== null)
    notables.push({
      kind: "returned",
      after_days: presence.returned_after_days,
    });

  const unlocked = ofKind("card_unlocked").map(
    (r) => r.payload.name ?? `card ${r.payload.card_id}`,
  );
  // A form as a player says it: "Evolution Valkyrie", "Hero Knight".
  const formsUnlocked = ofKind("card_form_unlocked").map((r) =>
    formLabel(r.payload),
  );

  const entry = {
    kind: "player_activity",
    subject_tag: tag,
    name,
    nickname,
    relationship,
    window: { from: iso(fromMs), to: iso(toMs) },
    summary: null,
    battles: {
      played: played.length,
      won,
      lost,
      drawn,
      three_crown_wins: threeCrowns,
      sessions: sessions.length,
      by_mode: byMode,
      ...(modeRecords ? { mode_records: modeRecordsOf(played) } : {}),
      trophy_net_ladder: trophyNet,
      late_captures: late,
    },
    // Only when the ladder moved (#376: a ranked player's
    // "14,000 -> 14,000" said nothing); ranked movement is `ranked`.
    trophies:
      trophies?.changed || best?.changed
        ? {
            from: trophies?.from ?? null,
            to: trophies?.to ?? null,
            best: best?.to ?? null,
            new_best: Boolean(best?.changed && best.to > best.from),
            as_of: iso(after?.observed_at),
          }
        : null,
    arena: arena?.changed
      ? {
          from: arenaNames.get(arena.from) ?? null,
          to: arenaNames.get(arena.to) ?? null,
          from_id: arena.from,
          to_id: arena.to,
        }
      : null,
    // The ranked ladder's own movement (#376): league, rating and rank
    // as the profile read them at each end, when any moved. A league
    // lower at the end may be the season's reset; these are the two
    // readings, not a demotion.
    ranked:
      league?.changed || rating?.changed || rank?.changed
        ? {
            from: leagueName(league?.from ?? null),
            to: leagueName(league?.to ?? null),
            league_changed: Boolean(league?.changed),
            rating: rating?.changed
              ? { from: rating.from, to: rating.to }
              : null,
            rank: rank?.changed ? { from: rank.from, to: rank.to } : null,
            as_of: iso(after?.observed_at),
          }
        : null,
    collection: {
      level: collectionLevel?.changed
        ? { from: collectionLevel.from, to: collectionLevel.to }
        : null,
      unlocked: capList(unlocked, STANDOUT_CAP),
      forms_unlocked: capList(formsUnlocked, STANDOUT_CAP),
      leveled: ofKind("card_leveled").length,
    },
    badges: {
      earned: badgeUps.length,
      legendary: ofKind("legendary_badge_earned").length,
      names: capList(
        [...ofKind("legendary_badge_earned"), ...badgeUps].map(
          (r) => r.payload.name,
        ),
        STANDOUT_CAP,
      ),
    },
    clan: {
      tag: who[0]?.clan_tag ?? null,
      name: who[0]?.clan_name ?? null,
      role: who[0]?.role ?? null,
      changes: clanChanges,
    },
    // The week's war battles only: which war DAY each fell on is not
    // served (Jamie 2026-09-25: a war day's rollover cannot be placed
    // reliably at Elixir's scale; war facts are weekly aggregates).
    war: { battles: warBattles.length },
    presence: {
      last_battle_at: presence.last_battle_at,
      days_quiet: presence.days_quiet,
      days_since_poll: presence.days_since_poll,
      returned_after_days: presence.returned_after_days,
    },
    notables,
  };
  entry.summary = summarizePlayer(entry, timezone);

  // What the timeline needs from this build, without a second read.
  const items = [];
  // The in-game name is the subject's name everywhere it is said; a
  // reader's nickname is theirs, a field of its own (DECISIONS:
  // nicknames are private; #374: the same member was "Sam" in one copy
  // and "Plum Heron" in the other, and the bot posted the nickname).
  const subject = {
    subject_tag: tag,
    subject_name: name,
    ...(nickname ? { nickname } : {}),
    subjects: [{ tag, kind: "player", name }],
  };
  const self = { player_tag: tag, name };
  const anchored =
    prefetched?.anchors ??
    (await timed(perf, "player.sittings", () =>
      sittingAnchors(
        db,
        sessions.map((s) => sittingOf(tag, s)),
      ),
    ));
  for (const [i, s] of sessions.entries())
    items.push({
      ...subject,
      at: s.started_at,
      observed_at: s.learned_at ?? s.started_at,
      kind: "battle_session",
      section: "battles",
      facts: { ...self, ...sessionFacts(s) },
      [SPARK]: s.spark,
      ...deckOf(s),
      [STORY]: sittingStory(tag, anchored[i], s.started_at),
      ...sessionEvidence(tag, anchored[i], s.ended_at, s.open),
    });
  const told =
    prefetched?.told ??
    (await timed(perf, "player.badges", () =>
      tellBadges(db, ledger.filter(momentRow), toMs),
    ));
  const momentRows = told.rows;
  const firstIds =
    prefetched?.firstIds ??
    (await timed(perf, "player.story_ids", () =>
      firstEventIds(db, "player_event", momentRows),
    ));
  const switchDeck = await switchDecks(db, momentRows);
  for (const r of momentRows)
    items.push({
      ...subject,
      ...switchDeck(r),
      at: iso(r.occurred_at ?? r.window_end),
      // When a poll saw it, which is what selects it into a window (Gym
      // #118); `at` is when it happened.
      observed_at: iso(r.evidence_observed_at ?? r.window_end),
      kind: r.event_type,
      section: sectionOfKind(r.event_type),
      facts: {
        ...self,
        ...(r[BADGE_GROUP]
          ? badgeStoryFacts(r)
          : decorate(r.event_type, r.payload, arenaNames)),
      },
      [STORY]: momentStory(firstIds, r),
      ...crossingEvidence(r, firstIds.get(String(r.event_id))),
    });
  for (const c of clanChanges) {
    const occasion = moveStories.get(`${c.kind}/${c.clan_tag}/${c.at}`);
    const kind = c.kind === "joined" ? "clan_joined" : "clan_left";
    items.push({
      ...subject,
      at: c.at,
      kind,
      section: "clan",
      subjects: [
        ...subject.subjects,
        { tag: c.clan_tag, kind: "clan", name: c.clan_name ?? null },
      ],
      facts: {
        ...self,
        ...c,
        ...(occasion?.size != null ? { roster_size_after: occasion.size } : {}),
      },
      [STORY]: occasion
        ? moment("clan_event", `lifecycle:${occasion.id}`)
        : moment(kind, tag, c.clan_tag, c.at),
    });
  }
  // A promotion is the player's news as well as the clan's (the owner,
  // 2026-11-17): the clan's item about them, the clan's story id, so a
  // reader who follows both reads it once. A demotion stays the clan's:
  // a step down is not a moment to put in front of a player's friends.
  for (const e of promotions.rows)
    items.push({
      ...subject,
      subjects: [
        ...subject.subjects,
        { tag: e.clan_tag, kind: "clan", name: e.clan_name ?? null },
      ],
      at: iso(e.occurred_at ?? e.window_end),
      kind: "member_role_changed",
      section: "roster",
      facts: e.payload,
      [STORY]: ledgerStory("clan_event", promotions.firstIds, e),
    });
  // The player's own war week, at its close (13.10.0): decks and points
  // for the week, as the clan's resolved week lists them.
  for (const w of warWeeks)
    items.push({
      ...subject,
      at: iso(w.occurred_at ?? w.window_end),
      observed_at: iso(w.window_end),
      kind: "war_week_played",
      section: "war",
      facts: {
        ...self,
        clan_tag: w.clan_tag,
        clan_name: w.clan_name ?? null,
        season_id: w.season_id,
        section_index: w.section_index,
        is_colosseum: Boolean(w.is_colosseum),
        decks_used: w.decks_used,
        points: w.points,
      },
      [STORY]: moment(
        "war_week_played",
        tag,
        w.clan_tag,
        w.season_id,
        w.section_index,
      ),
    });
  // A closed game week well above the four before it, in one mode
  // (15.3.0): Stats' "This week vs your last 4", said when it rose. Only
  // a rise: a step down is not put in front of friends, as a demotion is
  // not. The player's own timeline only, never a clan's.
  for (const row of weekForms) {
    const f = weekFormFacts(row);
    items.push({
      ...subject,
      at: f.week.to,
      observed_at: new Date(row.computed_at).toISOString(),
      kind: "week_form",
      section: "battles",
      facts: { ...self, ...f },
      [STORY]: moment("week_form", tag, f.week.from),
    });
  }
  // A return and a quiet crossing name the player, so the same one on a
  // clan's timeline (the member's) is the same story.
  for (const r of presence.returns)
    items.push({
      ...subject,
      at: r.at,
      kind: "returned",
      section: "presence",
      facts: { ...self, after_days: r.after_days },
      [STORY]: moment("returned", tag, r.at),
    });
  if (presence.rungCrossed)
    items.push({
      ...subject,
      at: presence.rungCrossed.at,
      kind: "quiet_crossed",
      section: "presence",
      [STORY]: moment(
        "quiet_crossed",
        tag,
        presence.rungCrossed.rung,
        presence.rungCrossed.at,
      ),
      // As of the crossing, not the window's end (Gym #119): quiet for
      // exactly the rung's days at `at`.
      facts: {
        ...self,
        rung: presence.rungCrossed.rung,
        days_quiet: presence.rungCrossed.rung,
        days_since_poll: presence.days_since_poll,
      },
    });
  return { entry, items };
}
