import {
  PLAYER_MOMENT_KINDS,
  CLAN_MEMBER_MOMENT_KINDS,
  ts,
  QUIET_RUNGS_DAYS,
  DAY_MS,
  earlierBattlesSql,
  CLAN_LEDGER_KINDS,
} from "./sources.mjs";
import { ATTESTED_FACT_KINDS } from "@elixir-mcp/contracts";

import { postReaderAllowsSql } from "@elixir-mcp/posts";

/**
 * Whether a window could hold a timeline item, without building it
 * (skip_empty, 11.7.0). A poll that finds nothing should cost one
 * statement, not a build: on 2026-10-09 the three Discord agents' polls
 * were 89% of MCP calls, 96% of them empty, each paying ~24 queries.
 *
 * One column per item source in buildTimeline, each a superset of what
 * that source can serve, so "false everywhere" proves an empty timeline
 * and "true" only means build it. A source missed here is a lost post,
 * which is worse than a slow poll: every kind in ITEM_KINDS belongs to a
 * source below, and the test walks them all. A source is checked only
 * when the caller's `kinds` keeps one of its kinds (the kinds filter
 * runs before the cap, so a kind it drops cannot change the answer);
 * `sections` is not consulted, which errs toward building.
 *
 * Two sources are time, not rows: a quiet rung is crossed when the days
 * since a battle reach it, so the check asks for a battle a rung before
 * the window with nothing after it until the rung.
 */
export const NEWS_SOURCES = {
  // buildPlayerEntry: sessions from battles learned in the window, and a
  // return, which needs one of them.
  player_battles: ["battle_session", "returned"],
  player_moments: PLAYER_MOMENT_KINDS,
  // Joins and leaves; a promotion and a war week read the clans the
  // player has been in (13.10.0).
  player_clan_moves: [
    "clan_joined",
    "clan_left",
    "member_role_changed",
    "war_week_played",
  ],
  player_quiet: ["quiet_crossed"],
  // A closed game week's form (15.3.0): the weekly run's stored readings
  // (0311), learned when it wrote them.
  player_week_form: ["week_form"],
  // highlightItems: a followed player's highlights posted or edited in
  // the window.
  player_highlights: ["battle_highlight"],
  // buildClanEntry: the ledger (role_changed is served as
  // member_role_changed), member moments, sessions and returns from
  // member battles the window learned, and quiet rungs.
  clan_ledger: [
    "member_joined",
    "member_left",
    "member_role_changed",
    "bracket_observed",
    "race_finished",
    "week_resolved",
  ],
  clan_member_moments: CLAN_MEMBER_MOMENT_KINDS,
  clan_member_battles: ["session_standout", "battle_session", "returned"],
  clan_quiet: ["quiet_crossed"],
  // accountItems serves account_<kind>; factItems the attested kinds.
  account: ["account_*"],
  attested: ATTESTED_FACT_KINDS,
};

// A poll checks one window for all its subjects. A store read checks each
// subject from its own marker and returns the tags that need rebuilding.
export async function timelineNews(
  db,
  subjects,
  {
    fromMs,
    toMs,
    accountId = null,
    kinds = null,
    lifecycle = false,
    markers = null,
  },
) {
  const wants = (source) =>
    !kinds ||
    source === "clan_lifecycle" ||
    NEWS_SOURCES[source].some((k) =>
      k === "account_*"
        ? kinds.some((x) => x.startsWith("account_"))
        : kinds.includes(k),
    );
  const players = subjects.filter((s) => s.kind === "player").map((s) => s.tag);
  const clans = subjects.filter((s) => s.kind === "clan").map((s) => s.tag);
  const comprehensive = subjects
    .filter(
      (s) =>
        s.kind === "clan" && (s.scope ?? "comprehensive") === "comprehensive",
    )
    .map((s) => s.tag);
  const from = (offset = 0) =>
    markers
      ? `to_timestamp((p.since_ms + ${offset}) / 1000.0)`
      : ts(fromMs + offset);
  // A constant lower bound lets PostgreSQL plan an indexed range on
  // created_at even when each subject has a different watermark.
  const earliest = markers ? ts(Math.min(...markers.values()) + 1) : null;
  const late =
    earlierBattlesSql(from(1), ts(toMs + 1), from(-DAY_MS)) +
    (markers ? ` and b.created_at >= ${earliest} offset 0` : "");
  const inWindow = (col) =>
    (markers ? `${col} >= ${earliest} and ` : "") +
    `${col} >= ${from(1)} and ${col} < ${ts(toMs + 1)}`;
  // A battle `r` days before the window with none after it until the rung
  // (presenceOf and the clan's battle gaps: a crossing at battle + r in
  // (from, to] whose gap is still open there). Lateral per tag and rung,
  // so each is a range on battle_participant_player_time_cover: joined
  // to the tag set with the rung's bounds, the planner scanned the whole
  // table (512 ms of a 526 ms check, live on 2026-10-10).
  const quietSql = (tagsSql) =>
    `exists (select 1 from (${tagsSql}) as t(player_tag)
       cross join unnest(array[${QUIET_RUNGS_DAYS.join(", ")}]) as r(days)
       cross join lateral (
         select bp.battle_time from battle_participant bp
          where bp.player_tag = t.player_tag
            and bp.battle_time > ${from()} - make_interval(days => r.days)
            and bp.battle_time <= ${ts(toMs)} - make_interval(days => r.days) offset 0) bp
      where not exists (select 1 from battle_participant nx
                         where nx.player_tag = t.player_tag
                           and nx.battle_time > bp.battle_time
                           and nx.battle_time <= bp.battle_time + make_interval(days => r.days)))`;
  const members = (tagsParam, extra = "") =>
    `select cm.player_tag from clan_membership cm
      where cm.clan_tag = any(${tagsParam}) and cm.joined_observed_at < ${ts(toMs + 1)}${extra}`;
  const playerMatch = markers
    ? "bp.player_tag = p.tag"
    : "bp.player_tag = any(p.players)";
  const checks = {
    // A battle played before a day ahead of the window is a late capture,
    // told at its played time (2026-11-23): asked off the created_at
    // index, as the entry reads it (earlierBattlesSql).
    player_battles:
      players.length &&
      `(exists (select 1 from battle_participant bp join battle b on b.battle_id = bp.battle_id
                where ${playerMatch}
                  and bp.battle_time >= ${from(-DAY_MS)} and bp.battle_time < ${ts(toMs + 1)}
                  and ${inWindow("b.created_at")})
        or exists (select 1 from (${late}) e
                    where exists (select 1 from battle_participant bp
                                   where bp.battle_id = e.battle_id
                                     and ${playerMatch})))`,
    player_moments:
      players.length &&
      `exists (select 1 from player_event pe
                where pe.player_tag = any(p.players) and pe.event_type = any(p.moment_kinds)
                  and ${inWindow("coalesce(pe.evidence_observed_at, pe.window_end)")})`,
    player_clan_moves:
      players.length &&
      `(exists (select 1 from clan_membership cm
                where cm.player_tag = any(p.players)
                  and ((${inWindow("cm.joined_observed_at")}) or (${inWindow("cm.left_observed_at")})))
        or exists (select 1 from clan_membership cm
                    join clan_event e on e.clan_tag = cm.clan_tag
                   where cm.player_tag = any(p.players)
                     and e.event_type = 'role_changed' and e.player_tag = cm.player_tag
                     and ${inWindow("e.window_end")})
        or exists (select 1 from war_participation wp
                    join clan_event e
                      on e.clan_tag = wp.clan_tag and e.event_type = 'week_resolved'
                     and e.war_season_id = wp.season_id and e.section_index = wp.section_index
                   where wp.player_tag = any(p.players) and wp.decks_used > 0
                     and ${inWindow("e.window_end")}))`,
    player_quiet: players.length && quietSql("select unnest(p.players)"),
    player_week_form:
      players.length &&
      `exists (select 1 from player_week_form f
                where f.player_tag = any(p.players) and ${inWindow("f.computed_at")})`,
    player_highlights:
      players.length &&
      // Observed when its words last changed: a post, or an edit (0240).
      `exists (select 1 from account_post h
                 join account au on au.account_id = h.account_id
                   and au.kind = 'person' and au.status = 'approved'
                where h.player_tag = any(p.players) and h.battle_id is not null
                  and h.status = 'visible' and ${postReaderAllowsSql("h", "p.account_id")}
                  and ${inWindow("coalesce(h.updated_at, h.created_at)")})`,
    clan_ledger:
      clans.length &&
      `exists (select 1 from clan_event e
                where e.clan_tag = any(p.clans) and e.event_type = any(p.ledger_kinds)
                  and ${inWindow("e.window_end")})`,
    clan_member_moments:
      clans.length &&
      `exists (select 1 from player_event pe
                join clan_membership cm on cm.player_tag = pe.player_tag
                 and cm.clan_tag = any(p.clans) and cm.left_observed_at is null
                where pe.event_type = any(p.clan_moment_kinds)
                  and ${inWindow("coalesce(pe.evidence_observed_at, pe.window_end)")})`,
    // Standouts and a member's sessions read battles in the clan; a return
    // reads a member's battles wherever they were played, back to the
    // deepest rung, so both are asked.
    clan_member_battles:
      clans.length &&
      `(exists (select 1 from battle b join battle_participant bp on bp.battle_id = b.battle_id
                where ${inWindow("b.created_at")}
                  and bp.battle_time > ${from(-QUIET_RUNGS_DAYS.at(-1) * DAY_MS)}
                  and bp.battle_time < ${ts(toMs + 1)}
                  and (bp.clan_tag = any(p.clans)
                       or bp.player_tag in (${members("p.clans")})))
        or exists (select 1 from (${late}) e
                    where exists (select 1 from battle_participant bp
                                   where bp.battle_id = e.battle_id
                                     and bp.clan_tag = any(p.clans))))`,
    clan_quiet:
      comprehensive.length &&
      quietSql(
        members(
          "p.comprehensive",
          ` and (cm.left_observed_at is null or cm.left_observed_at > ${from()})`,
        ),
      ),
    account:
      accountId &&
      `exists (select 1 from account_event
                where account_id = p.account_id and ${inWindow("created_at")})`,
    attested:
      (players.length || clans.length) &&
      `exists (select 1 from attested_fact f
                where ${inWindow("f.recorded_at")}
                  and ((f.subject_kind = 'clan' and f.clan_tag = any(p.clans))
                    or (f.subject_kind = 'player' and f.player_tag = any(p.players))))`,
    // With `lifecycle` (a clan's stored stories, 2026-11-26): an occasion
    // bound to a roster observation renames its ledger story
    // (firstEventIds).
    clan_lifecycle:
      lifecycle &&
      clans.length &&
      `exists (select 1 from clan_lifecycle l
                where l.clan_tag = any(p.clans) and ${inWindow("l.observed_at")})`,
  };
  const asked = Object.entries(checks).filter(([k, sql]) => sql && wants(k));
  if (markers) {
    if (!asked.length) return new Set();
    const { rows } = await db.query(
      `select p.tag from (
        select tag, since_ms,
          ${players.length ? "array[tag]" : "array[]::text[]"} as players,
          ${clans.length ? "array[tag]" : "array[]::text[]"} as clans,
          ${comprehensive.length ? "array[tag]" : "array[]::text[]"} as comprehensive,
          $3::text[] as moment_kinds,$4::text[] as ledger_kinds,
          null::uuid as account_id,$5::text[] as clan_moment_kinds
        from unnest($1::text[], $2::bigint[]) as m(tag,since_ms)
      ) p where ${asked.map(([, sql]) => `(${sql})`).join(" or ")}`,
      [
        [...markers.keys()],
        [...markers.values()],
        PLAYER_MOMENT_KINDS,
        CLAN_LEDGER_KINDS,
        CLAN_MEMBER_MOMENT_KINDS,
      ],
    );
    return new Set(rows.map((row) => row.tag));
  }
  const sources = Object.fromEntries(
    Object.keys(NEWS_SOURCES).map((k) => [k, false]),
  );
  if (lifecycle) sources.clan_lifecycle = false;
  if (asked.length) {
    const {
      rows: [row],
    } = await db.query(
      // Every parameter typed once, here (pg-param-type-from-first-use).
      `select ${asked.map(([k, sql]) => `${sql} as ${k}`).join(",\n")}
         from (select $1::text[] as players, $2::text[] as clans,
                      $3::text[] as comprehensive, $4::text[] as moment_kinds,
                      $5::text[] as ledger_kinds, $6::uuid as account_id,
                      $7::text[] as clan_moment_kinds) p`,
      [
        players,
        clans,
        comprehensive,
        PLAYER_MOMENT_KINDS,
        CLAN_LEDGER_KINDS,
        accountId,
        CLAN_MEMBER_MOMENT_KINDS,
      ],
    );
    for (const [k] of asked) sources[k] = row[k] === true;
  }
  return { any: Object.values(sources).some(Boolean), sources };
}
