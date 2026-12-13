import { ts, DAY_MS, PLAYER_MOMENT_KINDS } from "./sources.mjs";
import {
  PLAYER_EVENT_COLUMNS,
  hydratePlayerEvents,
  CLAN_EVENT_COLUMNS,
  hydrateClanEvents,
} from "@elixir-mcp/record/event-payloads";
import {
  OWN_BATTLE_SQL,
  SITTING_WALK_STEPS,
  sittingAnchors,
} from "./evidence.mjs";
import { startsSession, SESSION_GAP_MS } from "@elixir-mcp/record/sessions";
import { MIN_MS, firstEventIds, badgeItemWorthy } from "./identity.mjs";
import {
  snapshotSql,
  eventTitles,
  recordedPartners,
  sessionsOf,
} from "./sessions.mjs";
import { modeGroupOf } from "@elixir-mcp/contracts";
import { deckIdentities } from "./deck-identity.mjs";
import { daysSincePollSql } from "@elixir-mcp/record/read-facts";

/**
 * A window's basis (#373): `observed` selects what the record LEARNED in
 * (from, to], which is what a poller holding a pointer needs; `occurred`
 * selects what HAPPENED in it, as the record knows it now, which is what
 * "what happened on Saturday" means. A ledger row is observed at its
 * evidence or window end and happened at its occurred_at (or window end);
 * a row cannot be observed before it happened, so the observed column's
 * lower bound keeps an occurred read on its index.
 */
const OBSERVED_COL = (a) =>
  `coalesce(${a}evidence_observed_at, ${a}window_end)`;
const OCCURRED_COL = (a) => `coalesce(${a}occurred_at, ${a}window_end)`;
export function ledgerWindowSql(
  alias,
  fromMs,
  toMs,
  basis,
  observedCol = OBSERVED_COL,
) {
  const a = alias ? `${alias}.` : "";
  const observed = observedCol(a);
  if (basis === "occurred")
    return `${observed} >= ${ts(fromMs + 1)} and ${OCCURRED_COL(a)} >= ${ts(fromMs + 1)} and ${OCCURRED_COL(a)} < ${ts(toMs + 1)}`;
  return `${observed} >= ${ts(fromMs + 1)} and ${observed} < ${ts(toMs + 1)}`;
}
export const ledgerInWindow = (r, fromMs, toMs, basis) => {
  const t = new Date(
    basis === "occurred"
      ? (r.occurred_at ?? r.window_end)
      : (r.evidence_observed_at ?? r.window_end),
  ).getTime();
  return t > fromMs && t <= toMs;
};

/** The player's ledger rows a window selects (`tagSql` names the player). */
const playerLedgerSql = (tagSql, fromMs, toMs, basis) =>
  `select ${PLAYER_EVENT_COLUMNS}
     from player_event
    where player_tag = ${tagSql} and ${ledgerWindowSql("", fromMs, toMs, basis)}
    order by event_id`;

export async function playerLedger(db, tag, fromMs, toMs, basis) {
  const { rows } = await db.query(playerLedgerSql("$1", fromMs, toMs, basis), [
    tag,
  ]);
  return (await hydratePlayerEvents(db, rows)).filter((r) =>
    ledgerInWindow(r, fromMs, toMs, basis),
  );
}

/**
 * A player's battles as a window selects them, each told at its played
 * time however late the record learned it (Jamie, 2026-11-23: "I don't
 * know that we should ever delete a battle just because it was late",
 * "as long as the timestamps are honored"). Played in the window
 * (occurred), off the player-time index; or learned in it (observed): the
 * ones played since a day before `from` off the same index, and the
 * earlier ones, which can only be late captures (learned a day or more
 * after play), off the created_at index (`earlier`). A window selects by
 * the battle's own times, never its distance from `from` (Gym #211: a
 * backfilled session was a standout in a wide window and absent in a
 * narrow one). A boat DEFENSE is not the member's battle (Jamie
 * 2026-09-24; 0171): an enemy attacked their boat and their defense deck
 * answered, so it never counts here.
 */
const PLAYER_BATTLE_COLUMNS = `b.battle_id, b.type, b.event_tag, b.game_mode_name, b.battle_time, b.created_at, bp.outcome, bp.crowns,
            o.crowns_against, o.mates, o.foes, b.league_number, b.deck_selection,
            bp.trophy_change, bp.starting_trophies, bp.clan_tag, bp.deck_hash`;
/** The other participants by key (2026-11-16): the opposing crowns, and
 *  who stood on each side, one probe a battle. */
const OTHERS_SQL = `cross join lateral (
         select max(o.crowns) filter (where o.side <> bp.side) as crowns_against,
                coalesce(array_agg(o.player_tag order by o.player_tag)
                  filter (where o.side = bp.side and o.player_tag <> bp.player_tag), '{}') as mates,
                coalesce(array_agg(o.player_tag order by o.player_tag)
                  filter (where o.side <> bp.side), '{}') as foes
           from battle_participant o where o.battle_id = bp.battle_id) o`;
/** The battles statements playerBattles reads, for one player: `tagSql`
 *  names it (`$1`, or a batch's lateral column, `t.tag`). `wide` is the
 *  player's battles since a day before `from`: on the observed basis every
 *  one the record knew by the window's end, learned in the window or not,
 *  so a sitting that window selects is told whole (Codex on #1223);
 *  learnedIn says which the window learned. `earlier` is null for an
 *  occurred window. */
function playerBattlesSql(tagSql, fromMs, toMs, basis) {
  const occurred = basis === "occurred";
  const learned = `b.created_at >= ${ts(fromMs + 1)} and b.created_at < ${ts(toMs + 1)}`;
  return {
    wide: `select ${PLAYER_BATTLE_COLUMNS}
       from battle_participant bp
       join battle b on b.battle_id = bp.battle_id
       ${OTHERS_SQL}
      where bp.player_tag = ${tagSql}
        and bp.battle_time >= ${ts(fromMs - DAY_MS)} and bp.battle_time < ${ts(toMs + 1)}${
          occurred
            ? ""
            : `
        and b.created_at < ${ts(toMs + 1)}`
        }
        and ${OWN_BATTLE_SQL}
      order by b.battle_time`,
    earlier: occurred
      ? null
      : `select ${PLAYER_BATTLE_COLUMNS}
       from battle b
       join battle_participant bp on bp.battle_id = b.battle_id and bp.player_tag = ${tagSql}
       ${OTHERS_SQL}
      where ${learned}
        and b.battle_time < ${ts(fromMs - DAY_MS)}
        and ${OWN_BATTLE_SQL}
      order by b.battle_time`,
  };
}

/** Whether a battle row was a late capture: learned a day or more after it
 *  was played (a log polled late, a history read). Told at its played
 *  time like any battle; it only decides what is sent as news
 *  (learnedLate), what a return is judged from (timelyOf), and the
 *  late_captures counts. */
export const isLateRow = (b) =>
  b.battle_time.getTime() < b.created_at.getTime() - DAY_MS;

/** Whether an observed window [from, to] learned a battle row: what it
 *  selects and counts (the statements' `created_at >= from + 1ms and
 *  created_at < to + 1ms`). */
const learnedIn = (b, fromMs, toMs) =>
  b.created_at.getTime() > fromMs && b.created_at.getTime() <= toMs;

/**
 * The sittings of one player's fetched battles that an observed window
 * selected (they hold a battle it learned, `selected`) but that the fetch
 * may hold only part of: those begun within a session gap of the fetch's
 * lower edge, a day before `from`, which is every sitting of a late
 * capture played before it. A sitting begun later is whole in the fetch:
 * any battle within a gap of it is past the edge, and the fetch holds
 * every battle past the edge the record knew by the window's end. Each
 * as a {startMs, endMs} span.
 */
export function edgeSittings(rows, selected, edgeMs) {
  const sorted = [...rows].sort(
    (a, b) => a.battle_time.getTime() - b.battle_time.getTime(),
  );
  const out = [];
  let cur = null;
  for (const b of sorted) {
    const t = b.battle_time.getTime();
    if (!cur || startsSession(cur.endMs, t)) {
      cur = { startMs: t, endMs: t, selected: false };
      out.push(cur);
    }
    cur.endMs = t;
    if (selected(b)) cur.selected = true;
  }
  return out
    .filter((c) => c.selected && c.startMs < edgeMs + SESSION_GAP_MS)
    .map(({ startMs, endMs }) => ({ startMs, endMs }));
}

/**
 * The rest of the sittings an observed window selected at its edge
 * (edgeSittings), so each is told with all its battles: the same facts,
 * start, count, id and revision as an occurred read of the whole sitting
 * (Codex on #1223: a sitting begun on time and finished by battles
 * learned two days later was told as its two late games, under the
 * evidence version of all three). Each span walks back from its start and
 * on from its end while the gap stays under the session split, as
 * sittingAnchors walks, bounded at SITTING_WALK_STEPS each way, then reads
 * the player's own battles between: one probe a step on the player's own
 * (player_tag, battle_time) index, for these sittings only. Only battles
 * the record knew by the window's end, as the fetch it completes. `clan`
 * reads a clan's member rows (bp.clan_tag = $5) in its own columns.
 */
function sittingContextSql({ toMs, fromMs, clan = false }) {
  const known = `b.created_at < ${ts(toMs + 1)}`;
  const inClan = clan ? " and bp.clan_tag = $5" : "";
  const step = (dir) => `
         cross join lateral (
           select bp.battle_time
             from battle_participant bp join battle b on b.battle_id = bp.battle_id
            where bp.player_tag = w.p
              and bp.battle_time ${dir === "back" ? "<" : ">"} w.cur
              and bp.battle_time ${dir === "back" ? ">" : "<"} w.cur ${dir === "back" ? "-" : "+"} interval '${SESSION_GAP_MS / MIN_MS} minutes'
              and bp.battle_time < ${ts(toMs + 1)}
              and ${known}${inClan}
              and ${OWN_BATTLE_SQL}
            order by bp.battle_time ${dir === "back" ? "desc" : "asc"} limit 1) nxt
        where w.steps < ${SITTING_WALK_STEPS}`;
  const rows = clan
    ? `select ${CLAN_BATTLE_COLUMNS}, false as learned,
              (bp.battle_time >= ${ts(fromMs)} and bp.battle_time < ${ts(toMs)}) as played
         from battle_participant bp
         ${CLAN_BATTLE_JOINS}
        where bp.player_tag = sp.p${inClan}`
    : `select ${PLAYER_BATTLE_COLUMNS}
         from battle_participant bp
         join battle b on b.battle_id = bp.battle_id
         ${OTHERS_SQL}
        where bp.player_tag = sp.p`;
  return `with recursive s as (
       select t.i, t.p, to_timestamp(t.st / 1000.0) as st, to_timestamp(t.en / 1000.0) as en
         from unnest($1::int[], $2::text[], $3::float8[], $4::float8[]) as t(i, p, st, en)
     ), back as (
       select s.i, s.p, s.st as cur, 0 as steps from s
       union all
       select w.i, w.p, nxt.battle_time, w.steps + 1 from back w${step("back")}
     ), fwd as (
       select s.i, s.p, s.en as cur, 0 as steps from s
       union all
       select w.i, w.p, nxt.battle_time, w.steps + 1 from fwd w${step("fwd")}
     ), sp as (
       select s.i, s.p,
              (select min(cur) from back where back.i = s.i) as lo,
              (select max(cur) from fwd where fwd.i = s.i) as hi
         from s
     )
     select sp.p as batch_tag, x.*
       from sp
       cross join lateral (${rows}
          and bp.battle_time >= sp.lo and bp.battle_time <= sp.hi
          and ${known}
          and ${OWN_BATTLE_SQL}
        offset 0) x
      order by sp.i, x.battle_time`;
}

/** sittingContextSql's rows for `spans` ({p, startMs, endMs}), each
 *  under its player's tag (`batch_tag`). */
export async function sittingContext(
  db,
  spans,
  { fromMs, toMs, clanTag = null },
) {
  if (spans.length === 0) return [];
  const { rows } = await db.query(
    sittingContextSql({ fromMs, toMs, clan: clanTag !== null }),
    [
      spans.map((_, i) => i),
      spans.map((x) => x.p),
      spans.map((x) => x.startMs),
      spans.map((x) => x.endMs),
      ...(clanTag !== null ? [clanTag] : []),
    ],
  );
  return rows;
}

/** `rows` with the battles of `more` it does not hold yet (by battle). */
const withBattles = (rows, more) => {
  const have = new Set(rows.map((r) => r.battle_id));
  const add = [];
  for (const r of more)
    if (!have.has(r.battle_id)) {
      have.add(r.battle_id);
      add.push(r);
    }
  return add.length ? [...rows, ...add] : rows;
};

/** A per-player statement run once for every tag of a batch: each tag's
 *  rows come from the statement its player alone would run, on its
 *  player's own index. OFFSET 0 keeps the lateral a per-tag subquery the
 *  planner cannot flatten into one join over everyone's week: flattened,
 *  `player_tag = any(...)` on the owner's 52 players ran past a 120 s
 *  statement timeout in production (2026-11-12), where 52 single reads
 *  take seconds. */
const perTag = (sql, then = null) =>
  `select t.tag as batch_tag, x.*
     from unnest($1::text[]) with ordinality as t(tag, ord)
     cross join lateral (${sql} offset 0) x
    order by t.ord${then ? `, ${then}` : ""}`;

export async function playerBattles(
  db,
  tag,
  fromMs,
  toMs,
  basis = "observed",
  prefetched = null,
  lateCounts = true,
) {
  // Learned in the window (observed), or played in it (occurred). An
  // occurred read also fetches the day before `from` (`wide`), so a
  // sitting begun before the window is built whole (Codex on #472): its
  // id, totals, decks and evidence are the sitting's, not the window's
  // slice of it; an observed read fetches the same day before, and
  // completes a sitting it selected at that edge (sittingContext), so it
  // tells a sitting whole too. late_captures counts the told battles the
  // record learned a day or more after play; null for a read that serves
  // no entry.
  let wide;
  if (prefetched) wide = prefetched.wide;
  else {
    const sql = playerBattlesSql("$1", fromMs, toMs, basis);
    wide = (await db.query(sql.wide, [tag])).rows;
    if (sql.earlier) {
      wide = [...(await db.query(sql.earlier, [tag])).rows, ...wide];
      // The rest of the sittings selected at the fetch's edge.
      const spans = edgeSittings(
        wide,
        (b) => learnedIn(b, fromMs, toMs),
        fromMs - DAY_MS,
      ).map((x) => ({ p: tag, ...x }));
      wide = withBattles(
        wide,
        (await sittingContext(db, spans, { fromMs, toMs })).map(
          ({ batch_tag: _t, ...r }) => r,
        ),
      );
    }
  }
  const rows = playedOf(wide, fromMs, toMs, basis);
  return {
    rows,
    wide,
    late: lateCounts ? rows.filter(isLateRow).length : null,
  };
}

/** The statements prefetchPlayers runs, each over `$1`, a tag array.
 *  Exported so {explain_timeline} can EXPLAIN what Home runs. */
export function prefetchStatements({ fromMs, toMs, basis = "observed" }) {
  const sql = playerBattlesSql("t.tag", fromMs, toMs, basis);
  return {
    wide: perTag(sql.wide, "x.battle_time"),
    // An observed window's battles played before it (late captures, all
    // of them) are found by when the record learned them, anyone's: per
    // tag, that is the whole window once for every player (263,921
    // buffers for a feed of 56 on a year's record, 2026-11-13, when it was
    // a count). They are read once instead, each battle's participants by
    // key, and kept for the batch's tags; each tag's rows are the ones its
    // own statement gives. The late-capture test is implied by the two
    // bounds; said, it keeps the estimate of the week's learned battles
    // small enough that the plan stays on the created_at index. Null for
    // an occurred window.
    earlier:
      basis === "occurred"
        ? null
        : `with learned as materialized (
             select b.battle_id from battle b
              where b.created_at >= ${ts(fromMs + 1)} and b.created_at < ${ts(toMs + 1)}
                and b.battle_time < b.created_at - interval '1 day'
                and b.battle_time < ${ts(fromMs - DAY_MS)}
           )
           select bp.player_tag as batch_tag, ${PLAYER_BATTLE_COLUMNS}
             from learned l
             cross join lateral (
               select bp.player_tag, bp.side, bp.outcome, bp.crowns, bp.trophy_change,
                      bp.starting_trophies, bp.clan_tag, bp.deck_hash, bp.battle_id
                 from battle_participant bp
                where bp.battle_id = l.battle_id and bp.player_tag = any($1::text[])
                offset 0) bp
             cross join lateral (
               select b.battle_id, b.type, b.event_tag, b.game_mode_name, b.battle_time,
                      b.created_at, b.league_number, b.deck_selection, b.boat_battle_side
                 from battle b where b.battle_id = l.battle_id limit 1) b
             ${OTHERS_SQL}
            where ${OWN_BATTLE_SQL}
            order by bp.player_tag, b.battle_time`,
    snapshot: (atMs) => perTag(snapshotSql("t.tag", atMs)),
  };
}

/**
 * The per-player reads a timeline of many players makes once for all of
 * them (Home's feed, G1 2026-11-12): each player's battles, profile before
 * and after the window, and the names of every deck and
 * event those battles carry. One player read them in seven statements; a
 * feed of fifty paid 350 round trips, about half its time, for the same
 * rows. The statements are playerBattles' and snapshotAt's own, run once per
 * tag inside one statement (perTag), so a batched entry is the entry its
 * player alone would get, read on the same index.
 */
export async function prefetchPlayers(db, tags, { fromMs, toMs, basis }) {
  const sql = prefetchStatements({ fromMs, toMs, basis });
  const battles = new Map(tags.map((t) => [t, { wide: [] }]));
  if (sql.earlier)
    for (const { batch_tag: t, ...row } of (await db.query(sql.earlier, [tags]))
      .rows)
      battles.get(t)?.wide.push(row);
  for (const { batch_tag: t, ...row } of (await db.query(sql.wide, [tags]))
    .rows)
    battles.get(t)?.wide.push(row);
  // The rest of the sittings selected at the fetch's edge, every
  // player's in one statement, as playerBattles reads its own.
  if (sql.earlier) {
    const spans = tags.flatMap((t) =>
      edgeSittings(
        battles.get(t).wide,
        (b) => learnedIn(b, fromMs, toMs),
        fromMs - DAY_MS,
      ).map((x) => ({ p: t, ...x })),
    );
    const more = new Map();
    for (const { batch_tag: t, ...row } of await sittingContext(db, spans, {
      fromMs,
      toMs,
    }))
      more.set(t, [...(more.get(t) ?? []), row]);
    for (const [t, rows] of more) {
      const b = battles.get(t);
      if (b) b.wide = withBattles(b.wide, rows);
    }
  }
  const snapshots = async (atMs) => {
    const { rows } = await db.query(sql.snapshot(atMs), [tags]);
    return new Map(rows.map(({ batch_tag, ...r }) => [batch_tag, r]));
  };
  const before = await snapshots(fromMs);
  const after = await snapshots(toMs);
  const all = [...battles.values()].flatMap((b) => b.wide);
  const hashes = [...new Set(all.map((b) => b.deck_hash).filter(Boolean))];
  const events = [...new Set(all.map((b) => b.event_tag).filter(Boolean))];
  const partnerTags = [
    ...new Set(
      all.flatMap((b) => [
        ...(b.mates ?? []),
        ...(modeGroupOf(b.type, b.event_tag) === "casual"
          ? (b.foes ?? [])
          : []),
      ]),
    ),
  ];
  const named = {
    ids: hashes.length ? await deckIdentities(db, hashes) : new Map(),
    titles: await eventTitles(db, events),
    partners: await recordedPartners(db, partnerTags),
  };
  // The rest of an entry's per-player reads (2026-11-13: about seven
  // statements a player, 400-odd for a full follow list): who the player
  // is, the window's ledger rows and clan moves, the presence reads, and
  // the sittings' anchors and moments' first ids, each read once for
  // every tag. Each per-player statement runs per tag inside one
  // statement (perTag), on its player's own index range; the reads keyed
  // by a row's own id (hydration, first ids, arena names) take every
  // player's rows at once, as they take one player's.
  const groupBy = (rows) => {
    const out = new Map(tags.map((t) => [t, []]));
    for (const { batch_tag: t, ...row } of rows) out.get(t)?.push(row);
    return out;
  };
  const who = groupBy((await db.query(perTag(WHO_SQL("t.tag")), [tags])).rows);
  const raw = groupBy(
    (
      await db.query(
        perTag(playerLedgerSql("t.tag", fromMs, toMs, basis), "x.event_id"),
        [tags],
      )
    ).rows,
  );
  const hydrated = new Set(
    await hydratePlayerEvents(db, [...raw.values()].flat()),
  );
  const ledger = new Map(
    tags.map((t) => [
      t,
      raw
        .get(t)
        .filter(
          (r) => hydrated.has(r) && ledgerInWindow(r, fromMs, toMs, basis),
        ),
    ]),
  );
  const moves = groupBy(
    (
      await db.query(
        perTag(
          clanMovesSql("t.tag", fromMs, toMs),
          "coalesce(x.left_observed_at, x.joined_observed_at)",
        ),
        [tags],
      )
    ).rows,
  );
  const roleRows = groupBy(
    (
      await db.query(
        perTag(roleChangesSql("t.tag", fromMs, toMs, basis), "x.event_id"),
        [tags],
      )
    ).rows,
  );
  const promoted = await playerPromotions(db, [...roleRows.values()].flat());
  const promotedRows = new Set(promoted.rows);
  const warWeeks = groupBy(
    (
      await db.query(
        perTag(warWeeksSql("t.tag", fromMs, toMs, basis), "x.event_id"),
        [tags],
      )
    ).rows,
  );
  const weekForms = groupBy(
    (await db.query(perTag(weekFormsSql("t.tag", fromMs, toMs, basis)), [tags]))
      .rows,
  );
  const played = new Map(
    tags.map((t) => [t, playedOf(battles.get(t).wide, fromMs, toMs, basis)]),
  );
  // A return is judged from the battles learned on time (timelyOf).
  const presence = await presenceBatch(
    db,
    tags,
    new Map([...played].map(([t, rows]) => [t, timelyOf(rows)])),
    toMs,
  );
  const sessions = new Map(
    tags.map((t) => [
      t,
      windowSessions(battles.get(t).wide, played.get(t), toMs),
    ]),
  );
  const sittings = tags.flatMap((t) =>
    sessions.get(t).map((s) => sittingOf(t, s)),
  );
  const anchors = await sittingAnchors(db, sittings);
  const anchorsOf = new Map();
  for (const [i, s] of sittings.entries())
    anchorsOf.set(s.player_tag, [
      ...(anchorsOf.get(s.player_tag) ?? []),
      anchors[i],
    ]);
  const firstIds = await firstEventIds(
    db,
    "player_event",
    [...ledger.values()].flat().filter(momentRow),
  );
  const arenaNames = await arenaNamesFor(
    db,
    tags.flatMap((t) =>
      arenaIdsOf(before.get(t) ?? null, after.get(t) ?? null, ledger.get(t)),
    ),
  );
  return new Map(
    tags.map((t) => [
      t,
      {
        battles: battles.get(t),
        before: before.get(t) ?? null,
        after: after.get(t) ?? null,
        named,
        who: who.get(t),
        ledger: ledger.get(t),
        moves: moves.get(t),
        promotions: {
          rows: roleRows.get(t).filter((r) => promotedRows.has(r)),
          firstIds: promoted.firstIds,
        },
        warWeeks: warWeeks.get(t),
        weekForms: weekForms.get(t),
        presence: presence.get(t),
        anchors: anchorsOf.get(t) ?? [],
        firstIds,
        arenaNames,
      },
    ]),
  );
}

/** Who a player is now: name, clan and role (`tagSql` names the player). */
export const WHO_SQL = (tagSql) =>
  `select p.name, cm.clan_tag, c.name as clan_name, cm.role
     from player p
     left join clan_membership cm
       on cm.player_tag = p.player_tag and cm.left_observed_at is null
     left join clan c on c.clan_tag = cm.clan_tag
    where p.player_tag = ${tagSql}`;

/** The player's clan joins and leaves the window observed. */
export const clanMovesSql = (tagSql, fromMs, toMs) =>
  `select cm.clan_tag, c.name as clan_name, cm.role, cm.baseline,
          cm.joined_observed_at, cm.left_observed_at, joined.occasion_id as join_id, joined.roster_size as joined_size, gone.occasion_id as exit_id
     from clan_membership cm
     left join clan_lifecycle joined on joined.kind='welcome' and joined.clan_tag=cm.clan_tag and joined.player_tag=cm.player_tag and joined.stay_at=cm.joined_observed_at and joined.observed_at=cm.joined_observed_at
     left join clan_lifecycle gone on gone.kind='departure' and gone.clan_tag=cm.clan_tag and gone.player_tag=cm.player_tag and gone.stay_at=cm.joined_observed_at and gone.observed_at=cm.left_observed_at
     left join clan c on c.clan_tag = cm.clan_tag
    where cm.player_tag = ${tagSql}
      and ((cm.joined_observed_at >= ${ts(fromMs + 1)} and cm.joined_observed_at < ${ts(toMs + 1)})
        or (cm.left_observed_at >= ${ts(fromMs + 1)} and cm.left_observed_at < ${ts(toMs + 1)}))
    order by coalesce(cm.left_observed_at, cm.joined_observed_at)`;

/** The player's role changes the window observed (13.10.0), in any clan
 *  they have been in, on the clan ledger's own index: the clan's
 *  role_changed rows about them. Only promotions are told on the
 *  player's timeline (playerPromotions); a demotion stays the clan's. */
export const roleChangesSql = (tagSql, fromMs, toMs, basis) =>
  `select ${CLAN_EVENT_COLUMNS},
          (select c.name from clan c where c.clan_tag = e.clan_tag) as clan_name
     from clan_event e
    where e.clan_tag in (select cm.clan_tag from clan_membership cm
                          where cm.player_tag = ${tagSql})
      and e.event_type = 'role_changed' and e.player_tag = ${tagSql}
      and ${ledgerWindowSql("e", fromMs, toMs, basis, (a) => `${a}window_end`)}
    order by e.event_id`;

/** The player's war weeks the window resolved (13.10.0): each week the
 *  clan's week_resolved row closed, with the player's own decks and
 *  points for the WEEK as the race recorded them (weekly aggregates
 *  only: never a day, never fame). A week with no deck played says
 *  nothing. One row a clan and week, the first resolution's. */
export const warWeeksSql = (tagSql, fromMs, toMs, basis) =>
  `select * from (
     select distinct on (wp.clan_tag, wp.season_id, wp.section_index)
            e.event_id, e.window_end, e.occurred_at,
            wp.clan_tag, c.name as clan_name, wp.season_id, wp.section_index,
            coalesce(w.is_colosseum, false) as is_colosseum,
            wp.decks_used, wp.points
       from war_participation wp
       join clan_event e
         on e.clan_tag = wp.clan_tag and e.event_type = 'week_resolved'
        and e.war_season_id = wp.season_id and e.section_index = wp.section_index
       left join clan c on c.clan_tag = wp.clan_tag
       left join war_week w
         on w.clan_tag = wp.clan_tag and w.season_id = wp.season_id
        and w.section_index = wp.section_index
      where wp.player_tag = ${tagSql} and wp.decks_used > 0
        and ${ledgerWindowSql("e", fromMs, toMs, basis, (a) => `${a}window_end`)}
      order by wp.clan_tag, wp.season_id, wp.section_index, e.event_id) ww
    order by event_id`;

/** A player's stored week_form readings a window selects (0311): observed
 *  when the weekly run wrote them (computed_at), happened at the game
 *  week's end, as a ledger row's window (ledgerWindowSql). One
 *  primary-key read a player, or one for a batch. */
export const weekFormsSql = (tagSql, fromMs, toMs, basis) => {
  const end = "(f.week_start + interval '7 days')";
  const observed = `f.computed_at >= ${ts(fromMs + 1)}`;
  const window =
    basis === "occurred"
      ? `${observed} and ${end} >= ${ts(fromMs + 1)} and ${end} < ${ts(toMs + 1)}`
      : `${observed} and f.computed_at < ${ts(toMs + 1)}`;
  return `select f.* from player_week_form f
    where f.player_tag = ${tagSql} and ${window}
    order by f.week_start`;
};

/** Role-change rows, hydrated, kept to promotions, with their story ids
 *  (the clan's own, so the two copies are one story). */
export async function playerPromotions(db, rows) {
  const promoted = (await hydrateClanEvents(db, rows)).filter(
    (e) => e.payload?.direction === "promoted",
  );
  return {
    rows: promoted,
    firstIds: await firstEventIds(db, "clan_event", promoted),
  };
}

/** The window's battles of the wider fetch (playerBattles' `rows`):
 *  played in it, or learned in it. */
const playedOf = (wide, fromMs, toMs, basis) =>
  basis === "occurred"
    ? wide.filter((r) => r.battle_time.getTime() > fromMs)
    : wide.filter((r) => learnedIn(r, fromMs, toMs));

/** The battles the record learned within a day of play: what a return is
 *  judged by, though every battle is told. A late batch is a log read
 *  after a gap, and the gap before it may be battles Elixir never saw (a
 *  log keeps the last 30 or so), so "back after N days" from it would be
 *  a guess. */
export const timelyOf = (rows) => rows.filter((b) => !isLateRow(b));

/** Whole sittings from the wider fetch, kept when the window holds one of
 *  their battles (not yet named: nameSessions). */
export const windowSessions = (wide, played, toMs) => {
  const inWindow = new Set(played);
  return sessionsOf(wide, toMs, { learned: (b) => inWindow.has(b) }).filter(
    (x) => x.learned_at !== null,
  );
};

/** A sitting as sittingAnchors reads it. */
export const sittingOf = (tag, s) => ({
  player_tag: tag,
  startMs: Date.parse(s.started_at),
  upToMs: Date.parse(s.ended_at),
});

/** A ledger row the timeline tells as a moment of its own. */
export const momentRow = (r) =>
  PLAYER_MOMENT_KINDS.includes(r.event_type) &&
  (r.event_type !== "badge_earned" || badgeItemWorthy(r));

/** The arenas an entry names: the profile's at each end, and the ledger's
 *  arena moves. */
export const arenaIdsOf = (before, after, ledger) => [
  ...(before && after && after.arena_id !== null && before.arena_id !== null
    ? [before.arena_id, after.arena_id]
    : []),
  ...ledger
    .filter((r) => r.event_type === "arena_changed")
    .flatMap((r) => [r.payload.from, r.payload.to]),
];

/** presenceOf's three statements, each once for every tag: the last
 *  battle by the window's end, the last before the window's first
 *  battle (players who played in it), and the last battle-log read. */
async function presenceBatch(db, tags, played, toMs) {
  const out = new Map(
    tags.map((t) => [
      t,
      { lastBattle: null, prior: null, daysSincePoll: null },
    ]),
  );
  for (const r of (await db.query(perTag(lastBattleSql("t.tag", toMs)), [tags]))
    .rows)
    out.get(r.batch_tag).lastBattle = r.last_battle ?? null;
  const firsts = tags.filter((t) => played.get(t).length > 0);
  if (firsts.length)
    for (const r of (
      await db.query(
        `select t.tag as batch_tag, x.t
           from unnest($1::text[], $2::bigint[]) with ordinality as t(tag, first_ms, ord)
           cross join lateral (
             select max(bp.battle_time) as t from battle_participant bp
              where bp.player_tag = t.tag
                and bp.battle_time < to_timestamp(t.first_ms / 1000.0)
             offset 0) x
          order by t.ord`,
        [
          firsts,
          firsts.map((t) =>
            String(Math.floor(played.get(t)[0].battle_time.getTime())),
          ),
        ],
      )
    ).rows)
      out.get(r.batch_tag).prior = r.t ?? null;
  for (const r of (
    await db.query(
      perTag(
        `select ${daysSincePollSql("t.tag", ts(toMs), ts(toMs + 1))} as days_since_poll`,
      ),
      [tags],
    )
  ).rows)
    out.get(r.batch_tag).daysSincePoll = r.days_since_poll ?? null;
  return out;
}

export const lastBattleSql = (tagSql, toMs) =>
  `select max(bp.battle_time) as last_battle
     from battle_participant bp
    where bp.player_tag = ${tagSql} and bp.battle_time < ${ts(toMs + 1)}`;

export async function arenaNamesFor(db, ids) {
  const wanted = [...new Set(ids.filter((v) => typeof v === "number"))];
  if (wanted.length === 0) return new Map();
  const { rows } = await db.query(
    `select arena_id, name from arena where arena_id = any($1::int[])`,
    [wanted],
  );
  return new Map(rows.map((r) => [r.arena_id, r.name]));
}

/** The member battle columns clanMemberBattlesQuery reads, `learned` and
 *  `played` aside. */
export const CLAN_BATTLE_COLUMNS = `bp.player_tag, bp.battle_id, b.type, b.event_tag, b.game_mode_name, b.battle_time, b.created_at, bp.outcome, bp.trophy_change, bp.deck_hash,
                  bp.crowns, bp.starting_trophies, b.league_number, b.deck_selection,
                  o.crowns_against, o.mates, o.foes`;
/** Each row's battle by key, off battle_timeline_cover (0249): joined, the
 *  planner scanned battle whole for one clan's week (2026-11-13, the Clan
 *  landing budget test; a parallel sequential scan live, note
 *  2026-11-12). LIMIT keeps it a per-row probe; battle_id is the key, so
 *  the rows are the join's. Then the other participants by key
 *  (2026-11-16): the opposing crowns, and who stood on each side, one
 *  probe a battle. */
export const CLAN_BATTLE_JOINS = `cross join lateral (
               select b.type, b.event_tag, b.game_mode_name, b.battle_time,
                      b.created_at, b.boat_battle_side, b.league_number,
                      b.deck_selection
                 from battle b where b.battle_id = bp.battle_id limit 1) b
             ${OTHERS_SQL}`;
