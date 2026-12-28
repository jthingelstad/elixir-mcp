/**
 * The ingest pipeline — DESIGN §5.1 admission boundary, end to end:
 *
 *   result message -> validate -> gunzip/parse -> payload (content-addressed)
 *     -> receipt (append-only, idempotent vs redelivery)
 *     -> admission -> projections -> poll_state freshness/yield
 *
 * One transaction per message: a mid-payload failure must never leave a
 * battle without its participants. Freshness advances ONLY on admission
 * (elixir-bot invariant) — a rejected payload doesn't burn the subject's
 * polling window. Fetch errors retain only a bounded operational receipt,
 * never payload data; the scheduler replans.
 */

import { gunzipSync } from "node:zlib";
import { cleanPayloadNames } from "./names.mjs";
import {
  validateResultMessage,
  normalizeTag,
  isRetiredRecordingEndpoint,
} from "@elixir-mcp/contracts";
import { payloadHash } from "./hash.mjs";
import {
  stampRetry,
  completeJob,
  bulkJobWanted,
  RECORDING_CUTOVER_LOCK,
} from "@elixir-mcp/ledger";
import { followClanForPlayer } from "@elixir-mcp/claims";
import { RACE_MATCHMAKING, admissionValue, admit } from "./admission.mjs";
import { ingestBattlelog } from "./battles.mjs";
import { detectDeckSwitches } from "./deck-switch.mjs";
import { detectFirstWins } from "./card-first-win.mjs";
import { ingestClanRoster } from "./roster.mjs";
import {
  projectPlayerBadges,
  projectPlayerSnapshot,
  pinArenaMoment,
  rankedFinishAfterBattles,
} from "./snapshots.mjs";
import { refreshDailyRollups } from "./rollups.mjs";
import { isFirstRead, logFirstRead } from "./first-read.mjs";
import { projectCardCatalog, projectPlayerCards } from "./cards.mjs";
import { projectRiverRace, projectRiverRaceLog } from "./war.mjs";
import {
  projectModeSeasons,
  seasonMismatchEmf,
} from "@elixir-mcp/record/season";
import { projectClanSeries, projectPlayerProgress } from "./series.mjs";
import { projectEvents } from "./game-events.mjs";
import { recordReadFacts } from "@elixir-mcp/record/read-facts";

function subjectTag(_endpoint, entityKey) {
  if (entityKey === "GLOBAL") return null;
  try {
    return normalizeTag(entityKey);
  } catch {
    return null;
  }
}

/**
 * Ask for a profile the battle stream says is stale (0101). The observer's
 * own battles named an arena (see observerArena in battles.mjs for what
 * "own" costs) that the latest snapshot does not carry, and the snapshot
 * predates the battle: the profile has moved and the eight-hour cadence
 * would sit on it. The planner reads refresh_requested_at as a floor for
 * that one row. One outstanding request at a time - a stamp already past
 * the last admission stands until it is served - and the arena name is
 * compared through the catalog the profile poll itself maintains, so an
 * arena the catalog has never seen cannot ask for anything. The baseline
 * is the newest row of EITHER writer: since 2026-09-17 the roster writes
 * the member's arena at its own cadence and emits the arena_changed
 * moment itself (series.mjs), so a roster-fresh arena means the record
 * already knows and no profile poll is owed for it.
 */
async function requestProfileRefresh(
  db,
  playerTag,
  { arena, battle_time: battleTime },
  fetchedAt,
) {
  const { rowCount } = await db.query(
    `update poll_state ps set refresh_requested_at = $4::timestamptz
     from (select s.arena_id, s.observed_at
             from player_snapshot_daily s
            where s.player_tag = $1 and s.observed_at is not null
            order by s.observed_at desc limit 1) snap
     left join arena a on a.arena_id = snap.arena_id
     where ps.subject_tag = $1 and ps.endpoint = 'player'
       and snap.observed_at < $3::timestamptz
       and a.name is not null and a.name <> $2
       and (ps.refresh_requested_at is null
            or ps.refresh_requested_at <= coalesce(ps.last_admitted_at, 'epoch'))`,
    [normalizeTag(playerTag), arena, battleTime, fetchedAt],
  );
  return rowCount > 0;
}

/** A profile is read once a day and once after a session (2026-09-19,
 *  the session clock): a battle log that delivered battles asks for the
 *  profile when the last profile admission is more than
 *  SESSION_PROFILE_DEBOUNCE_HOURS old and no request is outstanding.
 *  The planner serves it as it serves 0101's arena request: owed now. */
const SESSION_PROFILE_DEBOUNCE_HOURS = 8;

async function requestProfileAfterSession(db, playerTag, fetchedAt) {
  const { rowCount } = await db.query(
    `update poll_state ps set refresh_requested_at = $2::timestamptz
      where ps.subject_tag = $1 and ps.endpoint = 'player'
        and coalesce(ps.last_admitted_at, 'epoch')
              < $2::timestamptz - make_interval(hours => $3)
        and (ps.refresh_requested_at is null
             or ps.refresh_requested_at <= coalesce(ps.last_admitted_at, 'epoch'))`,
    [normalizeTag(playerTag), fetchedAt, SESSION_PROFILE_DEBOUNCE_HOURS],
  );
  return rowCount > 0;
}

const PROJECTORS = {
  async player_battlelog(
    db,
    { entityKey, receiptId, payload, fetchedAt, observed, filtered },
  ) {
    // Backfill guard: a replayed OLD payload is history, not activity
    // (heat retired 2026-09-05; yield_bph is the one activity signal),
    // and it neither consults nor moves the high-water mark (0073).
    const fresh = Date.parse(fetchedAt) > Date.now() - 24 * 3600_000;
    const result = await ingestBattlelog(db, {
      observerTag: entityKey,
      receiptId,
      payload,
      highWater: fresh,
      // The collector already filtered under the lease's mark: the body
      // is the new battles only, and these counts stand in for what it
      // could no longer see in the payload.
      collectorFilter:
        Number.isInteger(observed) && Number.isInteger(filtered)
          ? { observed, filtered }
          : null,
    });
    await refreshDailyRollups(db, result.affectedPairs);
    if (fresh && result.captureAudit?.audited) {
      await db.query(
        `insert into capture_audit (receipt_id, subject_tag, gap, fetched_at)
         values ($1, $2, $3, $4) on conflict do nothing`,
        [receiptId, entityKey, result.captureAudit.gap, fetchedAt],
      );
    }
    // The session clock (2026-09-19): how many reads in a row found
    // nothing. Zero after a read that delivered battles new to THIS
    // player's log, even when a teammate's log recorded them first: they
    // are still this player playing. The planner's
    // wait is 30 min x 2^streak up to the ceiling. Replayed history is
    // not a read of the present, so it never touches the clock.
    if (fresh) {
      const delivered = result.battlesSeen - result.battlesSkipped;
      await db.query(
        `update poll_state
            set empty_streak = case when $2::int > 0 then 0
                                    else coalesce(empty_streak, 0) + 1 end
          where subject_tag = $1 and endpoint = 'player_battlelog'`,
        [entityKey, delivered],
      );
      // A session asks for the profile once (debounced to eight hours).
      if (delivered > 0)
        result.profileRefreshAfterSession = await requestProfileAfterSession(
          db,
          entityKey,
          fetchedAt,
        );
    }
    // The deck switch (0289): a live poll past a known mark that
    // delivered battles; a first log and a replay say nothing.
    if (fresh && result.priorMark && result.battlesSeen > result.battlesSkipped)
      result.deckSwitches = (
        await detectDeckSwitches(db, {
          playerTag: entityKey,
          mark: result.priorMark,
          observedAt: fetchedAt,
          receiptId,
        })
      ).written;
    // The first win with a new card (0289): the same live poll.
    if (fresh && result.priorMark && result.battlesSeen > result.battlesSkipped)
      result.cardFirstWins = (
        await detectFirstWins(db, {
          playerTag: entityKey,
          mark: result.priorMark,
          observedAt: fetchedAt,
          receiptId,
        })
      ).written;
    // A Master I season finish waiting on its Ranked battle (#1111).
    if (fresh && result.priorMark && result.battlesSeen > result.battlesSkipped)
      await rankedFinishAfterBattles(db, {
        playerTag: entityKey,
        observedAt: fetchedAt,
        receiptId,
      });
    // The observer's battles named an arena (0101): if the snapshot does
    // not know it yet, the profile is owed a read now, not in eight hours.
    if (fresh && result.arenaEvidence) {
      result.profileRefreshRequested = await requestProfileRefresh(
        db,
        entityKey,
        result.arenaEvidence,
        fetchedAt,
      );
      // The roster usually sees the arena before the log delivers the
      // promoting battle: an estimated arena_changed for this arena
      // gains its battle now, once (snapshots.mjs).
      result.arenaMomentPinned = await pinArenaMoment(db, {
        playerTag: entityKey,
        arenaName: result.arenaEvidence.arena,
        fetchedAt,
      });
    }
    // Yield signal (0017): battles-per-hour EWMA. Since the session clock
    // (2026-09-19) no cadence reads it; the planner still ranks eligible
    // work by it under a starved budget. Rounded, or the numeric gains a
    // digit a poll (it had passed a thousand by 2026-12). Hours are measured from the
    // last admission; replayed history is excluded (backfill guard).
    if (fresh) {
      await db.query(
        `update poll_state set yield_bph =
           case when yield_bph is null then obs.bph
                else round(0.7 * yield_bph + 0.3 * obs.bph, 6) end
         from (select
             $2::numeric / greatest(
               extract(epoch from ($3::timestamptz - coalesce(
                 (select last_admitted_at from poll_state
                  where subject_tag = $1 and endpoint = 'player_battlelog'),
                 $3::timestamptz - interval '1 hour'))) / 3600.0,
               0.25) as bph) obs
         where subject_tag = $1 and endpoint = 'player_battlelog'`,
        [entityKey, result.battlesInserted, fetchedAt],
      );
    }
    return result;
  },
  async clan(db, { entityKey, receiptId, payload, fetchedAt }) {
    const { rows } = await db.query(
      `select last_admitted_at from poll_state where subject_tag = $1 and endpoint = 'clan'`,
      [entityKey],
    );
    const windowStart = rows[0]?.last_admitted_at?.toISOString() ?? null;
    const result = await ingestClanRoster(db, {
      payload,
      observedAt: fetchedAt,
      windowStart,
      receiptId,
    });
    // The series half (2026-09-17): the clan's day row and the roster
    // columns of every member's own snapshot row. Same function the
    // archive backfill calls; a roster poll that moved fifty members'
    // trophies is worth fifty facts.
    const series = await projectClanSeries(db, {
      payload,
      observedAt: fetchedAt,
      receiptId,
    });
    result.series = series;
    result.facts += series.facts;
    // The clan cadence's two inputs (2026-09-11), stamped on the clan's
    // own poll_state row the way the battlelog stamps yield_bph: hint is
    // liveliness now (active: three or more members in the game this
    // hour; idle: someone in the last day; asleep: nobody), yield_bph is
    // the EWMA of membership events per hour (joins, departures, role
    // changes) over the window since the last admission. Replayed
    // history stamps nothing.
    const fresh = Date.parse(fetchedAt) > Date.now() - 24 * 3600_000;
    if (fresh && !result.skipped) {
      const liveliness =
        result.activeNow >= 3
          ? "active"
          : result.seen24h >= 1
            ? "idle"
            : "asleep";
      const hours = windowStart
        ? Math.max(
            (Date.parse(fetchedAt) - Date.parse(windowStart)) / 3600_000,
            1 / 60,
          )
        : null;
      const events = result.joined + result.departed + result.roleChanged;
      // Upsert: the freshness stamp that creates the row runs after the
      // projector, so a clan's first admission has no row yet.
      await db.query(
        `insert into poll_state (subject_tag, endpoint, hint, yield_bph)
         values ($1, 'clan', $2, $3::numeric)
         on conflict (subject_tag, endpoint) do update set
           hint = excluded.hint,
           yield_bph = case
             when $3::numeric is null then poll_state.yield_bph
             when poll_state.yield_bph is null then $3::numeric
             else round(0.7 * poll_state.yield_bph + 0.3 * $3::numeric, 6) end`,
        [entityKey, liveliness, hours === null ? null : events / hours],
      );
    }
    return result;
  },
  async player(db, { entityKey, receiptId, payload, fetchedAt, moments }) {
    // Identity refresh + clan auto-follow stamp (§4.2).
    let clanTag = null;
    if (payload.clan?.tag) {
      try {
        clanTag = normalizeTag(payload.clan.tag);
      } catch {
        clanTag = null;
      }
    }
    // The badge belongs to the CLAN. Keep the newest non-null we have seen
    // rather than letting a payload without one erase it, and leave alone a
    // row it would not change: clanmates' profiles queued on it. Outside the
    // try above: a statement that fails has ended the transaction, and the
    // door retries a deadlock only when it sees one.
    if (clanTag)
      await db.query(
        `insert into clan (clan_tag, name, badge_id)
         select $1::text, $2::text, $3::int
         where not exists (
           select 1 from clan
           where clan_tag = $1::text
             and ($3::int is null or badge_id is not distinct from $3::int))
         on conflict (clan_tag) do update set badge_id = excluded.badge_id
         where excluded.badge_id is not null
           and clan.badge_id is distinct from excluded.badge_id`,
        [clanTag, payload.clan.name ?? null, payload.clan.badgeId ?? null],
      );
    // Observation-time semantics so replayed old payloads can never
    // regress identity: stamps apply only when this observation is the
    // newest; first/last_seen bracket honestly.
    const { rowCount: identityMoved } = await db.query(
      `insert into player (player_tag, name, last_known_clan_tag, first_seen_at, last_seen_at, last_known_clan_role)
       values ($1, $2, $3, $4, $4, $5)
       on conflict (player_tag) do update
         set name = case when $4 >= player.last_seen_at
                         then coalesce(excluded.name, player.name) else player.name end,
             last_known_clan_tag = case when $4 >= player.last_seen_at
                         then coalesce(excluded.last_known_clan_tag, player.last_known_clan_tag)
                         else player.last_known_clan_tag end,
             last_known_clan_role = case when $4 >= player.last_seen_at
                         then excluded.last_known_clan_role
                         else player.last_known_clan_role end,
             first_seen_at = least(player.first_seen_at, $4),
             last_seen_at = greatest(player.last_seen_at, $4)
       -- Only when the identity moves, or the sighting is a DAY stale:
       -- a profile poll that changed nothing must not rewrite the row
       -- (1.4M updates on 157k rows before 2026-09-11; hourly touches
       -- were still 6.6k updates an hour on 2026-09-12). Safe for the
       -- ordering above: an identity change always stamps last_seen_at
       -- exactly, so an older payload can never pass the $4 >= guard
       -- past a newer name; only the no-change touch is coarse.
       where $4 < player.last_seen_at
          or player.name is distinct from coalesce(excluded.name, player.name)
          or player.last_known_clan_tag is distinct from
             coalesce(excluded.last_known_clan_tag, player.last_known_clan_tag)
          or player.last_known_clan_role is distinct from excluded.last_known_clan_role
          or player.first_seen_at > $4
          or player.last_seen_at < $4::timestamptz - interval '1 day'`,
      // The role is the player's own account of their standing in the
      // clan they are in NOW. Unlike the tag it is not coalesced: a
      // player who left has no role, and saying so is the honest read.
      [
        entityKey,
        payload.name ?? null,
        clanTag,
        fetchedAt,
        clanTag ? (payload.role ?? null) : null,
      ],
    );
    // Private membership evidence has its own precise source stamp. Retained
    // last-known tags cannot represent absence; the cache is not a projection.
    // Malformed optional clan objects and same-time conflicts remain unknown.
    const membershipState =
      payload.clan == null
        ? "none"
        : typeof payload.clan === "object" &&
            !Array.isArray(payload.clan) &&
            clanTag
          ? "member"
          : "unknown";
    await db.query(
      `insert into player_profile_membership as prior
         (player_tag, state, observed_at, clan_tag, clan_observed_at)
       values ($1, $2, $3, $4, $3)
       on conflict (player_tag) do update set
         state = case when prior.observed_at = excluded.observed_at then 'unknown' else excluded.state end,
         clan_tag = case when prior.observed_at = excluded.observed_at then null else excluded.clan_tag end,
         observed_at = excluded.observed_at,
         clan_observed_at = excluded.observed_at
       where prior.observed_at < excluded.observed_at
          or (prior.observed_at = excluded.observed_at and prior.state <> 'unknown'
              and (prior.state is distinct from excluded.state
                   or (prior.clan_observed_at = prior.observed_at
                       and prior.clan_tag is distinct from excluded.clan_tag)))`,
      [
        entityKey,
        membershipState,
        fetchedAt,
        membershipState === "member" ? clanTag : null,
      ],
    );
    // This observation stamp earns no collector fact credit.
    // Tenure from the YearsPlayed badge (0024): level = completed years,
    // progress = account age in days. Absent badge = UNKNOWN (verified
    // absent on 4+year accounts too) - never write zero, never null-out
    // a previously known value on an absent read.
    const yearsBadge = (payload.badges ?? []).find(
      (b) => b?.name === "YearsPlayed",
    );
    if (yearsBadge && Number.isFinite(Number(yearsBadge.level))) {
      await db.query(
        `update player set years_played = $2, account_age_days = $3
         where player_tag = $1
           and (years_played is distinct from $2 or account_age_days is distinct from $3)`,
        [
          entityKey,
          Number(yearsBadge.level),
          Number.isFinite(Number(yearsBadge.progress))
            ? Number(yearsBadge.progress)
            : null,
        ],
      );
    }
    const badges = await projectPlayerBadges(db, {
      playerTag: entityKey,
      payload,
      fetchedAt,
      moments,
    });
    const snapshot = await projectPlayerSnapshot(db, {
      playerTag: entityKey,
      payload,
      fetchedAt,
      receiptId,
      moments,
    });
    // The collection (0076): cards and tower troops, levels on the
    // display scale, with card_unlocked / card_leveled nods.
    const cards = await projectPlayerCards(db, {
      playerTag: entityKey,
      payload,
      fetchedAt,
      moments,
    });
    // The side-mode season keys the profile carries (0104), verbatim,
    // and the buckets' values as a series (0129).
    const modes = await projectModeSeasons(db, { payload, fetchedAt });
    const progress = await projectPlayerProgress(db, {
      playerTag: entityKey,
      payload,
      observedAt: fetchedAt,
    });
    return {
      projected: "player",
      clanTag,
      snapshot,
      cardsChanged: cards.changed,
      progress,
      facts:
        identityMoved +
        badges.changed +
        cards.changed +
        modes.changed +
        snapshot.facts +
        progress.facts,
    };
  },
  async currentriverrace(db, { entityKey, payload, fetchedAt }) {
    // Cadence hint (0017, its own column since 0110): the payload names
    // the period type; war days poll tight, training days relax — no
    // inference required, and no check on the API's enum.
    if (payload.periodType) {
      await db.query(
        `update poll_state set period_type = $2
         where subject_tag = $1 and endpoint = 'currentriverrace'
           and period_type is distinct from $2`,
        [entityKey, payload.periodType],
      );
    }
    // Split timing: the census showed this projector at seconds and the
    // first fix (0015) missed — attribute before optimizing again. The
    // war-key stamper that followed it retired with 0105: a battle's
    // week and day are its battle_time on the war_period grid.
    const t0 = Date.now();
    const race = await projectRiverRace(db, {
      clanTag: entityKey,
      payload,
      fetchedAt,
    });
    return {
      ...race,
      phase_race_ms: Date.now() - t0,
    };
  },
  async riverracelog(db, { entityKey, payload, emitMetrics }) {
    const log = await projectRiverRaceLog(db, { clanTag: entityKey, payload });
    // The season row's derived war number against the API's own (0104):
    // a mismatch is one EMF count for the alarm and the receipt's
    // projection carries it; nothing is relabelled.
    for (const m of log.season_mismatches ?? []) {
      console.error("season_war_id_mismatch", JSON.stringify(m));
      emitMetrics?.(`${seasonMismatchEmf(m)}\n`);
    }
    return log;
  },
  async events(db, { payload, fetchedAt }) {
    return projectEvents(db, { payload, fetchedAt });
  },
  async cards(db, { payload, fetchedAt }) {
    // The catalog is a table (0076); cards_catalog and the resources door
    // read it there, never the payload cache.
    const { changed } = await projectCardCatalog(db, { payload, fetchedAt });
    return { projected: "cards", changed, facts: changed };
  },
};

/**
 * S3 archive key for one payload: Hive-partitioned by
 * endpoint/entity/fetch date so Athena and DuckDB read the layout with
 * no catalog crawl. Content-addressed — the hash rides the filename.
 */
/** Every endpoint the archive holds: each projector's payloads are
 *  archived under payloads/endpoint=<key>/ before they are projected.
 *  The Glue table's partition enum (infra/template.yaml) is pinned to
 *  this list by a test. */
export const ARCHIVED_ENDPOINTS = Object.freeze(Object.keys(PROJECTORS));

export function archiveKey(endpoint, entityKey, fetchedAt, hash) {
  const entity = entityKey.replace(/^#/, "");
  const dt = fetchedAt.slice(0, 10);
  const stamp = fetchedAt.replace(/[-:]/g, "").replace(/\.\d+/, "");
  return `payloads/endpoint=${endpoint}/entity=${entity}/dt=${dt}/${stamp}-${hash.slice(0, 16)}.json.gz`;
}

/**
 * Process one result envelope, which the collector door builds and
 * ingests inline since 0040 (there is no results queue). Owns its
 * transaction and rolls it back before rethrowing, so the door may run
 * the same envelope again. `deps.archive` (optional) is the S3 payload
 * archive: NEW payload content is put before commit, so a committed row
 * always has its S3 twin (an orphan object from a rolled-back txn is
 * harmless; the reverse is not). A put failure throws: the door answers
 * 500, the lease expires and the job is refetched. The archive is part
 * of admission, not best-effort.
 * @returns {{outcome: string, [k: string]: unknown}}
 */
// Bound on the DECOMPRESSED body (issue #4). The largest legitimate CR
// payloads encountered during legacy imports established this conservative
// bound. Retired leaderboard endpoints refuse before parsing. 16 MiB is a
// hard ceiling against a broken submission expanding past the web API
// Lambda's 512 MB. Enforced
// inside zlib, before any string or JSON work.
const MAX_DECOMPRESSED_BYTES = 16 * 1024 * 1024;

/** Liveness for the submitting collector; false when it is unknown or
 *  revoked (§4.6: revocation is real because ingest stops listening). */
async function touchGateway(db, msg, rawMessage) {
  const { rows } = await db.query(
    `update gateway set last_heartbeat_at = now(),
            last_seen_sha = coalesce($2, last_seen_sha)
     where gateway_id::text = $1 and status <> 'revoked'
     returning status`,
    [msg.gateway_id, rawMessage?.gateway_sha ?? null],
  );
  return rows.length > 0;
}

/** API receipts remain one row per HTTP 200 (§4.3), but a non-200 must
 *  leave a compact, no-payload operational receipt. Otherwise a planned
 *  board that never admits is indistinguishable from a collector that
 *  never received the work. Freshness still does not move. */
async function recordFetchError(db, msg) {
  const kind = msg.error?.kind ?? "unknown";
  const { rowCount: recorded } = await db.query(
    `insert into collector_fetch_error
       (job_id, gateway_id, endpoint, entity_key, fetched_at, http_status, error_kind)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (gateway_id, endpoint, entity_key, fetched_at) do nothing`,
    [
      Number.isInteger(msg.job_id) ? msg.job_id : null,
      msg.gateway_id,
      msg.job.endpoint,
      msg.job.entity_key,
      msg.fetched_at,
      Number.isInteger(msg.http_status) ? msg.http_status : null,
      kind,
    ],
  );
  return { kind, recorded };
}

/** Gunzip inside the bound, parse, and admit. */
function decodeAndAdmit(msg) {
  let payload;
  let rawText;
  let sentHash;
  let tooLarge = false;
  try {
    rawText = gunzipSync(Buffer.from(msg.body_gzip_b64, "base64"), {
      maxOutputLength: MAX_DECOMPRESSED_BYTES,
    }).toString("utf8");
    const sent = JSON.parse(rawText);
    // The hash names what the game sent, which is what the archive keeps and
    // a replay verifies. Only what is projected loses its markup.
    sentHash = payloadHash(sent);
    payload = cleanPayloadNames(sent);
  } catch (err) {
    // zlib aborts at the bound with ERR_BUFFER_TOO_LARGE — a deliberate,
    // observable rejection, not an allocation.
    tooLarge = err?.code === "ERR_BUFFER_TOO_LARGE";
    payload = undefined;
  }
  const endpoint = msg.job.endpoint;
  const entityKey =
    subjectTag(endpoint, msg.job.entity_key) ?? msg.job.entity_key;
  const admission =
    payload === undefined
      ? {
          ok: false,
          errors: [tooLarge ? "body:too_large" : "body:unparseable"],
        }
      : admit(endpoint, payload, entityKey, { fetchedAt: msg.fetched_at });
  return {
    payload,
    rawText,
    sentHash,
    tooLarge,
    endpoint,
    entityKey,
    admission,
  };
}

/** How long a fetch-only result is kept for its caller's next ask. The
 *  reader takes only one inside the API's cache window (60 to 120 s). */
const FETCH_ONLY_KEEP = "1 hour";

/**
 * live_fetch's result (Jamie, 2026-10-08: "live_fetch should ONLY live
 * fetch and not record data"; 0209). The payload is admitted, so a
 * malformed body is still refused, then held in `live_fetch_result` for
 * the caller's next ask, and nothing else is written: no api_payload,
 * api_receipt or S3 archive object (no replay can project it later), no
 * projection, no poll_state freshness or retry, no clan follow, no
 * collector point. A failed fetch leaves its operational receipt
 * (collector_fetch_error) and owes the subject no retry.
 */
async function processFetchOnly(db, rawMessage, msg, t0, deps) {
  if (!Number.isInteger(msg.job_id))
    return { outcome: "bad_message", errors: ["job_id:missing"] };
  if (!(await touchGateway(db, msg, rawMessage)))
    return { outcome: "gateway_refused", gateway_id: msg.gateway_id };
  const decoded = msg.status === "ok" ? decodeAndAdmit(msg) : null;
  const leased = deps.leaseAttempt != null;
  await db.query("begin");
  try {
    if (leased) {
      // Serialize with recordOpenJob. Releasing the row before the
      // recording path also keeps archive I/O outside this transaction.
      const {
        rows: [current],
      } = await db.query(
        `select record from job where job_id=$1 and leased_by=$2
           and attempts=$3 and status='leased' for update`,
        [msg.job_id, msg.gateway_id, deps.leaseAttempt],
      );
      if (!current || current.record) {
        await db.query("rollback");
        if (!current) return { outcome: "bad_lease" };
        return processResult(
          db,
          { ...rawMessage, job: { ...rawMessage.job, record: true } },
          deps,
        );
      }
      if (
        !(await completeJob(db, {
          jobId: msg.job_id,
          gatewayId: msg.gateway_id,
          attempt: deps.leaseAttempt,
        }))
      ) {
        await db.query("rollback");
        return { outcome: "bad_lease" };
      }
    }
    if (!decoded) {
      const { kind } = await recordFetchError(db, msg);
      await db.query("commit");
      return {
        outcome: "fetch_error",
        kind,
        fetch_only: true,
        ...(leased ? { leaseCompleted: true } : {}),
      };
    }
    const { payload, endpoint, entityKey, admission } = decoded;
    const { rowCount } = await db.query(
      `insert into live_fetch_result
         (job_id, endpoint, entity_key, fetched_at, gateway_id, admission, admission_errors, payload_json)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (job_id) do nothing`,
      [
        msg.job_id,
        endpoint,
        entityKey,
        msg.fetched_at,
        msg.gateway_id,
        admissionValue(admission),
        admission.errors?.length
          ? admission.errors.map((e) => String(e))
          : null,
        // A race in matchmaking is the caller's answer too: the body
        // says "no race yet", so live_fetch serves it as the API's own.
        admission.ok || admission.state === RACE_MATCHMAKING
          ? JSON.stringify(payload)
          : null,
      ],
    );
    if (rowCount === 0) {
      await db.query("commit");
      return {
        outcome: "duplicate",
        fetch_only: true,
        ...(leased ? { leaseCompleted: true } : {}),
      };
    }
    await db.query(
      `delete from live_fetch_result
       where fetched_at < now() - interval '${FETCH_ONLY_KEEP}'`,
    );
    if (admission.ok)
      await db.query(
        `update gateway set last_success_at = now() where gateway_id::text = $1`,
        [msg.gateway_id],
      );
    await db.query("commit");
  } catch (err) {
    await db.query("rollback").catch(() => {});
    throw err;
  }
  const { admission } = decoded;
  return {
    outcome: admissionValue(admission),
    ...(leased ? { leaseCompleted: true } : {}),
    fetch_only: true,
    timings: { total_ms: Date.now() - t0 },
    ...(admission.errors?.length ? { errors: admission.errors } : {}),
  };
}

export async function processResult(db, rawMessage, deps = {}) {
  const t0 = Date.now();
  const validated = validateResultMessage(rawMessage);
  if (!validated.ok)
    return { outcome: "bad_message", errors: validated.errors };
  const msg = validated.msg;
  // Refuse before parsing or archiving, including old leases and replays.
  if (isRetiredRecordingEndpoint(msg.job.endpoint))
    return { outcome: "retired", endpoint: msg.job.endpoint };
  // live_fetch only fetches (Jamie, 2026-10-08; 0209): its result waits
  // for the caller outside the record, so it takes no recording lock.
  if (msg.job.record === false)
    return processFetchOnly(db, rawMessage, msg, t0, deps);
  const fleetBulk = msg.job.lane === "bulk" && msg.job_id != null;
  // A session lock spans error receipts and the archive/projection transaction.
  // Every lane and jobless import participates: original fetch time and
  // allocated receipt IDs cannot establish a commit boundary alone.
  // The cutover's exclusive transaction lock drains every earlier admission.
  // Fleet submissions waiting behind it recheck authority after it commits.
  await db.query("select pg_advisory_lock_shared(hashtext($1))", [
    RECORDING_CUTOVER_LOCK,
  ]);
  try {
    if (fleetBulk && !(await bulkJobWanted(db, msg.job)))
      return { outcome: "retired", reason: "recording_stopped" };
    return await processRecordedResult(db, rawMessage, msg, deps, t0);
  } finally {
    await db.query("select pg_advisory_unlock_shared(hashtext($1))", [
      RECORDING_CUTOVER_LOCK,
    ]);
  }
}

async function processRecordedResult(db, rawMessage, msg, deps, t0) {
  // Phase timings include any wait for the recording cutover lock.
  const timings = {};
  const mark = (key, since) => {
    timings[key] = (timings[key] ?? 0) + (Date.now() - since);
    return Date.now();
  };
  // Lifecycle enforcement (§4.6): revocation is real because ingest stops
  // listening. Unknown ids die here too — cheaper than an FK throw + retry.
  // Any valid message proves liveness; success is stamped on admission below.
  if (!(await touchGateway(db, msg, rawMessage))) {
    return { outcome: "gateway_refused", gateway_id: msg.gateway_id };
  }

  if (msg.status !== "ok") {
    const { kind, recorded } = await recordFetchError(db, msg);
    // Owe the subject a retry in minutes rather than a cadence (0188;
    // review 2026-09-27 §2.6). Not for a 404: the planner's not-found
    // hold owns that answer. Only for a newly recorded error, so a
    // redelivered message does not spend a second try.
    if (recorded === 1 && msg.http_status !== 404) {
      const subject =
        msg.job.entity_key === "GLOBAL"
          ? "GLOBAL"
          : subjectTag(msg.job.endpoint, msg.job.entity_key);
      if (subject)
        await stampRetry(
          db,
          [{ endpoint: msg.job.endpoint, subject_tag: subject }],
          msg.fetched_at,
        );
    }
    return { outcome: "fetch_error", kind };
  }

  let t = mark("gateway_ms", t0);
  const {
    payload,
    rawText,
    sentHash,
    tooLarge,
    endpoint,
    entityKey,
    admission,
  } = decodeAndAdmit(msg);
  const hash =
    payload === undefined
      ? payloadHash(tooLarge ? msg.body_gzip_b64 : (rawText ?? ""))
      : sentHash;
  t = mark("parse_admit_ms", t);

  await db.query("begin");
  try {
    if (payload !== undefined) {
      // xmax = 0 marks a genuine insert (vs the dedup update path):
      // only NEW content goes to the S3 archive — content-identical
      // refetches add a receipt, never an object.
      //
      // The JSON column is a cache for a reader that is waiting on this
      // exact payload, and the only such reader is live_fetch, on the
      // live lane, within seconds (0071/0072 made it a two-hour cache;
      // 2026-09-11: every bulk payload was still written to TOAST and
      // nulled two hours later for nobody - ~60 KB per profile poll).
      // A LANE rule, not an endpoint one: bulk payloads keep the hash
      // row for dedup and go to S3; every product-facing datum has its
      // own projection, and tools never read this column.
      const cacheJson = msg.job.lane === "live";
      const {
        rows: [payloadRow],
      } = await db.query(
        `insert into api_payload (endpoint, entity_key, payload_hash, payload_json, first_fetched_at)
         values ($1, $2, $3, $4, $5)
         on conflict (endpoint, entity_key, payload_hash)
           do update set last_fetched_at = now(),
             -- A live refetch of content the sweep has already nulled
             -- puts it back for live_fetch to read.
             payload_json = coalesce(api_payload.payload_json, excluded.payload_json)
         returning (xmax = 0) as fresh_content`,
        // first_fetched_at is the COLLECTOR's fetch time, not ingest
        // now(): the S3 archive key below is built from it, and the
        // weekly sweep reconstructs that key from this column — the
        // two must agree or every twin lookup misses (sol-6 finding 6).
        [
          endpoint,
          entityKey,
          hash,
          cacheJson ? JSON.stringify(payload) : null,
          msg.fetched_at,
        ],
      );
      if (payloadRow.fresh_content && deps.archive) {
        await deps.archive.put(
          archiveKey(endpoint, entityKey, msg.fetched_at, hash),
          Buffer.from(msg.body_gzip_b64, "base64"),
        );
        t = mark("archive_ms", t);
      }
    }

    const { rows: receiptRows } = await db.query(
      `insert into api_receipt
         (endpoint, entity_key, fetched_at, payload_hash, gateway_id, admission, admission_errors, job_id, observed, filtered, api_bytes)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       on conflict (gateway_id, endpoint, entity_key, fetched_at) do nothing
       returning receipt_id`,
      [
        endpoint,
        entityKey,
        msg.fetched_at,
        hash,
        msg.gateway_id,
        admissionValue(admission),
        admission.errors?.length
          ? admission.errors.map((e) => String(e))
          : null,
        Number.isInteger(msg.job_id) ? msg.job_id : null,
        Number.isInteger(msg.observed) ? msg.observed : null,
        Number.isInteger(msg.filtered) ? msg.filtered : null,
        Number.isInteger(msg.api_bytes) ? msg.api_bytes : null,
      ],
    );
    if (receiptRows.length === 0) {
      await db.query("rollback");
      return { outcome: "duplicate", timings };
    }
    const receiptId = receiptRows[0].receipt_id;
    t = mark("store_ms", t);

    let projection = null;
    // deps.skipProjection: receipt and archive only. The roster history
    // replay (2026-09-15) needs old clan payloads on the record - receipts
    // under the backfill gateway, bodies in S3 - without running the
    // membership state machine, which only runs forward: an old roster
    // diffed against today's open rows is six months of false joins.
    if (admission.ok && !deps.skipProjection) {
      const projector = PROJECTORS[endpoint];
      projection = await projector(db, {
        entityKey,
        receiptId,
        payload,
        fetchedAt: msg.fetched_at,
        observed: msg.observed,
        filtered: msg.filtered,
        // EMF on stdout, the scheduler's pattern: injectable, never
        // awaited on a network, default the process's own stdout.
        emitMetrics: deps.emitMetrics ?? ((line) => process.stdout.write(line)),
        // A replay writes rows and never moments (deps.moments false).
        moments: deps.moments !== false,
      });
      t = mark("project_ms", t);
    }
    if (admission.ok) {
      // What the fetch was worth (0077): the projection's own count of
      // rows it inserted or changed, and the transaction's wall time so
      // far.
      const facts = Number.isInteger(projection?.facts) ? projection.facts : 0;
      await db.query(
        `update api_receipt set new_facts = $2, ingest_ms = $3 where receipt_id = $1`,
        [receiptId, facts, Date.now() - t0],
      );
      await db.query(
        `update gateway set last_success_at = now() where gateway_id::text = $1`,
        [msg.gateway_id],
      );

      // The read's own fact, kept a year while its receipt goes at 28
      // days (0259): roster and events reads by day, battle-log stretches
      // of a day or more unread. Before poll_state moves: the battle-log
      // stretch is measured from the read before this one.
      await recordReadFacts(db, {
        endpoint,
        entityKey,
        fetchedAt: msg.fetched_at,
        gatewayId: msg.gateway_id,
      });

      // Freshness advances on admission only. GLOBAL (the card catalog)
      // is a subject too — without this it replans on cadence alone and
      // a failed fetch waits a full day. An admission also settles any
      // retry a failed fetch was owed (0188).
      const subject =
        msg.job.entity_key === "GLOBAL"
          ? "GLOBAL"
          : subjectTag(endpoint, msg.job.entity_key);
      if (subject) {
        await db.query(
          `insert into poll_state (subject_tag, endpoint, last_admitted_at)
           values ($1, $2, $3)
           on conflict (subject_tag, endpoint)
             do update set last_admitted_at =
               greatest(coalesce(poll_state.last_admitted_at, 'epoch'), excluded.last_admitted_at),
               retry_at = null, retry_tries = 0`,
          [subject, endpoint, msg.fetched_at],
        );
      }
    }

    await db.query("commit");
    mark("commit_ms", t);
    // The primary player's clan (Jamie, 2026-10-08): once a profile says
    // which clan a person's primary is in, their account follows it. After
    // the commit, in its own transaction and never thrown: the admission
    // stands whatever the follow decides. A replay writes rows, not
    // decisions (deps.moments false), so it follows nothing.
    if (
      endpoint === "player" &&
      admission.ok &&
      !deps.skipProjection &&
      deps.moments !== false
    )
      await followClanForPlayer(db, entityKey, { via: "profile" }).catch(
        (err) =>
          console.error("primary_clan_follow_failed", entityKey, err?.message),
      );
    // A timeline cross-posted to Discord (0213, Jamie 2026-10-10: "event
    // driven, WHEN items arrive in the timeline"): an admission that
    // wrote facts wakes the accounts whose timeline its subject reaches.
    // After the commit and never thrown, like the follow; a replay wakes
    // nobody. The wake is the collector's to inject (syndication reads
    // the timeline, which reads this package).
    if (
      deps.wake &&
      admission.ok &&
      !deps.skipProjection &&
      deps.moments !== false &&
      (projection?.facts ?? 0) > 0
    ) {
      const tag = subjectTag(endpoint, msg.job.entity_key);
      if (tag)
        await Promise.resolve()
          .then(() => deps.wake(db, tag))
          .catch((err) =>
            console.error("timeline_wake_failed", tag, err?.message),
          );
    }
    // How long a newly tracked player waited for this (first-read.mjs):
    // only when the projection says it was the tag's first profile or
    // battle log, after the commit, and never thrown. A replay is not a
    // first read of the present.
    if (
      admission.ok &&
      !deps.skipProjection &&
      deps.moments !== false &&
      isFirstRead(endpoint, projection)
    )
      await logFirstRead(
        db,
        {
          endpoint,
          entityKey,
          jobId: msg.job_id,
          lane: msg.job.lane,
        },
        deps.firstReadLog,
      );
    timings.total_ms = Date.now() - t0;
    // A race in matchmaking (RACE_MATCHMAKING) is neither: no projection,
    // no freshness, no collector charge; the planner reads it again.
    return {
      outcome: admissionValue(admission),
      receiptId,
      timings,
      ...(admission.ok
        ? { projection }
        : admission.errors?.length
          ? { errors: admission.errors }
          : {}),
    };
  } catch (err) {
    await db.query("rollback").catch(() => {});
    throw err;
  }
}
