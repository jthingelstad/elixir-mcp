/**
 * The planning tick — DESIGN §5.1-§5.3.
 *
 * Order within a tick (the ordering IS the design):
 *   1. settle the global token bucket (budget_state singleton row);
 *   2. seed poll_state rows for new subjects;
 *   3. select eligible work: due (past the cadence) OR starved
 *      (past the fairness floor). Sort: starved FIRST (floors strictly
 *      dominate), then expected yield (bph x hours overdue), then
 *      overdue, then endpoint/tag for determinism;
 *   4. take at most the bulk allowance (bulkAllowance: the bulk share
 *      of the tokens, less what is already queued), take that many
 *      tokens floored at what the bucket holds now (grantBulk, #448),
 *      stamp last_planned_at on the granted jobs, return them. The
 *      handler enqueues them and gives back the tokens of any that were
 *      not really inserted (settleBulkCharge), in the same transaction.
 *
 * The live lane never goes through this planner. Each live job is
 * charged one token when it is minted (takeLiveToken in ledger.mjs), so
 * the reserve the planner leaves (live_reserve) is real: a live mint
 * with no token left answers pending until the next tick (review
 * 2026-09-27 §4.1).
 *
 * The player endpoints run the SESSION CLOCK since 2026-09-19 (NOTES that
 * day, "The session clock replayed, and what a week loses"). A battle is
 * about three minutes and the API's log holds 30, so a sitting fills it
 * in ~90 minutes; the recorder was losing 4.3% of all battles (~7,150 a
 * week) to sittings that started inside a long wait. The rule is one a
 * player can be told: while you are playing, your log is read every 30
 * minutes; after a read that found nothing the wait doubles, and never
 * passes the ceiling. Your profile is read once a day, and once after a
 * session. The yield EWMA (0017), the roster gate (2026-09-11), the
 * loss-aware burst bound and its A/B arm (2026-09-09) all retired with
 * it; the replay showed them to sit on the same cost/loss curve, and the
 * ceiling is the one dial. The reader cap (a subject somebody asked about
 * in the last day polls at least hourly) and the requested refresh (0101)
 * still cut through.
 */

import { inPreResetWindow, preResetWindowStart } from "@elixir-mcp/contracts";
import {
  inSeasonRollWindow,
  seasonRollWindowStartMs,
} from "@elixir-mcp/record/war-clock";
import { ensureSeasonsAround } from "@elixir-mcp/record/season";
import { recordCharge } from "./ledger.mjs";

const MINUTE = 60_000;

// Cadence table (minutes) — §5.3. Data, not code.
export const CADENCE = {
  // Player endpoints: the session clock (sessionCadenceMinutes); only
  // the fairness floor lives here, and it is a guarantee about the worst
  // case under a starved budget, never the schedule.
  player_battlelog: { floor: 1440 },
  // No fairness floor for profiles (2026-09-11): the daily read is the
  // cadence, the pre-reset watcher forces the one time-critical read.
  player: {},
  // Clan: cadence comes from yieldCadenceMinutes (liveliness and churn
  // stamped by the roster projector, and whether anyone tracks the clan);
  // only the fairness floor lives here. Was a flat 15 minutes - the
  // elixir-bot roster heartbeat inherited verbatim - until 2026-09-11,
  // when 288 clans (258 of them polled only because a ranked player is a
  // member) made it 31% of every fetch the recorder had ever made.
  clan: { floor: 2880 },
  currentriverrace: { every: 30, floor: 120 },
  // Daily log poll: backfill at enrollment IS the first poll; thereafter
  // it heals gaps and delivers final standings (rank/trophyChange).
  // A newer observed race also owes one closure catch-up (selectEligible).
  riverracelog: { every: 1440, floor: 2880 },
  // Daily global catalog: one fetch serves every tenant (get_card_catalog,
  // level normalization backfills). Missing this starved prod of maxLevel
  // truth — found live 2026-09-03.
  cards: { every: 1440, floor: 2880 },
  events: { every: 1440, floor: 2880 },
};

/**
 * Cadence in minutes for one poll_state row.
 *
 *  - battlelog: THE SESSION CLOCK. `empty_streak` is stamped at
 *    admission (pipeline.mjs): 0 when the log delivered battles, else one
 *    more than before. The wait is SESSION_FOLLOWUP_MINUTES x 2^streak,
 *    never above SESSION_CEILING_MINUTES; a row never stamped (a new
 *    subject) waits one follow-up - discovery, not dormancy. The reader
 *    cap can only shorten it.
 *  - player: once a day (PROFILE_DAILY_MINUTES; the snapshot is keyed by
 *    the game day), eight hours for a directly tracked player (a
 *    published promise), and a requested refresh - ingest asks after a
 *    session (pipeline.mjs, requestProfileAfterSession) or on arena
 *    evidence (0101) - is owed now.
 *  - currentriverrace: the payload NAMES war days (hint = periodType);
 *    warDay/colosseum poll at 30m, training at 120m, unknown at 30m.
 *  - clan: who cares x how alive it is now (2026-09-11). A TRACKED
 *    clan (an active clan recording) reads every 15m while members are
 *    in the game, 60m when nobody has been for an hour (15m if it is
 *    churning members, >=3 events/day), 4h when nobody for a day. An
 *    INCIDENTAL clan (polled only because a recorded player is in it)
 *    reads at 4h / 12h / 24h on the same three states; its members'
 *    profile polls carry their clan tag, so membership history is never
 *    lost, only coarser. Unknown liveliness (a row never stamped) takes
 *    the active branch: discovery, not dormancy.
 *  - riverracelog / cards: fixed nominal cadences; observed race closure
 *    catch-up is selected separately.
 */
const DAY = 86_400_000;
/** Membership events per hour (joins, departures, role changes; EWMA on
 *  the clan row's yield_bph) above which a tracked clan keeps its
 *  15-minute cadence even when nobody has been seen this hour: 3 a day. */
export const CLAN_CHURN_BPH = 3 / 24;

/** While a player is playing, the log is read this often. A battle is
 *  ~3 minutes and the log holds 30, so a sitting fills it in ~90 minutes;
 *  30 keeps every read inside a third of that. */
export const SESSION_FOLLOWUP_MINUTES = 30;
/** After a read that found nothing the wait doubles, and never passes
 *  this. Jamie, 2026-09-19: "start more aggressive" - the two-hour
 *  ceiling was the replay's zero-loss setting (9 over-capacity intervals
 *  in a week against 1,041; 2.75x the battlelog polls). Change it here
 *  and in the recording docs together; it is a published promise. */
export const SESSION_CEILING_MINUTES = 120;
/** The profile's day. */
export const PROFILE_DAILY_MINUTES = 1440;
/** Subjects a reader resolved in the last READ_TTL_HOURS poll at least
 *  every READ_CAP_MINUTES: the players people ask about must not be the
 *  ones parked on the ceiling. */
export const READ_CAP_MINUTES = 60;
export const READ_TTL_HOURS = 24;
/** A player explicitly present in an account's Tracking list gets a profile
 * at least every eight hours. Clan-wide comprehensive capture can still use
 * the daily cadence for members nobody follows directly. */
export const DIRECT_PROFILE_CAP_MINUTES = 480;

/** Whether ingest asked for this profile and no admission has served it
 *  yet (0101; and after a session since 2026-09-19). The in-flight window
 *  applies as it does to a floor. */
export function refreshRequested(row, now = new Date()) {
  if (row.endpoint !== "player" || !row.refresh_requested_at) return false;
  const asked = new Date(row.refresh_requested_at).getTime();
  const admitted = row.last_admitted_at
    ? new Date(row.last_admitted_at).getTime()
    : 0;
  const planned = row.last_planned_at
    ? new Date(row.last_planned_at).getTime()
    : 0;
  return (
    asked > admitted &&
    now.getTime() - planned >= IN_FLIGHT_SUPPRESSION_MINUTES * MINUTE
  );
}

/** Whether a reader asked about this subject within READ_TTL_HOURS. */
export function readCapApplies(row, now = new Date()) {
  if (!row.last_read_at) return false;
  const age = now.getTime() - new Date(row.last_read_at).getTime();
  return age < READ_TTL_HOURS * 3600_000;
}

/** The session clock's own wait for a battlelog row, before the cap. */
export function sessionWaitMinutes(row) {
  const streak =
    row.empty_streak === null || row.empty_streak === undefined
      ? 0
      : Math.max(0, Number(row.empty_streak));
  return Math.min(
    SESSION_CEILING_MINUTES,
    SESSION_FOLLOWUP_MINUTES * 2 ** Math.min(streak, 16),
  );
}

export function yieldCadenceMinutes(row, now = new Date()) {
  const bph =
    row.yield_bph === null || row.yield_bph === undefined
      ? null
      : Number(row.yield_bph);
  if (row.endpoint === "player_battlelog") {
    let cadence = sessionWaitMinutes(row);
    if (readCapApplies(row, now)) cadence = Math.min(cadence, READ_CAP_MINUTES);
    return cadence;
  }
  if (row.endpoint === "player") {
    return row.directly_tracked
      ? Math.min(PROFILE_DAILY_MINUTES, DIRECT_PROFILE_CAP_MINUTES)
      : PROFILE_DAILY_MINUTES;
  }
  if (row.endpoint === "currentriverrace") {
    return row.period_type === "training" ? 120 : 30;
  }
  if (row.endpoint === "clan") {
    const live = row.hint ?? "active";
    const churning = bph !== null && bph >= CLAN_CHURN_BPH;
    if (row.clan_tracked) {
      if (live === "active") return 15;
      if (live === "idle") return churning ? 15 : 60;
      return 240;
    }
    if (live === "active") return 240;
    if (live === "idle") return 720;
    return 1440;
  }
  return CADENCE[row.endpoint].every;
}

/**
 * Per-subject phase offset, so cohorts cannot stay in lockstep.
 *
 * Every cadence above is a pure function of a subject's state, and due-ness
 * is `now - reference >= cadence`. Two subjects seeded in the same moment
 * with the same state are therefore due in the same moment, forever. Adding
 * a batch of clans enrolls their members together, and the whole cohort
 * polls as one — observed live 2026-09-08 as three spikes at 23:00, 07:00
 * and 15:00 UTC, exactly 8h apart and 3.4x the hourly baseline.
 *
 * That is bad beyond the ugly graph: it wastes the token bucket in bursts
 * while leaving it idle between, it makes every spike compete with the live
 * lane's reserve, and it concentrates load on whichever collector wins the
 * lease race.
 *
 * The offset is a STABLE hash of (subject, endpoint), not a random number.
 * Re-rolling each tick would leave the cohort clustered on average and merely
 * add noise; a stable factor also makes planning reproducible, which the
 * deterministic tie-break in this file depends on. Because it is
 * multiplicative, subjects drift apart a little further every cycle -- two
 * subjects at the extremes separate by 0.3 x cadence per poll, so a cohort
 * is fully de-phased within a few cycles rather than merely smeared.
 *
 * Applied to CADENCE only, never to the fairness floor: a floor is a
 * guarantee about the worst case, not a schedule to be nudged.
 */
export const JITTER_SPREAD = 0.3; // +/-15%

export function jitterFactor(subjectTag, endpoint) {
  // FNV-1a. Cheap, stable across processes, and well distributed over the
  // short ASCII keys we hash -- tags and endpoint names.
  let h = 2166136261;
  const key = `${subjectTag}:${endpoint}`;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const frac = (h >>> 0) / 4294967296;
  return 1 + (frac - 0.5) * JITTER_SPREAD;
}

/**
 * How long after its reference a row on an elapsed cadence is due: the
 * cadence times the subject's jitter. For a battle log the product is
 * clamped at the session ceiling, because "never passes two hours" is a
 * published promise (recording.md) and a +15% jitter on the 120-minute
 * ceiling allowed 138 minutes. Below the
 * ceiling the jitter still de-phases cohorts in both directions.
 */
export function dueAfterMs(row, now = new Date()) {
  let minutes =
    yieldCadenceMinutes(row, now) * jitterFactor(row.subject_tag, row.endpoint);
  if (row.endpoint === "player_battlelog")
    minutes = Math.min(minutes, SESSION_CEILING_MINUTES);
  return minutes * MINUTE;
}

const IN_FLIGHT_SUPPRESSION_MINUTES = 15;

// A subject the API answers 404 for (a location with no Path of Legends
// board, a clan the game has no race for) never admits, so the
// starvation floor found it "starved" every fifteen minutes forever:
// on 2026-09-19 that was 632 rankings_pol and 158 currentriverrace
// fetches a day, five percent of the one budget, each answered 404
// (location 57000006: ten plans in two and a half hours). While the
// last word from the API is 404 and nothing has admitted since, the
// subject is due once a day and never starved; a requested refresh and
// the pre-reset watcher still cut through.
const NOT_FOUND_BACKOFF_MINUTES = 1440;
// Except a race that was there moments ago. Every recorded race answers
// 404 for a while at the season roll, between the closed season's
// stand-by and the next race (9 to 77 minutes measured, 2026-07 to
// 2026-10, cr-agent-api-docs clans.md). On 2026-10-05 that 404 held
// every recorded race until the next day, through S137's first training
// day. A race 404 within this long of the clan's last admitted
// race keeps the race's own cadence; a 404 that outlasts it is a clan
// with no race, and the daily hold applies.
const RACE_ROLL_GAP_MINUTES = 360;
export const BUCKET_CAP_SECONDS = 300; // small carryover; never a quota multiplier

/** A daily leaderboard is read once per board-day, and the board-day
 *  starts at 10:00Z: the hour the Path of Legends season rolls, so a
 *  season's last daily snapshot is the board as it stood going into the
 *  roll (Jamie, 2026-09-11: daily at the reset, not hourly). A board
 *  whose row says less than a day keeps its own cadence (0068). */
export const BOARD_DAY_ANCHOR_HOUR_UTC = 10;

/** Global daily reads anchored to the same board-day (Gym #126): on an
 *  elapsed-day cadence (1440 min x jitter, plus planning latency) the
 *  events read drifted ~26h50m apart and skipped a game day about every
 *  ten days (2026-09-12, 09-22), which the events calendar then showed
 *  as an event being off. */
const ANCHORED_DAILY = new Set(["events"]);

/** Start of the current board-day: the most recent 10:00Z. */
export function boardDayStartMs(nowMs) {
  const d = new Date(nowMs);
  const today = Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    BOARD_DAY_ANCHOR_HOUR_UTC,
  );
  return nowMs >= today ? today : today - DAY;
}

/**
 * The bucket as it stands at `now`: the stored tokens plus what accrued
 * since the last settle, capped at BUCKET_CAP_SECONDS of carryover. A
 * read only - nothing is locked while the tick plans, so a live mint is
 * never held behind the planning queries. The row is taken once the plan
 * is chosen (grantBulk), which grants only what is still there.
 */
export async function readBudget(db, now) {
  const {
    rows: [b],
  } = await db.query(
    "select tokens, rate_per_sec, live_reserve, settled_at from budget_state",
  );
  const elapsedSec = Math.max(
    0,
    (now.getTime() - b.settled_at.getTime()) / 1000,
  );
  const ratePerSec = Number(b.rate_per_sec);
  const cap = ratePerSec * BUCKET_CAP_SECONDS;
  const tokens = Math.min(cap, Number(b.tokens) + ratePerSec * elapsedSec);
  return { tokens, ratePerSec, cap, liveReserve: Number(b.live_reserve) };
}

/**
 * What the next plan may add to the bulk lane: the bulk share of the
 * tokens, and never more than one bucket's bulk share in the ledger at
 * once, counting what is already queued. Without the second term a fleet
 * outage left one queued job per due subject, which the returning fleet
 * drained at about 3.3 a second, two to three times the budget (review
 * 2026-09-27 §4.1).
 */
export function bulkAllowance({ tokens, cap, liveReserve, queuedBulk }) {
  const share = 1 - liveReserve;
  return Math.max(
    0,
    Math.min(Math.floor(tokens * share), Math.floor(cap * share) - queuedBulk),
  );
}

/**
 * Settle the bucket to `now` and take up to `asked` tokens for the bulk
 * lane, floored: it grants `least(asked, floor(settled x bulk share))`
 * and never more, so the bucket cannot go negative and the live reserve
 * stays whole (#448). The plan was sized from an unlocked read
 * (readBudget), and a live mint may have spent tokens since; the grant is
 * what is left now, and the caller enqueues only that many.
 *
 * One statement: the CTE's FOR UPDATE takes the row and reads its latest
 * committed tokens, so the grant counts every live mint that committed
 * first, and a live mint after it waits for the tick's commit. The cap
 * (rate x BUCKET_CAP_SECONDS) is applied before the grant, as before; a
 * balance already below zero (a debt from before #448) grants nothing
 * and is repaid by accrual, never deepened.
 *
 * Taking the row here, before the enqueue, puts the tick in the same
 * lock order as a live mint (budget row, then job rows); the old charge
 * after the enqueue took them the other way round.
 */
export async function grantBulk(db, now, asked) {
  const {
    rows: [g],
  } = await db.query(
    `with s as (
       select least(rate_per_sec * $3,
                    tokens + rate_per_sec * greatest(0, extract(epoch from ($1::timestamptz - settled_at))))
                as settled,
              live_reserve
       from budget_state
       for update
     ), g as (
       select settled,
              least($2::int, greatest(0, floor(settled * (1 - live_reserve))))::int as granted
       from s
     )
     update budget_state set tokens = g.settled - g.granted, settled_at = $1
     from g
     returning g.granted, budget_state.tokens::float as tokens`,
    [now, Math.max(0, Math.floor(asked)), BUCKET_CAP_SECONDS],
  );
  return { granted: g.granted, tokens: g.tokens };
}

/**
 * Close the tick's charge: give back the granted tokens the enqueue did
 * not use (a planned subject that already had a queued job costs
 * nothing), and record what was charged by hour (budget_charge, 0187),
 * the ledger the status page reads. The refund only returns what
 * grantBulk took, so the balance never passes the ceiling it settled to.
 */
export async function settleBulkCharge(db, now, granted, inserted) {
  if (inserted > granted)
    throw new Error(
      `bulk_overcharge: ${inserted} inserted, ${granted} granted`,
    );
  const {
    rows: [b],
  } = await db.query(
    "update budget_state set tokens = tokens + $1 returning tokens::float as tokens",
    [granted - inserted],
  );
  if (inserted > 0) await recordCharge(db, "bulk", inserted, now);
  await db.query(
    "delete from budget_charge where hour < $1::timestamptz - interval '8 days'",
    [now],
  );
  return b.tokens;
}

async function seedPollState(db) {
  // Player endpoints for actively recorded players; clan endpoint for
  // followed clans (clan auto-follow: derived from recorded players'
  // profile stamps, §4.2).
  // scope decides whether we go and get the battles. 'activity' on a
  // player is profile-only; 'comprehensive' adds the battlelog. Same
  // word, same meaning as on a clan (0043).
  await db.query(`
    insert into poll_state (subject_tag, endpoint)
    select r.subject_tag, e.endpoint
    from recording r cross join (values ('player_battlelog'), ('player')) e(endpoint)
    where r.subject_type = 'player' and r.status = 'active'
      and (e.endpoint = 'player' or r.scope = 'comprehensive')
    on conflict do nothing`);
  await db.query(`
    insert into poll_state (subject_tag, endpoint)
    select distinct p.last_known_clan_tag, 'clan'
    from recording r
    join player p on p.player_tag = r.subject_tag
    where r.subject_type = 'player' and r.status = 'active'
      and p.last_known_clan_tag is not null
    on conflict do nothing`);
  // The global card catalog is subject-less: one GLOBAL row.
  await db.query(`
    insert into poll_state (subject_tag, endpoint) values ('GLOBAL', 'cards')
    on conflict do nothing`);
  // Event catalog capture is a separately reviewed scope decision. The
  // tournaments row (0069) retired on 2026-11-13; its old poll_state row
  // is never eligible again (selectEligible names only these GLOBAL reads).
  await db.query(`
    insert into poll_state (subject_tag, endpoint)
    values ('GLOBAL', 'events')
    on conflict do nothing`);
  // Clan recording (V1.5): the clan's own heartbeat + riverrace capture
  // for EVERY clan scope; player endpoints for every OPEN member only at
  // scope 'comprehensive' (0023). Roster-driven: joins get seeded
  // on the tick after the roster observes them; leavers (and members of
  // clans downgraded to 'activity') fall out via the eligibility clause
  // (their poll_state rows go dormant).
  await db.query(`
    insert into poll_state (subject_tag, endpoint)
    select r.subject_tag, e.endpoint
    from recording r cross join (values ('clan'), ('currentriverrace'), ('riverracelog')) e(endpoint)
    where r.subject_type = 'clan' and r.status = 'active'
    on conflict do nothing`);
  await db.query(`
    insert into poll_state (subject_tag, endpoint)
    select cm.player_tag, e.endpoint
    from recording r
    join clan_membership cm on cm.clan_tag = r.subject_tag and cm.left_observed_at is null
    cross join (values ('player_battlelog'), ('player')) e(endpoint)
    where r.subject_type = 'clan' and r.status = 'active'
      and r.scope = 'comprehensive'
    on conflict do nothing`);
}

async function selectEligible(db, now) {
  // reference freshness = the later of last plan and last admission; due
  // and starved both respect a short in-flight window so a pending job
  // isn't re-enqueued every tick.
  const { rows } = await db.query(
    `
    with state as (
      select ps.subject_tag, ps.endpoint, ps.last_planned_at, ps.last_admitted_at,
             ps.yield_bph, ps.hint, ps.period_type, ps.last_read_at,
             ps.refresh_requested_at, ps.empty_streak, ps.retry_at,
             -- A newly observed race leaves its predecessor unfinished until
             -- the river log captures closure. Do not wait for the daily log
             -- cadence after that observation; inspect only the latest pair.
             case when ps.endpoint = 'riverracelog' then (
               select latest.started_observed_at
               from (select season_id, section_index, started_observed_at
                     from war_week where clan_tag = ps.subject_tag
                     order by season_id desc, section_index desc limit 1) latest
               join lateral (
                 select finished_observed_at from war_week
                 where clan_tag = ps.subject_tag
                   and (season_id, section_index) < (latest.season_id, latest.section_index)
                 order by season_id desc, section_index desc limit 1
               ) previous on true
               where previous.finished_observed_at is null
             ) end as race_rollover_at,
             -- At season rollover currentriverrace can be 404 before its
             -- new race exists. An observed unfinished colosseum also owes
             -- one log check after its canonical season's nominal end.
             -- Scheduling that check never establishes factual closure.
             case when ps.endpoint = 'riverracelog' then (
               select s.ends_at
               from (select season_id, is_colosseum, finished_observed_at
                     from war_week where clan_tag = ps.subject_tag
                     order by season_id desc, section_index desc limit 1) latest
               join season s on s.war_season_id = latest.season_id
               where latest.is_colosseum and latest.finished_observed_at is null
             ) end as season_log_close_at,
             exists (select 1 from claim c
                     where c.player_tag = ps.subject_tag) as directly_tracked,
             -- A clan someone asked us to record, as opposed to one we read
             -- only because a recorded player is in it (the clan cadence).
             (ps.endpoint = 'clan' and exists (
                select 1 from recording r
                where r.subject_type = 'clan' and r.subject_tag = ps.subject_tag
                  and r.status = 'active')) as clan_tracked,
             greatest(coalesce(ps.last_planned_at, 'epoch'), coalesce(ps.last_admitted_at, 'epoch')) as reference,
             -- The API's last 404 for this subject inside the error
             -- table's seven-day retention (0143 indexes the lookup).
             (select max(e.fetched_at) from collector_fetch_error e
               where e.endpoint = ps.endpoint and e.entity_key = ps.subject_tag
                 and e.http_status = 404) as last_not_found_at
      from poll_state ps
      where (ps.endpoint in ('player_battlelog', 'player') and (
               exists (
                 select 1 from recording r
                 where r.subject_type = 'player' and r.subject_tag = ps.subject_tag and r.status = 'active'
                   and (ps.endpoint = 'player' or r.scope = 'comprehensive'))
               or exists (
                 select 1 from recording r
                 join clan_membership cm on cm.clan_tag = r.subject_tag
                   and cm.player_tag = ps.subject_tag and cm.left_observed_at is null
                 where r.subject_type = 'clan' and r.status = 'active'
                   and r.scope = 'comprehensive')))
         or (ps.endpoint = 'clan' and (
               exists (
                 select 1 from recording r join player p on p.player_tag = r.subject_tag
                 where r.subject_type = 'player' and r.status = 'active'
                   and p.last_known_clan_tag = ps.subject_tag)
               or exists (
                 select 1 from recording r
                 where r.subject_type = 'clan' and r.subject_tag = ps.subject_tag and r.status = 'active')))
         or (ps.endpoint in ('cards', 'events')
             and ps.subject_tag = 'GLOBAL')
         or (ps.endpoint in ('currentriverrace', 'riverracelog') and exists (
               select 1 from recording r
               where r.subject_type = 'clan' and r.subject_tag = ps.subject_tag and r.status = 'active'))
    )
    select subject_tag, endpoint, last_planned_at, last_admitted_at, reference,
           yield_bph, hint, period_type, last_read_at, refresh_requested_at, empty_streak,
           directly_tracked, clan_tracked, last_not_found_at,
           retry_at, race_rollover_at, season_log_close_at
    from state`,
  );

  const nowMs = now.getTime();
  // The two watchers (§5.3): in the hour to Monday 00:10Z, around the
  // weekly donation reset (the pre_reset row keeps the highest read), and in the hour before the season rolls (first
  // Monday 10:00Z; 0111), profile polls are forced for every recorded
  // player not yet captured inside the window — the counter and the
  // season's league standing are irrecoverable after.
  const preReset = inPreResetWindow(now) || inSeasonRollWindow(now.getTime());
  const windowStartMs = inPreResetWindow(now)
    ? preResetWindowStart(now).getTime()
    : inSeasonRollWindow(now.getTime())
      ? seasonRollWindowStartMs(now.getTime())
      : 0;

  const eligible = [];
  let notFoundHeld = 0;
  for (const r of rows) {
    const cadence = CADENCE[r.endpoint];
    if (!cadence) continue;
    // Ingest asked for this profile: after a session, or on arena
    // evidence (0101). Direct evidence of activity, ranked with the
    // floors: one fetch, owed now. Served once an admission passes the
    // stamp.
    const requested = refreshRequested(r, now);
    const referenceMs = r.reference.getTime();
    const row = r;
    // Factual calendar observations are due once per game day.
    const anchoredDaily = ANCHORED_DAILY.has(r.endpoint);
    // A failed fetch owes a retry at retry_at (0188).
    const retryMs = r.retry_at ? r.retry_at.getTime() : null;
    const retry = retryMs !== null && retryMs <= nowMs && referenceMs < retryMs;
    const cadenceDue = anchoredDaily
      ? referenceMs < boardDayStartMs(nowMs)
      : nowMs - referenceMs >= dueAfterMs(row, now);
    const rolloverMs = r.race_rollover_at?.getTime() ?? null;
    // One catch-up after the recorder sees the new race, never an inferred
    // calendar close: a season-end check still needs an unfinished recorded
    // colosseum. The existing plan/admission watermark suppresses another
    // catch-up for the same observation; failed fetches keep their normal retry.
    const seasonEndMs = r.season_log_close_at?.getTime() ?? null;
    const raceClosureDue =
      r.endpoint === "riverracelog" &&
      ((rolloverMs !== null &&
        rolloverMs <= nowMs &&
        referenceMs < rolloverMs) ||
        (seasonEndMs !== null &&
          seasonEndMs <= nowMs &&
          referenceMs < seasonEndMs));
    const due = cadenceDue || retry || raceClosureDue;
    // Would the rule without the reader cap have made it due? Only the
    // difference is attributable to the cap (the metric that proves it).
    const dueUncapped = anchoredDaily
      ? due
      : retry ||
        raceClosureDue ||
        nowMs - referenceMs >= dueAfterMs({ ...row, last_read_at: null }, now);
    const admittedMs = r.last_admitted_at ? r.last_admitted_at.getTime() : 0;
    const plannedMs = r.last_planned_at ? r.last_planned_at.getTime() : 0;
    const forcedPreReset =
      preReset &&
      r.endpoint === "player" &&
      admittedMs < windowStartMs &&
      plannedMs < windowStartMs;
    const notFoundMs = r.last_not_found_at ? r.last_not_found_at.getTime() : 0;
    const notFound =
      notFoundMs > admittedMs &&
      !(
        r.endpoint === "currentriverrace" &&
        admittedMs > 0 &&
        notFoundMs - admittedMs < RACE_ROLL_GAP_MINUTES * MINUTE
      );
    if (notFound && !forcedPreReset && !requested) {
      if (
        nowMs - notFoundMs < NOT_FOUND_BACKOFF_MINUTES * MINUTE ||
        nowMs - plannedMs < IN_FLIGHT_SUPPRESSION_MINUTES * MINUTE
      ) {
        notFoundHeld += 1;
        continue;
      }
    }
    const starved =
      forcedPreReset ||
      requested ||
      (!notFound &&
        cadence.floor !== undefined &&
        nowMs - admittedMs >= cadence.floor * MINUTE &&
        nowMs - plannedMs >= IN_FLIGHT_SUPPRESSION_MINUTES * MINUTE);
    if (!due && !starved && !notFound) continue;
    const overdueMs = nowMs - referenceMs;
    eligible.push({
      subject_tag: r.subject_tag,
      endpoint: r.endpoint,
      starved,
      requested,
      // A battlelog read at the session follow-up: the player was playing
      // at the last read. The share of these is the session clock's work.
      followup:
        r.endpoint === "player_battlelog" &&
        cadenceDue &&
        sessionWaitMinutes(r) === SESSION_FOLLOWUP_MINUTES,
      // Due only because a failed fetch owed a retry (0188).
      retry: retry && !cadenceDue && !raceClosureDue && !starved,
      readCapped: due && !dueUncapped && !starved && readCapApplies(row, now),
      overdueMs,
      expectedYield:
        (r.yield_bph === null ? 0.5 : Number(r.yield_bph)) *
        (overdueMs / 3600_000),
    });
  }

  // Starved first (fairness floors strictly dominate everything), then
  // expected harvest (bph x hours-overdue: a busy subject a little
  // overdue outranks a dormant one long overdue - floors bound the
  // wait), then most-overdue, then deterministic tie-break.
  eligible.sort(
    (a, b) =>
      Number(b.starved) - Number(a.starved) ||
      b.expectedYield - a.expectedYield ||
      b.overdueMs - a.overdueMs ||
      a.endpoint.localeCompare(b.endpoint) ||
      a.subject_tag.localeCompare(b.subject_tag),
  );
  eligible.notFoundHeld = notFoundHeld;
  return eligible;
}

/**
 * Read-only view of what the next tick would find due, for the Status
 * page's "work waiting" gauge. Same query and same rules as the tick;
 * nothing is stamped or spent.
 */
export async function eligibleNow(db, now = new Date()) {
  return selectEligible(db, now);
}

/** A recorded player's battle log is unread when no read was accepted for
 *  this long: three times the session clock's ceiling, so no cadence
 *  reaches it on its own. */
export const UNREAD_AFTER_HOURS = 6;

/**
 * Every player whose battles were being recorded at `at` (a SQL
 * timestamptz), with the instant that began: their own comprehensive
 * recording, or their open membership in a comprehensively recorded clan
 * (the rule selectEligible polls by). `since` keeps a player followed or
 * joined an hour ago from reading as unread. A stopped recording keeps no
 * end time, so for a past instant it is left out altogether.
 */
export const recordedBattleLogsSql = (at) => `
  select tag, min(since) as since from (
    select r.subject_tag as tag, r.created_at as since
      from recording r
     where r.subject_type = 'player' and r.status = 'active'
       and r.scope = 'comprehensive' and r.created_at <= ${at}
    union all
    select cm.player_tag, greatest(r.created_at, cm.joined_observed_at)
      from recording r
      join clan_membership cm on cm.clan_tag = r.subject_tag
       and cm.joined_observed_at <= ${at}
       and (cm.left_observed_at is null or cm.left_observed_at > ${at})
     where r.subject_type = 'clan' and r.status = 'active'
       and r.scope = 'comprehensive' and r.created_at <= ${at}
  ) recorded group by tag`;

/**
 * How many recorded players have had no accepted battle log for
 * UNREAD_AFTER_HOURS, for the status page: counts only. A tag the API
 * answers 404 for since its last accepted read is counted apart, since no
 * collector can read it.
 */
export async function battleLogCoverage(db, now = new Date()) {
  const { rows } = await db.query(
    `with recorded as (${recordedBattleLogsSql("$1::timestamptz")}),
     state as (
       select greatest(r.since, ps.last_admitted_at) as covered_at,
              exists (
                select 1 from collector_fetch_error e
                 where e.endpoint = 'player_battlelog' and e.entity_key = r.tag
                   and e.http_status = 404
                   and e.fetched_at > coalesce(ps.last_admitted_at, 'epoch')) as not_found
         from recorded r
         left join poll_state ps
           on ps.subject_tag = r.tag and ps.endpoint = 'player_battlelog')
     select count(*)::int as recorded,
            count(*) filter (where stale and not not_found)::int as unread,
            count(*) filter (where stale and not_found)::int as not_found
       from (select not_found,
                    covered_at < $1::timestamptz - make_interval(hours => $2) as stale
               from state) s`,
    [now, UNREAD_AFTER_HOURS],
  );
  return { after_hours: UNREAD_AFTER_HOURS, ...rows[0] };
}

/** Count eligible rows by endpoint, and how many are starved (past a
 *  fairness floor rather than merely due). */
export function queueSummary(eligible) {
  const by_endpoint = {};
  let starved = 0;
  for (const e of eligible) {
    by_endpoint[e.endpoint] = (by_endpoint[e.endpoint] ?? 0) + 1;
    if (e.starved) starved += 1;
  }
  return { due: eligible.length, starved, by_endpoint };
}

/**
 * One planning tick. Returns the jobs to enqueue on the bulk lane.
 * @param {import('pg').Client} db
 * @param {Date} now injectable for tests
 */
export async function planTick(db, now = new Date(), { grant = null } = {}) {
  const budget = await readBudget(db, now);
  const { tokens } = budget;
  await seedPollState(db, now);
  // The season rollover (0104): the running season and the next one are
  // rows before the roll, so the tools' default window never finds a
  // gap. Two idempotent inserts a tick.
  await ensureSeasonsAround(db, now.getTime());

  const {
    rows: [q],
  } = await db.query(
    "select count(*)::int as n from job where status = 'queued' and lane = 'bulk'",
  );
  const queuedBulk = q.n;
  const bulkBudget = bulkAllowance({ ...budget, queuedBulk });
  if (bulkBudget <= 0)
    return {
      jobs: [],
      tokens,
      bulkBudget,
      queuedBulk,
      followup: 0,
      readCapped: 0,
      requested: 0,
      retried: 0,
    };

  const eligible = await selectEligible(db, now);
  const planned = eligible.slice(0, bulkBudget);
  // The tick takes its tokens before anything is stamped or enqueued
  // (grantBulk): a live mint during planning can leave fewer than the
  // plan, and the lowest-ranked jobs are the ones dropped.
  const selected = grant
    ? planned.slice(0, await grant(planned.length))
    : planned;

  // A plan settles any retry owed (0188). A retry keeps its count, so the
  // next failure waits twice as long; a plan the cadence made starts the
  // count again, so each failed plan earns up to three retries.
  for (const job of selected) {
    await db.query(
      `update poll_state set last_planned_at = $3, retry_at = null,
              retry_tries = case when $4 then retry_tries else 0 end
       where subject_tag = $1 and endpoint = $2`,
      [job.subject_tag, job.endpoint, now, job.retry],
    );
  }

  return {
    jobs: selected.map((j) => ({
      endpoint: j.endpoint,
      entity_key: j.subject_tag,
      lane: "bulk",
    })),
    tokens,
    bulkBudget,
    queuedBulk,
    followup: selected.filter((j) => j.followup).length,
    readCapped: selected.filter((j) => j.readCapped).length,
    requested: selected.filter((j) => j.requested).length,
    retried: selected.filter((j) => j.retry).length,
    notFoundHeld: eligible.notFoundHeld ?? 0,
  };
}
