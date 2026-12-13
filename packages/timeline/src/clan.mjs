import {
  ts,
  DAY_MS,
  learnedEarlierSql,
  QUIET_RUNGS_DAYS,
  CLAN_MEMBER_MOMENT_KINDS,
  CLAN_LEDGER_KINDS,
} from "./sources.mjs";
import {
  CLAN_BATTLE_COLUMNS,
  CLAN_BATTLE_JOINS,
  edgeSittings,
  sittingContext,
  isLateRow,
  ledgerWindowSql,
  ledgerInWindow,
  arenaNamesFor,
} from "./player-reads.mjs";
import {
  OWN_BATTLE_SQL,
  sittingAnchors,
  sittingDetails,
  switchDecks,
  crossingEvidence,
  deckOf,
  sittingStory,
  sessionEvidence,
} from "./evidence.mjs";
import {
  STANDOUT_CAP,
  timed,
  iso,
  RETURN_AFTER_DAYS,
  SESSION_RUNGS,
  leagueName,
  capList,
  badgeItemWorthy,
  firstEventIds,
  STORY,
  ledgerStory,
  memberMomentOrder,
  MEMBER_MOMENTS_CAP,
  moment,
} from "./identity.mjs";
import { modeGroupOf } from "@elixir-mcp/contracts";
import {
  sessionsOf,
  nameSessions,
  warDeckTallyOpen,
  sessionFacts,
} from "./sessions.mjs";
import {
  CLAN_EVENT_COLUMNS,
  hydrateClanEvents,
  PLAYER_EVENT_COLUMNS,
  hydratePlayerEvents,
} from "@elixir-mcp/record/event-payloads";
import { periodAt } from "@elixir-mcp/record/war-period";
import { finishInstant } from "@elixir-mcp/record/battle-values";
import { daysSincePollSql } from "@elixir-mcp/record/read-facts";
import { summarizeClan } from "./summary.mjs";
import {
  tellBadges,
  BADGE_GROUP,
  badgeStoryFacts,
  decorate,
  momentStory,
} from "./player.mjs";
import { SUPERSET, SPARK } from "./story-format.mjs";

/** The empty-path probe (3.18.0): did this window hold a battle of the
 *  clan's at all. Every battle is told at its played time however late
 *  the record learned it (2026-11-23), so an observed window counts what
 *  it learned in two parts that each read what they need: `recent`,
 *  played since a day before `from`, and `earlier`, played before that
 *  (late captures). Exported so {explain_timeline} can EXPLAIN the same
 *  statement the tool runs. */
export function clanLearnedQuery({ tag, fromMs, toMs, basis = "observed" }) {
  const occurred = basis === "occurred";
  // A battle learned in the window and played after from - 1 day is the
  // clan's own (clan_tag, battle_time) range, each row asking its battle
  // (primary key) when it was learned: a cost that grows with the clan's
  // battles, not the record's (joined, the planner hashed the window's
  // battles). One played earlier can be played at any time, so that count
  // walks the window's battles off the created_at index, but asks a
  // battle's participants (primary key) only for one played before the
  // window, which are few, and hands their ids (`earlier_ids`) to the
  // member battles and the most-active count, so a read walks the
  // window's learned battles once. The per-battle probe for every battle learned
  // in the window (2026-11-09) made a 30-day read 4.2 s (#649); before it,
  // a joined statement hashed the window and scanned battle_participant
  // whole for a big clan. LIMIT keeps each lateral a per-row probe the
  // planner cannot flatten.
  if (!occurred)
    return {
      text: `select (select count(distinct bp.battle_id)::int
                       from battle_participant bp
                      cross join lateral (
                        select 1 from battle b
                         where b.battle_id = bp.battle_id
                           and b.created_at >= ${ts(fromMs + 1)} and b.created_at < ${ts(toMs + 1)}
                         limit 1) learned
                      where bp.clan_tag = $1
                        and bp.battle_time >= ${ts(fromMs - DAY_MS)}
                        and bp.battle_time < ${ts(toMs + 1)}) as recent,
                    cardinality(e.ids) as earlier, e.ids as earlier_ids
               from (select coalesce(array_agg(x.battle_id order by x.battle_id), '{}'::text[]) as ids
                       from (${learnedEarlierSql(fromMs, toMs)}) x
                      cross join lateral (
                        select 1 from battle_participant bp
                         where bp.battle_id = x.battle_id and bp.clan_tag = $1
                         limit 1) in_clan) e`,
      values: [tag],
    };
  // Played in the window: the clan's own (clan_tag, battle_time) range.
  return {
    text: `select count(distinct bp.battle_id)::int as recent, 0 as earlier,
                  '{}'::text[] as earlier_ids
             from battle_participant bp
            where bp.battle_time >= ${ts(fromMs)} and bp.battle_time < ${ts(toMs + 1)}
              and bp.clan_tag = $1`,
    values: [tag],
  };
}

/** The day-wide member battle fetch behind sessions and standouts: the
 *  statement an empty window used to pay for. `earlier` (an observed
 *  window's late captures: the battle ids clanLearnedQuery's probe found
 *  learned in it but played before it) adds those battles by key. */
export function clanMemberBattlesQuery({
  tag,
  fromMs,
  toMs,
  basis = "observed",
  earlier = false,
}) {
  // `learned` marks the rows this window narrates: learned in it
  // (observed), or played in it (occurred, as the record knows now),
  // however late the record learned them (2026-11-23). `played` marks what
  // an occurred read counts: played in [from, to), the clan report's own
  // count (A13). A boat defense is not the member's battle (0171), on
  // either basis.
  const occurred = basis === "occurred";
  const range = `select ${CLAN_BATTLE_COLUMNS},
                  (${
                    occurred
                      ? `bp.battle_time >= ${ts(fromMs + 1)}`
                      : `b.created_at >= ${ts(fromMs + 1)} and b.created_at < ${ts(toMs + 1)}`
                  }) as learned,
                  (bp.battle_time >= ${ts(fromMs)} and bp.battle_time < ${ts(toMs)}) as played
             from battle_participant bp
             ${CLAN_BATTLE_JOINS}
            where bp.clan_tag = $1
              and ${OWN_BATTLE_SQL}
              and bp.battle_time >= ${ts(fromMs - DAY_MS)} and bp.battle_time < ${ts(toMs + 1)}${
                occurred
                  ? ""
                  : `
              and b.created_at < ${ts(toMs + 1)}`
              }`;
  const before =
    !occurred && earlier
      ? `
           union all
           select ${CLAN_BATTLE_COLUMNS}, true as learned, false as played
             from unnest($2::text[]) as e(battle_id)
             cross join lateral (
               select bp.* from battle_participant bp
                where bp.battle_id = e.battle_id and bp.clan_tag = $1
                offset 0) bp
             ${CLAN_BATTLE_JOINS}
            where ${OWN_BATTLE_SQL}`
      : "";
  return {
    text: `${range}${before}
            order by player_tag, battle_time`,
    values: before ? [tag, earlier] : [tag],
  };
}

/** The window's most active members, counted per member first and only
 *  then named, each name by primary key (2026-11-13, #649): with the
 *  player join before the count the planner hashed the whole player
 *  table for a clan's few members. Rows and order are the joined
 *  statement's (every participant tag is a player row). Every battle
 *  counts however late it was learned; `earlier` (battle ids) as for
 *  clanMemberBattlesQuery. */
export function clanMostQuery({
  tag,
  fromMs,
  toMs,
  basis = "observed",
  earlier = false,
}) {
  const occurred = basis === "occurred";
  const before =
    !occurred && earlier
      ? `
                    union all
                    select bp.player_tag, bp.battle_id
                      from unnest($3::text[]) as e(battle_id)
                      cross join lateral (
                        select bp.player_tag, bp.battle_id from battle_participant bp
                         where bp.battle_id = e.battle_id and bp.clan_tag = $1
                         offset 0) bp`
      : "";
  return {
    text: `select m.player_tag, p.name, m.battles
             from (select x.player_tag, count(distinct x.battle_id)::int as battles
                     from (select bp.player_tag, bp.battle_id
                     from battle_participant bp
                     -- Each row's battle by key, as clanMemberBattlesQuery.
                     cross join lateral (
                       select b.battle_time, b.created_at from battle b
                        where b.battle_id = bp.battle_id limit 1) b
                    where bp.clan_tag = $1
                      and ${
                        occurred
                          ? `bp.battle_time >= ${ts(fromMs + 1)} and bp.battle_time < ${ts(toMs + 1)}`
                          : `bp.battle_time >= ${ts(fromMs - DAY_MS)} and bp.battle_time < ${ts(toMs + 1)}
                      and b.created_at >= ${ts(fromMs + 1)} and b.created_at < ${ts(toMs + 1)}`
                      }${before}) x
                    group by x.player_tag) m
             join lateral (select p.name from player p
                            where p.player_tag = m.player_tag offset 0) p on true
            order by m.battles desc, p.name nulls last limit $2`,
    values: before ? [tag, STANDOUT_CAP, earlier] : [tag, STANDOUT_CAP],
  };
}

export async function buildClanEntry(
  db,
  {
    tag,
    scope = "comprehensive",
    fromMs,
    toMs,
    timezone = "UTC",
    perf = null,
    memberTag = null,
    basis = "observed",
    // Whether the entry's activity says its late captures and the battles
    // learned after the window (late_captures, played_here_learned_later).
    // Off only for a read that serves no activity section (elixir_timeline
    // compact, or sections without activity): no sentence or item says
    // either count, so the answer is the same without them.
    lateCounts = true,
    // The clan's stored telling (stage 5 of the stored Timeline,
    // 2026-11-26; story-store.mjs): an occurred build over the span that
    // keeps every member moment (no MEMBER_MOMENTS_CAP), every standout
    // a crossing played or learned in the span, and on each item what a
    // window's build selects it by (SUPERSET). clanWindowItems cuts a
    // window from it.
    stored = false,
  },
) {
  const occurred = basis === "occurred";
  const { rows: clanRows } = await db.query(
    `select name from clan where clan_tag = $1`,
    [tag],
  );
  const name = clanRows[0]?.name ?? null;
  const comprehensive = scope === "comprehensive";

  const sizeAt = async (atMs) =>
    (
      await db.query(
        `select count(*)::int as n from clan_membership
          where clan_tag = $1 and joined_observed_at <= ${ts(atMs)}
            and (left_observed_at is null or left_observed_at > ${ts(atMs)})`,
        [tag],
      )
    ).rows[0].n;
  const sizeFrom = await timed(perf, "clan.size", () => sizeAt(fromMs));
  const sizeTo = await timed(perf, "clan.size", () => sizeAt(toMs));

  // Activity: battles played while in this clan, learned in the window,
  // with sessions per member computed from the same rows. The fetch reaches
  // a day back on battle_time regardless of when a row was learned so a
  // session that straddles windows is judged whole; `learned` marks the
  // rows this window admitted, and the activity counts use only those.
  // The empty path first (3.18.0): 95-99% of the
  // Discord agents' reads return nothing, and the day-wide member
  // battle scan below is most of an empty read's cost. One probe off
  // the battle created_at index says whether this window learned a
  // battle of the clan's at all; when it did not, the session, standout,
  // returned and most-active queries have nothing to find and are
  // skipped. Every battle is told at its played time however late the
  // record learned it (2026-11-23); the probe says, too, whether an
  // observed window learned battles played before it, and which
  // (`earlier_ids`): the member battles and the most-active count read
  // those by key, so a read walks the window's learned battles once.
  const { rows: learnedRows } = await timed(perf, "clan.learned", () =>
    db.query(clanLearnedQuery({ tag, fromMs, toMs, basis })),
  );
  const learnedRecent = learnedRows[0]?.recent ?? 0;
  const earlierIds = learnedRows[0]?.earlier_ids ?? [];
  const learnedEarlier = earlierIds.length > 0 ? earlierIds : false;
  const anyLearned = learnedRecent > 0 || earlierIds.length > 0;
  const { rows: allBattles } = anyLearned
    ? await timed(perf, "clan.member_battles", () =>
        db.query(
          clanMemberBattlesQuery({
            tag,
            fromMs,
            toMs,
            basis,
            earlier: learnedEarlier,
          }),
        ),
      )
    : { rows: [] };
  // The rest of each member's sittings this window selected at the
  // fetch's edge (a late capture's, mostly), as a player's read completes
  // its own (edgeSittings), in the clan's member rows.
  if (!occurred && allBattles.length) {
    const byMember = new Map();
    for (const r of allBattles)
      byMember.set(r.player_tag, [...(byMember.get(r.player_tag) ?? []), r]);
    const spans = [...byMember].flatMap(([p, rows]) =>
      edgeSittings(rows, (r) => r.learned, fromMs - DAY_MS).map((x) => ({
        p,
        ...x,
      })),
    );
    if (spans.length) {
      const more = await timed(perf, "clan.sitting_context", () =>
        sittingContext(db, spans, { fromMs, toMs, clanTag: tag }),
      );
      const have = new Set(
        allBattles.map((r) => `${r.player_tag}|${r.battle_id}`),
      );
      // The statement's order kept: members as it gave them, each
      // member's battles by play time.
      const rank = new Map();
      for (const r of allBattles)
        if (!rank.has(r.player_tag)) rank.set(r.player_tag, rank.size);
      const before = allBattles.length;
      for (const r of more.map(({ batch_tag: _t, ...x }) => x))
        if (!have.has(`${r.player_tag}|${r.battle_id}`)) {
          have.add(`${r.player_tag}|${r.battle_id}`);
          allBattles.push(r);
        }
      if (allBattles.length > before)
        allBattles.sort(
          (x, y) =>
            rank.get(x.player_tag) - rank.get(y.player_tag) ||
            x.battle_time.getTime() - y.battle_time.getTime(),
        );
    }
  }
  const memberBattles = allBattles.filter((r) =>
    occurred ? r.played : r.learned,
  );
  // The told battles the record learned a day or more after play.
  const lateCount = new Set(
    memberBattles.filter(isLateRow).map((r) => r.battle_id),
  ).size;
  const distinctBattles = new Set();
  const byMode = {};
  const byPlayer = new Map();
  for (const r of memberBattles) {
    if (!distinctBattles.has(r.battle_id)) {
      distinctBattles.add(r.battle_id);
      const g = modeGroupOf(r.type, r.event_tag);
      byMode[g] = (byMode[g] ?? 0) + 1;
    }
    if (!byPlayer.has(r.player_tag)) byPlayer.set(r.player_tag, []);
    byPlayer.get(r.player_tag).push(r);
  }
  let sessionsTotal = 0;
  for (const rows of byPlayer.values())
    sessionsTotal += sessionsOf(rows, toMs).length;
  // One member's sessions as items when the reader asked about that
  // member (Gym #258): a clan feed carries only standout sessions, so a
  // member who played two ordinary games read 0 items.
  // Sessions of two or more battles, as a player's own timeline serves
  // them (Gym #265: single battles were served).
  // Whole sittings, from the day-wide fetch the standouts read, kept
  // when this window learned one of their battles (Gym #270: hourly
  // reads cut one sitting into per-window pieces).
  const memberSessions = memberTag
    ? sessionsOf(
        allBattles.filter((r) => r.player_tag === memberTag),
        toMs,
        { learned: (b) => b.learned },
      ).filter((x) => x.battles >= 2 && x.learned_at !== null)
    : [];
  await nameSessions(db, memberSessions);
  // Session standouts: every member's sessions over the wider fetch, kept
  // when a rung was crossed by a battle this window learned. Named below,
  // once the roster query has the names.
  const byPlayerAll = new Map();
  for (const r of allBattles) {
    if (!byPlayerAll.has(r.player_tag)) byPlayerAll.set(r.player_tag, []);
    byPlayerAll.get(r.player_tag).push(r);
  }
  const standoutSessions = [];
  // Stored, a crossing learned in the span counts too: an observed window
  // inside the span tells a crossing played before it and learned in it.
  const standoutLearned = stored
    ? (b) => b.learned || b.created_at?.getTime() > fromMs
    : (b) => b.learned;
  for (const [playerTag, rows] of byPlayerAll)
    for (const sess of sessionsOf(rows, toMs, { learned: standoutLearned }))
      if (sess.newly.length)
        standoutSessions.push({ player_tag: playerTag, ...sess });
  await timed(perf, "clan.sessions", () => nameSessions(db, standoutSessions));

  // Roster moves and war resolutions from the subject ledger, named.
  const { rows: ledgerRows } = await timed(perf, "clan.ledger", () =>
    db.query(
      `select ${CLAN_EVENT_COLUMNS} from clan_event
      where clan_tag = $1
        and ${ledgerWindowSql("", fromMs, toMs, basis, (a) => `${a}window_end`)}
      order by event_id`,
      [tag],
    ),
  );
  const ledger = await hydrateClanEvents(db, ledgerRows);
  // Rows written before 3.0.0 name the leaver by tag only; the player
  // table still knows the name.
  const unnamed = ledger
    .filter((e) => e.event_type === "member_left" && !e.payload?.name)
    .map((e) => e.payload?.player_tag)
    .filter(Boolean);
  const { rows: namedRows } = unnamed.length
    ? await db.query(
        `select player_tag, name from player where player_tag = any($1::text[])`,
        [unnamed],
      )
    : { rows: [] };
  const nameOf = new Map(namedRows.map((r) => [r.player_tag, r.name]));
  for (const e of ledger)
    if (e.event_type === "member_left" && e.payload && !e.payload.name)
      e.payload = {
        ...e.payload,
        name: nameOf.get(e.payload.player_tag) ?? null,
      };
  const joined = [];
  const left = [];
  const roleChanges = [];
  const resolved = [];
  for (const e of ledger) {
    const p = e.payload ?? {};
    const at = iso(e.occurred_at ?? e.window_end);
    if (e.event_type === "member_joined")
      joined.push({
        tag: p.player_tag,
        name: p.name ?? null,
        role: p.role ?? null,
        at,
      });
    else if (e.event_type === "member_left")
      left.push({
        tag: p.player_tag,
        name: p.name ?? null,
        role: p.role_at_departure ?? null,
        at,
      });
    else if (e.event_type === "role_changed")
      roleChanges.push({
        tag: p.player_tag,
        name: p.name ?? null,
        from: p.role_before ?? null,
        to: p.role_after ?? null,
        direction: p.direction ?? null,
        at,
      });
    else if (e.event_type === "week_resolved")
      resolved.push({
        season_id: p.season_id,
        week: (p.section_index ?? 0) + 1,
        is_colosseum: Boolean(p.is_colosseum),
        finished_at: at,
        fame: p.fame ?? null,
        rank: p.rank ?? null,
        trophy_change: p.trophy_change ?? null,
      });
  }
  const bounced = joined.filter((j) =>
    left.some((l) => l.tag === j.tag),
  ).length;
  // A resolved week's members as the race recorded them (#375): each
  // member's decks used and points for the WEEK (war facts are weekly
  // aggregates; points are the race's per-member points, not fame).
  const weekKey = (x) => `${x?.season_id}|${x?.section_index}`;
  const resolvedWeeks = ledger.filter(
    (e) => e.event_type === "week_resolved" && e.payload,
  );
  const weekMembers = new Map();
  if (resolvedWeeks.length) {
    const { rows: wm } = await timed(perf, "clan.week_members", () =>
      db.query(
        `select wp.season_id, wp.section_index, wp.player_tag, p.name,
                wp.decks_used, wp.points
           from war_participation wp
           join player p on p.player_tag = wp.player_tag
           join unnest($2::int[], $3::int[]) as w(season_id, section_index)
             on w.season_id = wp.season_id and w.section_index = wp.section_index
          where wp.clan_tag = $1
          order by wp.points desc, wp.decks_used desc, p.name nulls last, wp.player_tag`,
        [
          tag,
          resolvedWeeks.map((e) => e.payload.season_id),
          resolvedWeeks.map((e) => e.payload.section_index),
        ],
      ),
    );
    for (const r of wm) {
      const k = weekKey(r);
      if (!weekMembers.has(k)) weekMembers.set(k, []);
      weekMembers.get(k).push({
        player_tag: r.player_tag,
        name: r.name,
        decks_used: r.decks_used,
        points: r.points,
      });
    }
  }

  // War: the week the window ENDS in (Gym #166: a past window had
  // served the current week's race under the past day's label), or the
  // latest recorded week before it; the period from the calendar.
  let war = null;
  const p = await periodAt(db, toMs);
  const { rows: wk } = await db.query(
    `select season_id, section_index, is_colosseum, finished_observed_at, closed_at
       from war_week where clan_tag = $1
        and ($2::int is null or (season_id, section_index) <= ($2::int, $3::int))
      order by season_id desc, section_index desc limit 1`,
    [tag, p?.warSeasonId ?? null, p?.sectionIndex ?? null],
  );
  const sameWeek =
    p &&
    wk[0] &&
    wk[0].season_id === p.warSeasonId &&
    wk[0].section_index === p.sectionIndex;
  if (wk[0]) {
    const { rows: ours } = await db.query(
      `select fame, rank, trophy_change, finish_time from war_week_clan
        where clan_tag = $1 and participant_clan_tag = $1
          and season_id = $2 and section_index = $3`,
      [tag, wk[0].season_id, wk[0].section_index],
    );
    const { rows: standing } = await db.query(
      `select count(*)::int + 1 as place from war_week_clan
        where clan_tag = $1 and season_id = $2 and section_index = $3
          and participant_clan_tag <> $1 and fame > $4`,
      [tag, wk[0].season_id, wk[0].section_index, ours[0]?.fame ?? 0],
    );
    // A window that ends before the week's race closed reads the race as
    // it stood at `to` (Gym #213: 09-12..09-15 served the week's final
    // 10,146 and a finish 5 days after `to`, where the clan stood at
    // 3,435): the banked fame and place at the last war day closed by
    // then, and no finish.
    const finishedAt = finishInstant(ours[0]?.finish_time);
    // The finish instant decides when the record has one; otherwise the
    // API's own close stamp (war_week.closed_at, exact), and only then
    // when the log was seen closing, which can lag the close by a day
    // (the gate's 213.3: finished 09:38, seen the next day).
    const closedMs = finishedAt
      ? Date.parse(finishedAt)
      : (wk[0].closed_at?.getTime() ?? null);
    const closedAfterTo =
      closedMs !== null
        ? closedMs > toMs
        : Boolean(
            wk[0].finished_observed_at &&
            wk[0].finished_observed_at.getTime() > toMs &&
            toMs < Date.now() - 3_600_000,
          );
    let asOf = null;
    if (closedAfterTo) {
      const { rows: day } = await db.query(
        `select l.progress_start, l.progress_earned, l.progress_from_defenses,
                l.progress_end, l.end_of_day_rank
           from war_period_log l
           join war_period wp on wp.war_season_id = l.season_id and wp.period_index = l.period_index
          where l.clan_tag = $1 and l.participant_clan_tag = $1
            and l.season_id = $2 and l.section_index = $3
            and wp.ends_at < ${ts(toMs + 1)}
          order by l.period_index desc limit 1`,
        [tag, wk[0].season_id, wk[0].section_index],
      );
      const r = day[0];
      const parts = r
        ? [r.progress_start, r.progress_earned, r.progress_from_defenses]
        : [];
      // No day closed by `to` in the record (a Colosseum week has no boat
      // log, or the first war day was still open): unknown, never 0 (Gym
      // #249: the Colosseum read 0 against a final of 38,700).
      asOf = {
        fame: !r
          ? null
          : parts.every(Number.isInteger) &&
              r.progress_end === 10000 &&
              parts.reduce((a, b) => a + b, 0) > 10000
            ? parts.reduce((a, b) => a + b, 0)
            : r.progress_end,
        place:
          r && Number.isInteger(r.end_of_day_rank) && r.end_of_day_rank >= 0
            ? r.end_of_day_rank + 1
            : null,
      };
    }
    // The day is the calendar's at the window's end, always; the race's
    // facts are that week's record, and null when the record holds no
    // race for it - never another week's under this day's label (#166).
    war = {
      season_id: sameWeek || !p ? wk[0].season_id : p.warSeasonId,
      week: (sameWeek || !p ? wk[0].section_index : p.sectionIndex) + 1,
      is_colosseum: sameWeek || !p ? wk[0].is_colosseum : null,
      day_kind: null,
      war_day: null,
      fame: !(sameWeek || !p)
        ? null
        : asOf
          ? asOf.fame
          : (ours[0]?.fame ?? null),
      place_of_five: !(sameWeek || !p)
        ? null
        : asOf
          ? asOf.place
          : (standing[0]?.place ?? null),
      race_finished_at: sameWeek || !p ? (asOf ? null : finishedAt) : null,
      ...(asOf ? { as_of_window_end: true } : {}),
      decks: null,
      resolved,
    };
    if (p) {
      war.day_kind = p.kind;
      war.war_day = p.warDay ?? null;
      // A training day of the week in progress: no race day has run, so
      // there is no fame or place yet (Gym #266: it read fame 0, place 1
      // of 5, where war_current ranks every clan null).
      // The same until the week's first war day closes (Gym #319: an open
      // war day 1 read "0 fame, place 1 of 5" where every clan is 0 and
      // unranked; a past window in that state already served null).
      if (sameWeek && (!p.warDay || p.warDay === 1) && !finishedAt && !asOf) {
        war.fame = null;
        war.place_of_five = null;
      }
    }
    // One reading of the clock for the gate and the tally's as_of (11.8.0
    // dropped this declaration and left as_of naming it: every war-day
    // timeline threw from 2026-10-15).
    const nowMs = Date.now();
    if (
      warDeckTallyOpen({
        period: p,
        sameWeek,
        finishedAt,
        toMs,
        nowMs,
      })
    ) {
      if (p.warDay) {
        // The game's own counter, as war_current.decks_today reads it
        // (9.1.2, Jamie 2026-09-25): no longer raised to war battles
        // placed on the policy day, which was the per-day attribution
        // the weekly decision retired.
        const { rows: decks } = await db.query(
          `with merged as (
             select wp.player_tag,
                    least(coalesce(t.decks_used_today, 0), 4) as d
               from war_participation wp
               left join war_attendance_day t
                 on t.clan_tag = wp.clan_tag and t.season_id = wp.season_id
                and t.section_index = wp.section_index and t.war_day = $4
                and t.player_tag = wp.player_tag
              where wp.clan_tag = $1 and wp.season_id = $2 and wp.section_index = $3
                and exists (select 1 from clan_membership cm
                             where cm.clan_tag = wp.clan_tag and cm.player_tag = wp.player_tag
                               and cm.left_observed_at is null))
           select count(*) filter (where d = 0)::int as untouched,
                  count(*) filter (where d between 1 and 3)::int as partial,
                  count(*) filter (where d = 4)::int as finished,
                  count(*)::int as participants
             from merged`,
          [tag, wk[0].season_id, wk[0].section_index, p.warDay],
        );
        if (decks[0].participants > 0)
          war.decks = { as_of: iso(Math.min(toMs, nowMs)), ...decks[0] };
      }
    }
  }

  // Presence: rung crossings inside the window, returns, never recorded.
  const { rows: members } = await timed(perf, "clan.members", () =>
    db.query(
      `with membership as materialized (
         select player_tag, role, joined_observed_at, left_observed_at
           from clan_membership
          where clan_tag = $1 and joined_observed_at < ${ts(toMs + 1)})
       select distinct on (cm.player_tag) cm.player_tag, p.name, cm.role,
            (select jsonb_agg(jsonb_build_object('from', m.joined_observed_at, 'to', m.left_observed_at, 'role', m.role))
               from membership m where m.player_tag = cm.player_tag) as membership,
            (select max(bp.battle_time) from battle_participant bp
              where bp.player_tag = cm.player_tag and bp.battle_time < ${ts(toMs + 1)}) as last_battle,
            ${daysSincePollSql("cm.player_tag", ts(toMs), ts(toMs + 1))}
              as days_since_poll
       from membership cm
       join player p on p.player_tag = cm.player_tag
       order by cm.player_tag, cm.joined_observed_at desc`,
      [tag],
    ),
  );
  // Quiet and never-recorded summaries use membership at the window's end.
  // Moments use their own time; keep older tenures too, because a return
  // played before `from` may only be learned inside this window.
  const tenureAt = (m, at) =>
    m.membership.find(
      (period) =>
        Date.parse(period.from) <= at &&
        (period.to === null || Date.parse(period.to) > at),
    );
  const memberAt = (m, at) => Boolean(tenureAt(m, at));
  const quietCrossed = [];
  let neverRecorded = 0;
  for (const m of members) {
    if (!memberAt(m, toMs)) continue;
    if (!m.last_battle) {
      neverRecorded += 1;
      continue;
    }
    const last = m.last_battle.getTime();
    const rung = QUIET_RUNGS_DAYS.filter(
      (r) => (toMs - last) / DAY_MS >= r && (fromMs - last) / DAY_MS < r,
    ).pop();
    if (
      rung !== undefined &&
      (m.days_since_poll === null || m.days_since_poll < rung)
    )
      quietCrossed.push({
        tag: m.player_tag,
        name: m.name,
        role: m.role,
        days_quiet: Math.floor((toMs - last) / DAY_MS),
        days_since_poll: m.days_since_poll,
        rung,
        at: iso(last + rung * DAY_MS),
      });
  }
  quietCrossed.sort((a, b) => b.days_quiet - a.days_quiet);
  // Every crossing the window holds, for the items (Gym #247): from each
  // member's battle gaps, not the last battle as of `to`, so a member who
  // crossed five quiet days and then played again, or crossed ten, keeps
  // the crossing the window saw. The entry's quiet_crossed stays the
  // window-end state.
  const crossings = [];
  const returns = [];
  if (comprehensive && members.length) {
    const maxRung = QUIET_RUNGS_DAYS.at(-1);
    const { rows: times } = await timed(perf, "clan.quiet_gaps", () =>
      db.query(
        // Per member, on each one's (player_tag, battle_time) index
        // (perTag's form): a player_tag = any($1) batch is never planned
        // on this database again (2026-11-12).
        `select * from (
           select m.tag as player_tag, g.battle_time, g.learned_at
             from unnest($1::text[]) as m(tag)
             cross join lateral (
               select bp.battle_time,
                      (select b.created_at from battle b where b.battle_id = bp.battle_id) as learned_at
                 from battle_participant bp
                where bp.player_tag = m.tag
                  and bp.battle_time > ${ts(fromMs - maxRung * DAY_MS)}
                  and bp.battle_time < ${ts(toMs + 1)}
               offset 0) g
           union all
           -- Each member's last battle before that, so a return after a
           -- longer absence has the gap's start.
           select m.tag, lb.battle_time, null
             from unnest($1::text[]) as m(tag)
             join lateral (
               select bp.battle_time from battle_participant bp
                where bp.player_tag = m.tag
                  and bp.battle_time <= ${ts(fromMs - maxRung * DAY_MS)}
                order by bp.battle_time desc limit 1) lb on true
         ) t order by player_tag, battle_time`,
        [members.map((m) => m.player_tag)],
      ),
    );
    const byTag = new Map();
    const learnedAt = new Map();
    for (const r of times) {
      if (!byTag.has(r.player_tag)) byTag.set(r.player_tag, []);
      byTag.get(r.player_tag).push(r.battle_time.getTime());
      learnedAt.set(
        `${r.player_tag}|${r.battle_time.getTime()}`,
        r.learned_at?.getTime() ?? null,
      );
    }
    for (const m of members) {
      const t = byTag.get(m.player_tag) ?? [];
      // Gaps start at each battle; the last one runs to `to`.
      for (let i = 0; i < t.length; i += 1) {
        const start = t[i];
        const end = i + 1 < t.length ? t[i + 1] : toMs;
        const open = i + 1 === t.length;
        // A return is the battle that closes a long gap, observed when
        // the record learned it (Gym #272: a return whose absence began
        // inside the window was missed).
        const learnedMs = open
          ? null
          : occurred
            ? end
            : learnedAt.get(`${m.player_tag}|${end}`);
        // Never from a late capture (timelyOf): the gap before a log read
        // late may be battles the record never saw.
        const closedLate =
          !open &&
          (learnedAt.get(`${m.player_tag}|${end}`) ?? end) - end >= DAY_MS;
        if (
          !open &&
          !closedLate &&
          memberAt(m, end) &&
          end - start >= RETURN_AFTER_DAYS * DAY_MS &&
          (learnedMs ?? end) > fromMs &&
          (learnedMs ?? end) <= toMs
        )
          returns.push({
            tag: m.player_tag,
            name: m.name,
            after_days: Math.floor((end - start) / DAY_MS),
            at: iso(end),
            observed_at: iso(learnedMs ?? end),
            learned_at: iso(learnedAt.get(`${m.player_tag}|${end}`) ?? end),
          });
        for (const rung of QUIET_RUNGS_DAYS) {
          const atMs = start + rung * DAY_MS;
          // (from, to]: an open gap ends AT `to`, so a crossing there is
          // in this window (Gym #318: it was in neither window and paging
          // lost it); a closed gap ends at the battle that ended it.
          if (
            !memberAt(m, atMs) ||
            atMs <= fromMs ||
            atMs > toMs ||
            (open ? atMs > end : atMs >= end)
          )
            continue;
          // Never while the silence is ours (the gap still open and the
          // record not polling the member).
          // days_since_poll is today's, so it speaks only for a window
          // ending near now (a past window's crossings are the record's:
          // the older-items read lost two, Gym #274).
          if (
            open &&
            toMs >= Date.now() - DAY_MS &&
            m.days_since_poll !== null &&
            m.days_since_poll >= rung
          )
            continue;
          crossings.push({
            tag: m.player_tag,
            name: m.name,
            role: tenureAt(m, atMs).role,
            rung,
            // The member's poll lag rides along, as on every crossing (#163).
            days_since_poll: m.days_since_poll,
            at: iso(atMs),
          });
        }
      }
    }
  }
  const memberName = new Map(members.map((m) => [m.player_tag, m.name]));
  // Strongest crossing first: the highest rung index, then trophies moved.
  const strength = (sess) =>
    Math.max(
      ...sess.crossed.map((label) => {
        const [key, rung] = label.split(">=");
        return SESSION_RUNGS[key].indexOf(Number(rung));
      }),
    );
  standoutSessions.sort(
    (a, b) =>
      strength(b) - strength(a) ||
      Math.abs(b.trophy_net) - Math.abs(a.trophy_net),
  );
  const sessionStandouts = standoutSessions.map((sess) => ({
    tag: sess.player_tag,
    name: memberName.get(sess.player_tag) ?? null,
    ...sessionFacts(sess),
    crossed: sess.crossed,
    crossings: sess.crossings,
  }));
  // Returns come from the battle gaps below (Gym #272), which also see
  // a return whose absence began inside the window.
  // Standouts, bounded and named.
  const { rows: most } = !anyLearned
    ? { rows: [] }
    : await timed(perf, "clan.most", () =>
        db.query(
          clanMostQuery({
            tag,
            fromMs,
            toMs,
            basis,
            earlier: learnedEarlier,
          }),
        ),
      );
  // Member moments from the ledger: named, bounded.
  const { rows: momentRows } = await timed(perf, "clan.moments", () =>
    db.query(
      `select ${PLAYER_EVENT_COLUMNS.replaceAll(/(^|, )/g, "$1pe.")}, p.name
       from player_event pe
       join clan_membership cm on cm.player_tag = pe.player_tag
        and cm.clan_tag = $1 and cm.left_observed_at is null
       join player p on p.player_tag = pe.player_tag
      where pe.event_type = any($2::text[])
        and ${ledgerWindowSql("pe", fromMs, toMs, basis)}
      order by pe.event_id`,
      [tag, CLAN_MEMBER_MOMENT_KINDS],
    ),
  );
  // The same moment written twice in the ledger is one moment in the
  // entry too, as in the items (Gym #250: "Azure Beaver -> Master 2"
  // twice in the standouts and the summary while the items said it once).
  const moments = (await hydratePlayerEvents(db, momentRows))
    .filter((m) => ledgerInWindow(m, fromMs, toMs, basis))
    .filter(
      ((seen) => (m) => {
        const key = `${m.player_tag}|${m.event_type}|${JSON.stringify(m.payload ?? null)}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })(new Set()),
    );
  const arenaNames = await arenaNamesFor(
    db,
    moments
      .filter((m) => m.event_type === "arena_changed")
      .flatMap((m) => [m.payload.from, m.payload.to]),
  );
  const pick = (kind, map) =>
    moments
      .filter((m) => m.event_type === kind)
      .map((m) => ({ tag: m.player_tag, name: m.name, ...map(m.payload) }));
  const newBests = pick("best_trophies_band", (p) => ({ best: p.best }));
  newBests.sort((x, y) => y.best - x.best);
  const arenaPromotions = pick("arena_changed", (p) => ({
    arena: p.to_name ?? arenaNames.get(p.to) ?? null,
    ...(p.promoted_by
      ? {
          over:
            p.promoted_by.opponent?.name ??
            p.promoted_by.opponent?.player_tag ??
            null,
          score: `${p.promoted_by.crowns}-${p.promoted_by.crowns_against}`,
        }
      : {}),
  }));
  const rankedPromotions = pick("ranked_promotion", (p) => ({
    league: leagueName(p.to),
    ...(p.promoted_by
      ? {
          over:
            p.promoted_by.opponent?.name ??
            p.promoted_by.opponent?.player_tag ??
            null,
          score: `${p.promoted_by.crowns}-${p.promoted_by.crowns_against}`,
        }
      : {}),
  }));
  const collectionSteps = pick("collection_level_step", (p) => ({
    level: p.level,
  }));
  const badgeCounts = new Map();
  for (const m of moments) {
    if (
      m.event_type !== "badge_earned" &&
      m.event_type !== "legendary_badge_earned"
    )
      continue;
    const cur = badgeCounts.get(m.player_tag) ?? {
      tag: m.player_tag,
      name: m.name,
      count: 0,
      names: [],
    };
    cur.count += 1;
    if (cur.names.length < 3) cur.names.push(m.payload.name);
    badgeCounts.set(m.player_tag, cur);
  }
  const badges = [...badgeCounts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, STANDOUT_CAP);

  const { rows: don } = await timed(perf, "clan.donations", () =>
    db.query(
      // The members AT the window's end (Gym #216: a past week summed
      // today's roster, 8,977 where the week's 47 members gave 9,094; the
      // 117 was a member who left three days after the week closed).
      `with m as (select distinct player_tag from clan_membership
                 where clan_tag = $1 and joined_observed_at < ${ts(toMs + 1)}
                   and (left_observed_at is null or left_observed_at > ${ts(toMs)})),
     -- The week's donations are the highest counter value seen in its
     -- game days (Monday 10:00Z on; Jamie, 2026-09-23), not the latest
     -- read, which after the weekly reset is the new week's.
     latest as (select s.player_tag, max(s.donations)::int as donations
                  from player_snapshot_daily s join m on m.player_tag = s.player_tag
                 where s.observed_at < ${ts(toMs + 1)}
                   -- The game week the window ends in, read from its last
                   -- instant before to: a window ending on the Monday 10:00Z
                   -- boundary is the week that just closed (Gym #165).
                   and s.snapshot_date >= date_trunc('week', game_day(${ts(toMs - 1)}))::date
                   and s.snapshot_kind in ('daily', 'pre_reset')
                 group by s.player_tag)
     select coalesce(sum(latest.donations), 0)::int as total,
            count(*)::int as counted,
            -- The top giver named by key: joined, the planner could hash
            -- the whole player table for one name (2026-11-13).
            (select json_build_object('tag', l.player_tag,
                      'name', (select p.name from player p where p.player_tag = l.player_tag),
                      'given', l.donations)
               from latest l
              -- OFFSET 0 keeps the check a probe by key per row: pulled up
              -- into a semi-join, the planner could hash the whole player
              -- table, and which it chose moved with the table's stats
              -- (clan-landing-budget flaked on it, 2026-11-13).
              where exists (select 1 from player p
                             where p.player_tag = l.player_tag offset 0)
              order by l.donations desc nulls last limit 1) as leader
       from latest`,
      [tag],
    ),
  );

  // Battles PLAYED in the window that the record learned only after it
  // (a history backfill, a late poll): activity counts what the window
  // learned, so a backfilled week read "0 battles by 0 of 48 members"
  // where clans_standings, which counts by play time, had 3,547 (Gym #248).
  const { rows: laterRows } =
    comprehensive && !occurred && lateCounts
      ? await timed(perf, "clan.learned_later", () =>
          db.query(
            `select count(distinct b.battle_id)::int as n
             from battle_participant bp join battle b on b.battle_id = bp.battle_id
            where bp.clan_tag = $1
              and bp.battle_time >= ${ts(fromMs + 1)} and bp.battle_time < ${ts(toMs + 1)}
              and b.created_at >= ${ts(toMs + 1)}`,
            [tag],
          ),
        )
      : { rows: [] };
  const learnedLater = lateCounts ? (laterRows[0]?.n ?? 0) : null;
  const entry = {
    kind: "clan_activity",
    subject_tag: tag,
    name,
    scope,
    window: { from: iso(fromMs), to: iso(toMs) },
    summary: null,
    activity: comprehensive
      ? {
          battles: distinctBattles.size,
          members_active: byPlayer.size,
          members_total: sizeTo,
          sessions: sessionsTotal,
          by_mode: byMode,
          late_captures: lateCounts || occurred ? lateCount : null,
          played_here_learned_later: learnedLater,
          // Counted above because the record learned them here, though
          // they were played before the window opened (Gym #259: 39
          // battles said, 33 played in the window), late captures too.
          learned_here_played_before: memberBattles.filter(
            (r) => r.battle_time.getTime() <= fromMs,
          ).length,
          // What the counts select by: battles the record learned in the
          // window, or battles played in it (an occurred read).
          basis: occurred ? "played" : "recorded",
        }
      : {
          battles: null,
          members_active: null,
          members_total: sizeTo,
          sessions: null,
          by_mode: null,
          late_captures: null,
          basis:
            "activity scope records roster and war only; member battles are not recorded for this clan",
        },
    // Newest first, like the timeline they sit beside (Jamie,
    // 2026-09-23): the ledger reads oldest first, and a busy week keeps
    // its latest twenty.
    roster: {
      joined: capList([...joined].reverse()),
      left: capList([...left].reverse()),
      role_changes: capList([...roleChanges].reverse()),
      bounced,
      size: { from: sizeFrom, to: sizeTo },
    },
    war,
    presence: comprehensive
      ? {
          quiet_crossed: capList(quietCrossed.map(({ at: _at, ...r }) => r)),
          // Every return the window's battle gaps hold, as the items say
          // (Gym #272: a return whose absence began inside the window was
          // missing from the entry). Newest first.
          returned: capList(
            [...returns]
              .sort((a, b) => b.at.localeCompare(a.at))
              .map((r) => ({
                tag: r.tag,
                name: r.name,
                after_days: r.after_days,
              })),
          ),
          never_recorded: neverRecorded,
          rungs_days: QUIET_RUNGS_DAYS,
        }
      : {
          quiet_crossed: null,
          returned: null,
          never_recorded: null,
          rungs_days: QUIET_RUNGS_DAYS,
          basis:
            "activity scope: no member battle record to judge presence from",
        },
    standouts: comprehensive
      ? {
          most_battles: most.map((r) => ({
            tag: r.player_tag,
            name: r.name,
            battles: r.battles,
          })),
          new_bests: capList(newBests, STANDOUT_CAP),
          arena_promotions: capList(arenaPromotions, STANDOUT_CAP),
          ranked_promotions: capList(rankedPromotions, STANDOUT_CAP),
          collection_levels: capList(collectionSteps, STANDOUT_CAP),
          badges,
          sessions: capList(sessionStandouts, STANDOUT_CAP),
          session_rungs: SESSION_RUNGS,
        }
      : null,
    donations: {
      week_total: don[0]?.total ?? 0,
      members_counted: don[0]?.counted ?? 0,
      leader: don[0]?.leader ?? null,
      as_of: iso(toMs),
    },
  };
  entry.summary = summarizeClan(entry, timezone);

  // Timeline items for this clan: the ledger, member moments (bounded),
  // and the derived presence moments.
  const items = [];
  const clanSubject = { tag, kind: "clan", name };
  const subject = {
    subject_tag: tag,
    subject_name: name,
    subjects: [clanSubject],
  };
  // A story about a member names the member first, then the clan.
  const aboutMember = (playerTag, playerName) =>
    playerTag
      ? [
          { tag: playerTag, kind: "player", name: playerName ?? null },
          clanSubject,
        ]
      : [clanSubject];
  const clanLedgerRows = ledger.filter((e) =>
    CLAN_LEDGER_KINDS.includes(e.event_type),
  );
  const { rows: memberRows } = await timed(perf, "clan.badges", () =>
    tellBadges(
      db,
      moments.filter(
        (m) => m.event_type !== "badge_earned" || badgeItemWorthy(m),
      ),
      toMs,
    ),
  );
  const clanFirstIds = await timed(perf, "clan.story_ids", () =>
    firstEventIds(db, "clan_event", clanLedgerRows),
  );
  const memberFirstIds = await timed(perf, "clan.story_ids", () =>
    firstEventIds(db, "player_event", memberRows),
  );
  // Every sitting this read tells, anchored in one statement: the member
  // read's sessions, then the standouts (revision at the last rung this
  // window learned, so a new rung is the same story grown).
  const anchored = await timed(perf, "clan.sittings", () =>
    sittingAnchors(db, [
      ...memberSessions.map((s) => ({
        player_tag: memberTag,
        startMs: Date.parse(s.started_at),
        upToMs: Date.parse(s.ended_at),
      })),
      // Through the sitting's last battle, as its facts are (#375: the
      // facts said 24 battles and the evidence 20, cut at the crossing).
      ...standoutSessions.map((s) => ({
        player_tag: s.player_tag,
        startMs: Date.parse(s.started_at),
        upToMs: Date.parse(s.ended_at),
      })),
    ]),
  );
  const memberAnchored = anchored.slice(0, memberSessions.length);
  const standoutAnchored = anchored.slice(memberSessions.length);
  const standoutDetails = await timed(perf, "clan.sitting_details", () =>
    sittingDetails(
      db,
      standoutSessions.map((s) => ({
        player_tag: s.player_tag,
        startMs: Date.parse(s.started_at),
        endMs: Date.parse(s.ended_at),
      })),
    ),
  );
  for (const e of clanLedgerRows) {
    const warKind =
      e.event_type === "race_finished" ||
      e.event_type === "week_resolved" ||
      e.event_type === "bracket_observed";
    items.push({
      ...subject,
      subjects: warKind
        ? [clanSubject]
        : aboutMember(e.payload?.player_tag, e.payload?.name),
      at: iso(e.occurred_at ?? e.window_end),
      kind:
        e.event_type === "role_changed" ? "member_role_changed" : e.event_type,
      section: warKind ? "war" : "roster",
      facts:
        e.event_type === "week_resolved"
          ? { ...e.payload, members: weekMembers.get(weekKey(e.payload)) ?? [] }
          : e.payload,
      [STORY]: ledgerStory("clan_event", clanFirstIds, e),
      ...(stored ? { [SUPERSET]: { window_end: iso(e.window_end) } } : {}),
    });
  }
  const memberDeck = await switchDecks(db, memberRows);
  const memberItems = memberRows.map((m) => ({
    ...subject,
    ...memberDeck(m),
    subjects: aboutMember(m.player_tag, m.name),
    at: iso(m.occurred_at ?? m.window_end),
    observed_at: iso(m.evidence_observed_at ?? m.window_end),
    kind: m.event_type,
    section: "standouts",
    facts: {
      player_tag: m.player_tag,
      name: m.name,
      ...(m[BADGE_GROUP]
        ? badgeStoryFacts(m)
        : decorate(m.event_type, m.payload, arenaNames)),
    },
    [STORY]: momentStory(memberFirstIds, m),
    ...crossingEvidence(m, memberFirstIds.get(String(m.event_id))),
  }));
  // Newest first before the cap (Jamie, 2026-09-23: the timeline is a
  // stream of what is new), so what a busy window drops is the oldest,
  // counted in `more`. Moments at one instant go by story id
  // (2026-11-26), so the cut is the same from stored rows
  // (clanWindowItems).
  memberItems.sort(memberMomentOrder);
  const momentCap = stored ? Infinity : MEMBER_MOMENTS_CAP;
  items.push(...memberItems.slice(0, momentCap));
  // A standout session is an item at the instant of the first rung this
  // window learned, observed when the record learned that battle. Every
  // standout is an item (Gym #164: five were served and the rest dropped
  // with has_more false); the timeline's own cap and cursor bound them.
  for (const [i, sess] of memberSessions.entries())
    items.push({
      ...subject,
      // The member is who played it; the item stays on the clan's
      // timeline (Gym #265: the text named the clan as the player).
      subjects: aboutMember(memberTag, memberName.get(memberTag)),
      at: sess.started_at,
      observed_at: sess.learned_at ?? sess.started_at,
      kind: "battle_session",
      section: "battles",
      facts: {
        player_tag: memberTag,
        name: memberName.get(memberTag) ?? null,
        ...sessionFacts(sess),
      },
      [SPARK]: sess.spark,
      ...deckOf(sess),
      [STORY]: sittingStory(memberTag, memberAnchored[i], sess.started_at),
      ...sessionEvidence(
        memberTag,
        memberAnchored[i],
        sess.ended_at,
        sess.open,
      ),
    });
  for (const [i, sess] of standoutSessions.entries())
    items.push({
      ...subject,
      subjects: aboutMember(sess.player_tag, memberName.get(sess.player_tag)),
      // The sitting's start, as its battle_session says it (one story,
      // one instant); each rung's own battle is in crossings[].at.
      // The standout's moment is the battle that crossed its rung (each
      // rung's own is in crossings[]); the sitting's span is in facts.
      at: iso(sess.newly[0].at),
      observed_at: iso(Math.max(...sess.newly.map((n) => n.learnedAt))),
      kind: "session_standout",
      section: "standouts",
      facts: {
        player_tag: sess.player_tag,
        name: memberName.get(sess.player_tag) ?? null,
        ...sessionFacts(sess),
        crossed: sess.crossed,
        newly: sess.newly.map((n) => n.label),
        // Each rung with the value that crossed it, when and by which
        // battle (#373).
        crossings: sess.crossings,
        ...standoutDetails[i],
      },
      [SPARK]: sess.spark,
      ...deckOf(sess),
      ...(stored ? { [SUPERSET]: { crossings: sess.every } } : {}),
      [STORY]: sittingStory(
        sess.player_tag,
        standoutAnchored[i],
        sess.started_at,
      ),
      ...sessionEvidence(
        sess.player_tag,
        standoutAnchored[i],
        sess.ended_at,
        sess.open,
      ),
    });
  if (comprehensive) {
    for (const q of crossings)
      items.push({
        ...subject,
        subjects: aboutMember(q.tag, q.name),
        at: q.at,
        kind: "quiet_crossed",
        section: "presence",
        facts: {
          player_tag: q.tag,
          name: q.name,
          role: q.role,
          rung: q.rung,
          // At the crossing, as the player item (Gym #119).
          days_quiet: q.rung,
          days_since_poll: q.days_since_poll,
        },
        [STORY]: moment("quiet_crossed", q.tag, q.rung, q.at),
      });
    for (const r of returns)
      items.push({
        ...subject,
        subjects: aboutMember(r.tag, r.name),
        at: r.at,
        observed_at: r.observed_at,
        kind: "returned",
        section: "presence",
        facts: {
          player_tag: r.tag,
          name: r.name,
          after_days: r.after_days,
        },
        [STORY]: moment("returned", r.tag, r.at),
        ...(stored ? { [SUPERSET]: { learned_at: r.learned_at } } : {}),
      });
  }
  return {
    entry,
    items,
    more: Math.max(0, memberItems.length - momentCap),
    dropped: memberItems.slice(momentCap),
  };
}
