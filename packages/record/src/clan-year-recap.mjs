/**
 * A clan's year recap (0323, 2026-12-06): "POAP KINGS' 2026", one followed
 * clan's year, computed by the same nightly year_recap run as a player's
 * and stored in the same table (`subject_kind = 'clan'`)
 * (docs/notes/2026-12-06-year-recap-clan.md).
 *
 * Facts only, as the player's recap: counts, dates and the clan's own
 * readings. Never a rival, a per-day war fact, private Clan state (holds,
 * the removal clock, standing, Rules) or a comparison between members.
 * Every part is present only above its own floor and carries the day its
 * own source starts in the year (`since`).
 *
 * The member lines follow the approved ladder (Ladder, 2026-12-06): each
 * current member gets exactly one line, the first rung of LADDER they
 * clear, and the last rung always clears. Members who left are a count.
 *
 * `clanRecapFacts` is pure over one clan's query results; `computeClanRecap`
 * reads a clan in a few bounded statements.
 */
import { clanAwardsGranted } from "./attested-facts.mjs";
import { yearBounds } from "./year-bounds.mjs";

/** Each part's floor (the design inventory, 2026-12-06). */
export const CLAN_FLOORS = Object.freeze({
  /** Closed war weeks in the year: under it, no recap at all. */
  war_weeks: 4,
  /** Daily clan readings for the growth card. */
  growth_days: 30,
  /** Milestones for the month-by-month strip. */
  milestones: 3,
  /** Current members with a recorded war battle, for the war cards. */
  war_card_members: 10,
});

/** The ladder's thresholds (Ladder, 2026-12-06). */
export const LADDER_LIMITS = Object.freeze({
  trophies: 14_000,
  climb: 1_000,
  war_weeks: 8,
  war_decks: 100,
  donated: 1_000,
  welcome_days: 14,
});

/** A clan is full at 50. */
export const CLAN_FULL = 50;

/** First sight of a member before this day is not a join: the roster
 *  baseline was stamped when membership capture started (0207). */
export const JOINS_OBSERVED_FROM = "2026-10-08";

/** The ladder, in order, each rung with the group the page files it in. */
export const LADDER = Object.freeze([
  ["trophy_milestone", "climbs"],
  ["climb", "climbs"],
  ["every_war_week", "war"],
  ["war_decks", "war"],
  ["donated", "giving"],
  ["promoted", "promoted"],
  ["all_year", "all_year"],
  ["joined", "new"],
  ["welcome", "new"],
  ["since", "since"],
]);
const GROUP_OF = Object.fromEntries(LADDER);

const ROLE_ORDER = { member: 0, elder: 1, coLeader: 2, leader: 3 };
const WAR_TYPES = ["riverRacePvP", "riverRaceDuel", "riverRaceDuelColosseum"];
const TOP_WAR_CARDS = 8;
const TOP_LABELS = 3;
const DAY_MS = 86_400_000;

const iso = (ms) => new Date(ms).toISOString();
const ms = (v) =>
  v == null ? null : v instanceof Date ? v.getTime() : Date.parse(v);
const day = (v) =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
const month = (v) => day(v).slice(0, 7);
const num = (v) => (v == null ? null : Number(v));
/** When a war week counts: when it closed, else when it was seen finished,
 *  else started, as the player's recap dates it (year-recap WAR_SQL), so a
 *  clan's weeks and a member's agree. `closed_at` is null for every week
 *  older than the log the API served when the column arrived (0105). */
export const weekAt = (w) =>
  w.closed_at ?? w.finished_observed_at ?? w.started_observed_at ?? null;
/** The same dating in SQL, over `war_week w`. */
const WEEK_AT_SQL =
  "coalesce(w.closed_at, w.finished_observed_at, w.started_observed_at)";
/** A week that is over, over `war_week w`: it closed, or was seen
 *  finished, or (the old weeks with neither stamp) a later week of the
 *  clan's exists. The week being raced now has none of the three, so it
 *  is never counted, and a freeze never keeps a week that ends next year. */
export const WEEK_OVER_SQL = `(w.closed_at is not null or w.finished_observed_at is not null
       or exists (select 1 from war_week n
                   where n.clan_tag = w.clan_tag
                     and n.started_observed_at > w.started_observed_at))`;

/** The war part: closed weeks the clan raced in, first places, Colosseum
 *  weeks and the war trophies going in at the first and out of the last. */
function warOf(weeks) {
  const raced = weeks.filter((w) => w.rank != null || w.clan_score != null);
  if (raced.length < CLAN_FLOORS.war_weeks) return null;
  const first = raced[0];
  const last = raced.at(-1);
  const out = {
    weeks: raced.length,
    first_places: raced.filter((w) => w.rank === 1).length,
    colosseum_weeks: raced.filter((w) => w.is_colosseum).length,
    colosseum_first_places: raced.filter((w) => w.is_colosseum && w.rank === 1)
      .length,
    strip: raced.map((w) => ({
      day: day(weekAt(w)),
      ...(w.rank != null ? { place: w.rank } : {}),
      ...(w.is_colosseum ? { colosseum: true } : {}),
    })),
    since: day(first.started_observed_at ?? weekAt(first)),
  };
  const fromT = num(first.clan_score);
  const toT =
    last.clan_score != null && last.trophy_change != null
      ? num(last.clan_score) + num(last.trophy_change)
      : null;
  if (fromT != null && toT != null && fromT !== toT)
    out.trophies = { from: fromT, to: toT };
  return out;
}

/** Consecutive daily readings at 50 that make a clan full: a week. */
export const FULL_RUN_DAYS = 7;

/** The first day of the first run of FULL_RUN_DAYS consecutive recorded
 *  daily readings at 50 (a week actually full), or null: one stray
 *  reading at 50 is not the clan filling up. `members` are the year's
 *  readings with a member count, oldest first; a day with no reading
 *  breaks a run. */
export function fullFrom(members) {
  let start = null;
  let prev = null;
  let run = 0;
  for (const s of members) {
    const d = Date.parse(day(s.day));
    if (s.members >= CLAN_FULL) {
      if (run > 0 && d - prev === DAY_MS) run += 1;
      else {
        run = 1;
        start = day(s.day);
      }
      if (run >= FULL_RUN_DAYS) return start;
    } else run = 0;
    prev = d;
  }
  return null;
}

/** The growth part, from the daily clan readings in the year. */
function growthOf(snaps) {
  if (snaps.length < CLAN_FLOORS.growth_days) return null;
  const set = (k) => snaps.filter((s) => s[k] != null);
  const out = { since: day(snaps[0].day), days: snaps.length };
  const members = set("members");
  if (members.length >= 2) {
    out.members = { from: members[0].members, to: members.at(-1).members };
    const full = fullFrom(members);
    if (full) out.members.full_from = full;
  }
  const score = set("clan_score");
  if (score.length >= 2) {
    let best = score[0];
    for (const s of score) if (s.clan_score > best.clan_score) best = s;
    out.score = {
      from: score[0].clan_score,
      to: score.at(-1).clan_score,
      best: best.clan_score,
      best_day: day(best.day),
    };
  }
  const req = set("required_trophies");
  const changes = [];
  for (let i = 1; i < req.length; i++)
    if (req[i].required_trophies !== req[i - 1].required_trophies)
      changes.push({
        day: day(req[i].day),
        from: req[i - 1].required_trophies,
        to: req[i].required_trophies,
      });
  if (req.length >= 2)
    out.required_trophies = {
      from: req[0].required_trophies,
      to: req.at(-1).required_trophies,
      changes,
    };
  const don = set("donations_per_week");
  if (don.length >= 2)
    out.donations_per_week = {
      from: don[0].donations_per_week,
      to: don.at(-1).donations_per_week,
    };
  return out;
}

/** The milestones the year strip puts on their months. */
function milestonesOf(war, snaps, weeks) {
  const out = [];
  if (war) out.push({ day: war.since, kind: "first_war_week" });
  for (const w of weeks)
    if (w.is_colosseum && w.rank === 1)
      out.push({ day: day(weekAt(w)), kind: "colosseum_won" });
  const members = snaps.filter((s) => s.members != null);
  if (members.length && members[0].members < CLAN_FULL) {
    const full = fullFrom(members);
    if (full) out.push({ day: full, kind: "full", value: CLAN_FULL });
  }
  const score = snaps.filter((s) => s.clan_score != null);
  if (score.length) {
    // The highest round 10,000 passed in each month, once.
    let high = Math.floor(score[0].clan_score / 10_000) * 10_000;
    const byMonth = new Map();
    for (const s of score) {
      const mark = Math.floor(s.clan_score / 10_000) * 10_000;
      if (mark > high) {
        high = mark;
        byMonth.set(month(s.day), { day: day(s.day), value: mark });
      }
    }
    for (const m of byMonth.values())
      out.push({ day: m.day, kind: "score_passed", value: m.value });
  }
  const req = snaps.filter((s) => s.required_trophies != null);
  for (let i = 1; i < req.length; i++)
    if (req[i].required_trophies > req[i - 1].required_trophies)
      out.push({
        day: day(req[i].day),
        kind: "trophies_to_join",
        value: req[i].required_trophies,
      });
  return out.sort(
    (a, b) => a.day.localeCompare(b.day) || a.kind.localeCompare(b.kind),
  );
}

/** Month by month: war weeks, first places and members at the month's
 *  last reading, with the milestones on their months. */
function monthsOf(weeks, snaps, milestones) {
  const keys = new Set([
    ...weeks.map((w) => month(weekAt(w))),
    ...snaps.map((s) => month(s.day)),
  ]);
  return [...keys].sort().map((m) => {
    const inMonth = weeks.filter((w) => month(weekAt(w)) === m);
    const lastSnap = snaps
      .filter((s) => month(s.day) === m && s.members != null)
      .at(-1);
    return {
      month: m,
      war_weeks: inMonth.length,
      first_places: inMonth.filter((w) => w.rank === 1).length,
      ...(lastSnap ? { members: lastSnap.members } : {}),
      milestones: milestones
        .filter((x) => month(x.day) === m)
        .map(({ kind, value, day: d }) => ({
          kind,
          day: d,
          ...(value != null ? { value } : {}),
        })),
    };
  });
}

/**
 * Cards donated while in the clan: the lifetime counter's rise summed over
 * each stay, never across a gap. `reads` are the member's readings taken
 * in the clan (snapshot_date, total_donations); `stays` their memberships
 * of it (joined_observed_at, left_observed_at). A reading belongs to the
 * stay that ends on or after its day and after the previous stay's end;
 * a day a stay ended and the next began is ambiguous and is dropped. With
 * no stays given the readings are one stay. Null when no stay has two
 * readings that rose (review of #1301, 2026-12-06: a member who left and
 * rejoined had the cards they gave in another clan counted).
 */
export function donatedInStays(reads, stays) {
  const ends = [...(stays ?? [])]
    .map((s) => (s.left_observed_at == null ? null : day(s.left_observed_at)))
    .sort((a, b) => (a == null ? 1 : b == null ? -1 : a.localeCompare(b)));
  if (!ends.length || ends.at(-1) != null) ends.push(null);
  const rejoinDays = new Set(
    (stays ?? [])
      .filter((s) => s.joined_observed_at != null)
      .map((s) => day(s.joined_observed_at))
      .filter((d) => ends.includes(d)),
  );
  const firstLast = new Map();
  for (const r of reads ?? []) {
    const v = num(r.total_donations);
    if (v == null) continue;
    const d = day(r.snapshot_date);
    if (rejoinDays.has(d)) continue;
    const i = ends.findIndex((e) => e == null || d <= e);
    const fl = firstLast.get(i);
    if (!fl) firstLast.set(i, { first: v, last: v });
    else fl.last = v;
  }
  let sum = null;
  for (const { first, last } of firstLast.values())
    if (last > first) sum = (sum ?? 0) + (last - first);
  return sum;
}

/** The one line a current member gets: the first rung they clear. */
export function memberLine(m, ctx) {
  const reads = m.reads ?? [];
  const firstRead = reads[0];
  const lastRead = reads.at(-1);
  const joinedMs = ms(m.joined_observed_at);
  const observedJoin =
    !m.baseline &&
    joinedMs != null &&
    day(m.joined_observed_at) >= JOINS_OBSERVED_FROM &&
    joinedMs >= ctx.fromMs;
  const line = (rung, extra = {}) => ({
    player_tag: m.player_tag,
    rung,
    group: GROUP_OF[rung],
    ...extra,
  });
  // 1. Best trophies crossed 14,000 this year while in the clan.
  if (firstRead && lastRead) {
    const before = num(firstRead.best_trophies);
    const crossed = reads.find(
      (r) => num(r.best_trophies) >= LADDER_LIMITS.trophies,
    );
    if (before != null && before < LADDER_LIMITS.trophies && crossed)
      return line("trophy_milestone", {
        value: LADDER_LIMITS.trophies,
        month: month(crossed.snapshot_date),
      });
    // 2. A climb of 1,000+ since joining or the first read.
    const a = num(firstRead.trophies);
    const b = num(lastRead.trophies);
    if (a != null && b != null && b - a >= LADDER_LIMITS.climb)
      return line("climb", { value: b - a, from: a, to: b });
  }
  // 3. Every war week since joining, at least 8.
  const due = ctx.weeks.filter(
    (w) => joinedMs == null || ms(weekAt(w)) > joinedMs,
  );
  const played = m.war ?? new Map();
  const decks = [...played.values()].reduce((s, v) => s + v, 0);
  if (
    due.length >= LADDER_LIMITS.war_weeks &&
    due.every((w) => (played.get(w.key) ?? 0) > 0)
  )
    return line("every_war_week", { value: due.length });
  // 4. 100+ war decks in the year.
  if (decks >= LADDER_LIMITS.war_decks)
    return line("war_decks", { value: decks });
  // 5. 1,000+ cards donated (the lifetime counter's rise, in the clan:
  //    summed over each stay, never across a gap).
  const donated = donatedInStays(reads, m.stays);
  if (donated != null && donated >= LADDER_LIMITS.donated)
    return line("donated", { value: donated });
  // 6. A promotion seen this year, never a demotion.
  const changes = m.roles ?? [];
  const down = changes.some(
    (c) => (ROLE_ORDER[c.role_after] ?? 0) < (ROLE_ORDER[c.role_before] ?? 0),
  );
  const up = changes.filter(
    (c) => (ROLE_ORDER[c.role_after] ?? 0) > (ROLE_ORDER[c.role_before] ?? 0),
  );
  if (!down && up.length) {
    const last = up.at(-1);
    return line("promoted", { role: last.role_after, month: month(last.at) });
  }
  // 7. In the clan at the first read and still here, no gap.
  if (
    ctx.firstReadMs != null &&
    joinedMs != null &&
    joinedMs <= ctx.firstReadMs + DAY_MS &&
    !m.gap
  )
    return line("all_year");
  // 8. An observed join this year.
  if (
    observedJoin &&
    ctx.nowMs - joinedMs >= LADDER_LIMITS.welcome_days * DAY_MS
  )
    return line("joined", { month: month(m.joined_observed_at) });
  // 9. Under two weeks since an observed join reads as a welcome;
  //    otherwise the day the record first saw them in the clan, always
  //    true ("since <day> or before": a first sight is not a join).
  if (observedJoin) return line("welcome", { day: day(m.joined_observed_at) });
  return line("since", { day: day(m.joined_observed_at ?? ctx.from) });
}

/** The war cards: the cards in the most war decks current members played
 *  for the clan this year, the most-played deck labels, and how many
 *  members the record holds war battles for. */
function warCardsOf(uses, decks, memberCount) {
  const players = new Set(uses.map((u) => u.player_tag));
  if (players.size < CLAN_FLOORS.war_card_members) return null;
  const cards = new Map();
  const labels = new Map();
  let total = 0;
  for (const u of uses) {
    const d = decks.get(u.deck_hash);
    if (!d) continue;
    const n = Number(u.uses);
    total += n;
    for (const id of d.card_ids ?? []) cards.set(id, (cards.get(id) ?? 0) + n);
    if (d.archetype_label)
      labels.set(d.archetype_label, (labels.get(d.archetype_label) ?? 0) + n);
  }
  if (!total) return null;
  const top = [...cards]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, TOP_WAR_CARDS)
    .map(([card_id, n]) => ({ card_id, decks: n }));
  const archetypes = [...labels]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TOP_LABELS)
    .map(([label, n]) => ({ label, decks: n }));
  return {
    decks: total,
    cards: top,
    ...(archetypes.length ? { archetypes } : {}),
    members: players.size,
    of: memberCount,
  };
}

/**
 * One clan's facts for `year`, or null below the floor.
 *
 * input: { year, nowMs, clan: {clan_tag, roster_recorded_all, first_seen_at},
 *   weeks (closed war weeks in the year, oldest first, with the clan's own
 *   rank, clan_score and trophy_change), snapshots (daily clan readings in
 *   the year, oldest first), members (current members: player_tag,
 *   joined_observed_at, baseline, role), gaps (tags with an earlier stay
 *   that ended in the year), memberReads (player_snapshot_daily rows in
 *   the clan, oldest first), participation (player_tag, season_id,
 *   section_index, decks_used), roleChanges (player_tag, role_before,
 *   role_after, at), leftCount, warUses (player_tag, deck_hash, uses),
 *   decks (deck_hash to {card_ids, archetype_label}), awards }
 */
export function clanRecapFacts(input) {
  const { year, nowMs } = input;
  const { fromMs, toMs } = yearBounds(year);
  const weeks = [...(input.weeks ?? [])]
    .filter((w) => ms(weekAt(w)) >= fromMs && ms(weekAt(w)) < toMs)
    .map((w) => ({ ...w, key: `${w.season_id}:${w.section_index}` }));
  const war = warOf(weeks);
  if (!war) return null;
  const raced = weeks.filter((w) => w.rank != null || w.clan_score != null);
  const snaps = input.snapshots ?? [];
  const facts = { year, clan_tag: input.clan.clan_tag, war };
  const growth = growthOf(snaps);
  if (growth) facts.growth = growth;
  const milestones = milestonesOf(war, snaps, raced);
  if (milestones.length >= CLAN_FLOORS.milestones)
    facts.months = monthsOf(raced, snaps, milestones);

  const members = input.members ?? [];
  if (input.clan.roster_recorded_all && members.length) {
    const reads = new Map();
    for (const r of input.memberReads ?? []) {
      if (!reads.has(r.player_tag)) reads.set(r.player_tag, []);
      reads.get(r.player_tag).push(r);
    }
    const war = new Map();
    for (const p of input.participation ?? []) {
      if (!war.has(p.player_tag)) war.set(p.player_tag, new Map());
      war
        .get(p.player_tag)
        .set(`${p.season_id}:${p.section_index}`, Number(p.decks_used ?? 0));
    }
    const roles = new Map();
    for (const c of input.roleChanges ?? []) {
      if (!roles.has(c.player_tag)) roles.set(c.player_tag, []);
      roles.get(c.player_tag).push(c);
    }
    const gaps = new Set(input.gaps ?? []);
    const stays = new Map();
    for (const s of input.stays ?? []) {
      if (!stays.has(s.player_tag)) stays.set(s.player_tag, []);
      stays.get(s.player_tag).push(s);
    }
    const firstRead = snaps.length
      ? ms(`${day(snaps[0].day)}T23:59:59Z`)
      : null;
    const ctx = {
      fromMs,
      from: iso(fromMs),
      nowMs: Math.min(nowMs ?? Date.now(), toMs),
      weeks: raced,
      firstReadMs: firstRead,
    };
    const sorted = [...members].sort((a, b) =>
      a.player_tag.localeCompare(b.player_tag),
    );
    facts.lines = sorted.map((m) =>
      memberLine(
        {
          ...m,
          reads: reads.get(m.player_tag) ?? [],
          war: war.get(m.player_tag),
          roles: roles.get(m.player_tag),
          gap: gaps.has(m.player_tag),
          stays: stays.get(m.player_tag),
        },
        ctx,
      ),
    );
    facts.members_now = members.length;
    const firstSeen = day(input.clan.first_seen_at ?? iso(fromMs));
    const joinsFrom =
      firstSeen > JOINS_OBSERVED_FROM ? firstSeen : JOINS_OBSERVED_FROM;
    const joined = sorted.filter(
      (m) =>
        !m.baseline &&
        m.joined_observed_at != null &&
        day(m.joined_observed_at) >= JOINS_OBSERVED_FROM &&
        ms(m.joined_observed_at) >= fromMs,
    );
    const promotions = [];
    for (const m of sorted) {
      const up = (roles.get(m.player_tag) ?? []).filter(
        (c) =>
          c.role_after === m.role &&
          (ROLE_ORDER[c.role_after] ?? 0) > (ROLE_ORDER[c.role_before] ?? 0),
      );
      if (up.length)
        promotions.push({
          player_tag: m.player_tag,
          role: m.role,
          month: month(up.at(-1).at),
        });
    }
    facts.roster = {
      joined: {
        count: joined.length,
        players: joined.map((m) => m.player_tag),
      },
      joins_since: joinsFrom,
      promotions,
      moved_on: Number(input.leftCount ?? 0),
    };
  }

  const memberTags = new Set(members.map((m) => m.player_tag));
  const uses = (input.warUses ?? []).filter((u) =>
    memberTags.has(u.player_tag),
  );
  const warCards = warCardsOf(uses, input.decks ?? new Map(), members.length);
  if (warCards) facts.war_cards = { ...warCards, since: war.since };

  const awards = (input.awards ?? [])
    .filter((a) => memberTags.has(a.player_tag))
    .map((a) => ({
      player_tag: a.player_tag,
      award: a.award,
      ...(a.season_id != null ? { season_id: a.season_id } : {}),
      ...(a.place != null ? { place: a.place } : {}),
      day: day(a.occurred_at),
    }));
  if (awards.length) facts.awards = awards;
  return facts;
}

// ---------------------------------------------------------------- SQL

const WEEKS_SQL = `select w.season_id, w.section_index, w.is_colosseum,
          w.started_observed_at, w.finished_observed_at, w.closed_at,
          c.rank, c.clan_score, c.trophy_change
     from war_week w
     left join war_week_clan c
       on c.clan_tag = w.clan_tag and c.season_id = w.season_id
      and c.section_index = w.section_index and c.participant_clan_tag = w.clan_tag
    where w.clan_tag = $1 and ${WEEK_AT_SQL} >= $2::timestamptz and ${WEEK_AT_SQL} < $3::timestamptz
      and ${WEEK_OVER_SQL}
    order by ${WEEK_AT_SQL}, w.season_id, w.section_index`;

const SNAPS_SQL = `select day, clan_score, members, required_trophies, donations_per_week
     from clan_snapshot_daily
    where clan_tag = $1 and snapshot_kind = 'daily' and day >= $2::date and day < $3::date
    order by day`;

const CLAN_SQL = `select clan_tag, roster_recorded_all, first_seen_at from clan where clan_tag = $1`;

const MEMBERS_SQL = `select player_tag, joined_observed_at, baseline, role
     from clan_membership where clan_tag = $1 and left_observed_at is null`;

/** Current members with an earlier stay in the clan that ended in the
 *  year (a gap), and the count of players who left in the year and are
 *  not back. */
const LEFT_SQL = `select player_tag,
          bool_or(player_tag = any($4::text[])) as back
     from clan_membership
    where clan_tag = $1 and left_observed_at >= $2::timestamptz and left_observed_at < $3::timestamptz
    group by player_tag`;

/** Every stay of the current members that was open in the year, for the
 *  donations (donatedInStays). */
const STAYS_SQL = `select player_tag, joined_observed_at, left_observed_at
     from clan_membership
    where clan_tag = $1 and player_tag = any($2::text[])
      and (left_observed_at is null or left_observed_at >= $3::timestamptz)`;

const MEMBER_READS_SQL = `select player_tag, snapshot_date, trophies, best_trophies, total_donations
     from player_snapshot_daily
    where clan_tag = $1 and player_tag = any($2::text[])
      and snapshot_date >= $3::date and snapshot_date < $4::date
    order by player_tag, snapshot_date`;

const PARTICIPATION_SQL = `select wp.player_tag, wp.season_id, wp.section_index, wp.decks_used
     from war_participation wp
     join war_week w on w.clan_tag = wp.clan_tag and w.season_id = wp.season_id
                    and w.section_index = wp.section_index
    where wp.clan_tag = $1 and wp.player_tag = any($4::text[])
      and ${WEEK_AT_SQL} >= $2::timestamptz and ${WEEK_AT_SQL} < $3::timestamptz
      and ${WEEK_OVER_SQL}`;

const ROLES_SQL = `select player_tag, role_before, role_after,
          coalesce(occurred_at, window_end) as at
     from clan_event
    where clan_tag = $1 and event_type = 'role_changed' and player_tag = any($4::text[])
      and coalesce(occurred_at, window_end) >= $2::timestamptz
      and coalesce(occurred_at, window_end) < $3::timestamptz
    order by at, event_id`;

/** War decks the clan's current members played for it in the year, by
 *  the clan index (clan_tag, battle_time): a duel counts each round's
 *  deck. Boat battles are not decks a member chose for a fight. */
const WAR_USES_SQL = `select x.player_tag, coalesce(x.deck_hash, r.deck_hash) as deck_hash, count(*)::int as uses
     from battle_participant x
     left join battle_participant_round r
       on x.deck_hash is null and r.battle_id = x.battle_id and r.player_tag = x.player_tag
    where x.clan_tag = $1 and x.player_tag = any($4::text[])
      and x.battle_time >= $2::timestamptz and x.battle_time < $3::timestamptz
      and x.type = any($5::text[])
      and coalesce(x.deck_hash, r.deck_hash) is not null
    group by 1, 2`;

const DECKS_SQL = `select deck_hash, card_ids, archetype_label from deck where deck_hash = any($1::text[])`;

/** One clan's facts for `year` (or null): a few statements, each bounded
 *  by the clan and the year. */
export async function computeClanRecap(db, clanTag, year, nowMs = Date.now()) {
  const { fromMs, toMs } = yearBounds(year);
  const from = iso(fromMs);
  const to = iso(toMs);
  const q = async (sql, params) => (await db.query(sql, params)).rows;
  const [clan] = await q(CLAN_SQL, [clanTag]);
  if (!clan) return null;
  const weeks = await q(WEEKS_SQL, [clanTag, from, to]);
  if (
    weeks.filter((w) => w.rank != null || w.clan_score != null).length <
    CLAN_FLOORS.war_weeks
  )
    return null;
  const snapshots = await q(SNAPS_SQL, [
    clanTag,
    from.slice(0, 10),
    to.slice(0, 10),
  ]);
  const members = await q(MEMBERS_SQL, [clanTag]);
  const tags = members.map((m) => m.player_tag);
  const left = await q(LEFT_SQL, [clanTag, from, to, tags]);
  const memberReads = await q(MEMBER_READS_SQL, [
    clanTag,
    tags,
    from.slice(0, 10),
    to.slice(0, 10),
  ]);
  const stays = await q(STAYS_SQL, [clanTag, tags, from]);
  const participation = await q(PARTICIPATION_SQL, [clanTag, from, to, tags]);
  const roleChanges = await q(ROLES_SQL, [clanTag, from, to, tags]);
  const warUses = await q(WAR_USES_SQL, [clanTag, from, to, tags, WAR_TYPES]);
  const hashes = [...new Set(warUses.map((u) => u.deck_hash))];
  const deckRows = hashes.length ? await q(DECKS_SQL, [hashes]) : [];
  const awards = await clanAwardsGranted(db, clanTag, from, to);
  return clanRecapFacts({
    year,
    nowMs,
    clan,
    weeks,
    snapshots,
    members,
    gaps: left.filter((l) => l.back).map((l) => l.player_tag),
    leftCount: left.filter((l) => !l.back).length,
    memberReads,
    stays,
    participation,
    roleChanges,
    warUses,
    decks: new Map(deckRows.map((d) => [d.deck_hash, d])),
    awards,
  });
}

/** The followed clans (account_clan: a member's own clan or one they
 *  follow) whose recap for the year is not frozen and that this run has
 *  not computed, stalest first, as the players' (year-recap.mjs). */
const STALEST = `from (select distinct clan_tag from account_clan) c
     left join year_recap_attempt a
       on a.subject_kind = 'clan' and a.subject_tag = c.clan_tag and a.year = $1
    where (a.attempted_at is null or a.attempted_at < $2)
      and not exists (select 1 from year_recap r
                       where r.subject_kind = 'clan' and r.subject_tag = c.clan_tag
                         and r.year = $1 and r.frozen_at is not null)`;
export const CLANS_SQL = `select c.clan_tag ${STALEST}
    order by a.attempted_at asc nulls first, c.clan_tag limit $3`;
export const CLANS_REMAINING_SQL = `select count(*)::int as n ${STALEST}`;

// ------------------------------------------------- reading the reader's part

/**
 * "Your part": a reader's own player's year in the clan, computed when
 * read and never stored or shared. Weeks they played in the clan's war
 * (decks in the week), war decks, cards donated while in the clan (the
 * lifetime counter's rise within each stay, never across a gap) and weeks in the clan this year.
 * Null when the player is not a current member.
 */
export async function yourPartInClan(
  db,
  { clanTag, playerTag, year, nowMs = Date.now() },
) {
  const { fromMs, toMs } = yearBounds(year);
  const from = iso(fromMs);
  const to = iso(toMs);
  const { rows: m } = await db.query(
    `select joined_observed_at, baseline from clan_membership
      where clan_tag = $1 and player_tag = $2 and left_observed_at is null`,
    [clanTag, playerTag],
  );
  if (!m.length) return null;
  const { rows: w } = await db.query(
    `select count(*) filter (where wp.decks_used > 0)::int as weeks,
            coalesce(sum(wp.decks_used), 0)::int as decks
       from war_participation wp
       join war_week w on w.clan_tag = wp.clan_tag and w.season_id = wp.season_id
                      and w.section_index = wp.section_index
      where wp.clan_tag = $1 and wp.player_tag = $2
        and ${WEEK_AT_SQL} >= $3::timestamptz and ${WEEK_AT_SQL} < $4::timestamptz
        and ${WEEK_OVER_SQL}`,
    [clanTag, playerTag, from, to],
  );
  const { rows: reads } = await db.query(
    `select snapshot_date, total_donations
       from player_snapshot_daily
      where clan_tag = $1 and player_tag = $2 and total_donations is not null
        and snapshot_date >= $3::date and snapshot_date < $4::date
      order by snapshot_date`,
    [clanTag, playerTag, from.slice(0, 10), to.slice(0, 10)],
  );
  const { rows: stays } = await db.query(STAYS_SQL, [
    clanTag,
    [playerTag],
    from,
  ]);
  const joined = ms(m[0].joined_observed_at);
  const start = Math.max(fromMs, joined ?? fromMs);
  const end = Math.min(nowMs, toMs);
  const out = {
    player_tag: playerTag,
    war_weeks: w[0]?.weeks ?? 0,
    war_decks: w[0]?.decks ?? 0,
    weeks_in_clan: Math.max(0, Math.floor((end - start) / (7 * DAY_MS))),
    since: day(iso(start)),
  };
  const donated = donatedInStays(reads, stays);
  if (donated != null) out.donated = donated;
  return out;
}
