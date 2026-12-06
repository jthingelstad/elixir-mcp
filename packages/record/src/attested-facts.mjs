/**
 * Attested facts (Jamie, 2026-09-25): what a person did in a clan, and
 * what Clan computed from a clan's rules. Kept apart from the game record
 * and labelled; see @elixir-mcp/contracts `facts.ts` for the types and
 * who may see each.
 *
 *   Clan, as the signed-in person     writeClanFactInClan,
 *                                     removeClanFactInClan
 *   Clan's morning run, as Elixir     writeClanFactBySystem,
 *                                     removeClanFactBySystem (award
 *                                     standings, attesters ["app"])
 *
 * Clan is part of Elixir (Jamie, 2026-11-12), so a clan fact has no door
 * of its own: /api/v1 lost its clan fact routes in JSON API 4.0.0. The
 * player facts a family app once wrote on its integration key (Elixir
 * Drop's historical personal records) stay readable. Drop's game queue
 * adds one player fact per authorized completion (recordDropGame).
 *
 * A clan fact is attested by the person's VERIFIED player in that clan,
 * with the role the record holds for it now; the type names the roles
 * that may attest it. The app's own id (`ref`) makes a retry the same
 * fact and a correction replace it.
 */

import {
  ATTESTED_FACT_TYPES,
  ATTESTED_SOURCE_NAMES,
  LEADER_MESSAGE_ROLES,
  normalizeTag,
} from "@elixir-mcp/contracts";

class FactError extends Error {
  constructor(status, code, detail) {
    super(detail ?? code);
    this.status = status;
    this.code = code;
  }
}

const ROLE_RANK = { member: 0, elder: 1, coLeader: 2, leader: 3 };
/** How far an app may date a fact: an hour ahead of the clock (skew),
 *  a year behind it. */
const FUTURE_MS = 3_600_000;
const PAST_MS = 366 * 86_400_000;

function tagOf(value, field) {
  try {
    return normalizeTag(String(value ?? ""));
  } catch {
    throw new FactError(400, "invalid_tag", `${field} is not a tag.`);
  }
}

function instantOf(value, field, { ahead = false } = {}) {
  const ms = Date.parse(String(value));
  if (!Number.isFinite(ms))
    throw new FactError(400, "invalid_fact", `${field} is not an instant.`);
  // An away's end lies ahead by nature ("away until next week" was
  // refused, 2026-09-26 review); anything else happened already.
  const future = ahead ? PAST_MS : FUTURE_MS;
  if (ms > Date.now() + future || ms < Date.now() - PAST_MS)
    throw new FactError(
      400,
      "invalid_fact",
      ahead
        ? `${field} is more than a year ahead of now or behind it.`
        : `${field} is more than an hour ahead of now or a year behind it.`,
    );
  return new Date(ms).toISOString();
}

/** The detail a type allows, cleaned; anything else is refused. */
function checkDetail(type, input) {
  const spec = ATTESTED_FACT_TYPES[type].detail;
  const detail = input && typeof input === "object" ? input : {};
  const extra = Object.keys(detail).find((k) => !spec[k]);
  if (extra)
    throw new FactError(
      400,
      "invalid_fact",
      `${type} has no detail field '${extra}'.`,
    );
  const out = {};
  for (const [key, f] of Object.entries(spec)) {
    const v = detail[key];
    if (v === undefined) {
      if (f.optional) continue;
      throw new FactError(400, "invalid_fact", `${type} needs ${key}.`);
    }
    if (v === null) {
      if (f.nullable) {
        out[key] = null;
        continue;
      }
      throw new FactError(400, "invalid_fact", `${key} cannot be null.`);
    }
    if (f.type === "cards") {
      if (
        !Array.isArray(v) ||
        v.length > f.max ||
        !v.every(
          (c) =>
            c &&
            Number.isSafeInteger(c.id) &&
            c.id > 0 &&
            typeof c.name === "string" &&
            c.name.trim().length > 0 &&
            c.name.length <= 80 &&
            Number.isInteger(c.cost) &&
            c.cost >= 0 &&
            c.cost <= 10 &&
            ["first-read", "recovered", "played", "solution"].includes(
              c.reason,
            ),
        )
      )
        throw new FactError(
          400,
          "invalid_fact",
          "Invalid Drop card highlights.",
        );
      out[key] = v.map(({ id, name, cost, reason }) => ({
        id,
        name,
        cost,
        reason,
      }));
    } else if (f.type === "enum") {
      if (!f.values.includes(v))
        throw new FactError(
          400,
          "invalid_fact",
          `${key} is one of: ${f.values.join(", ")}.`,
        );
      out[key] = v;
    } else if (f.type === "string") {
      const s = String(v).trim();
      if (!s || s.length > f.max)
        throw new FactError(
          400,
          "invalid_fact",
          `${key} is text of 1 to ${f.max} characters.`,
        );
      out[key] = s;
    } else if (f.type === "integer") {
      if (!Number.isInteger(v) || v < f.min || v > f.max)
        throw new FactError(
          400,
          "invalid_fact",
          `${key} is a whole number from ${f.min} to ${f.max}.`,
        );
      out[key] = v;
    } else out[key] = instantOf(v, key, { ahead: f.ahead === true });
  }
  // What the field types cannot say.
  if (type === "role_change_made" && out.from === out.to)
    throw new FactError(
      400,
      "invalid_fact",
      "role_change_made needs two different roles: from and to are the same.",
    );
  if (out.previous_player_tag)
    out.previous_player_tag = tagOf(
      out.previous_player_tag,
      "previous_player_tag",
    );
  return out;
}

/** The first-party game queue names the account that signed in. Check the
 * current verified seat in the insert itself, including on redelivery. */
export async function recordDropGame(db, game) {
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  if (
    game?.version !== 1 ||
    game.type !== "drop.game.completed" ||
    !uuid.test(game.gameId) ||
    !uuid.test(game.accountId)
  )
    throw new FactError(
      400,
      "invalid_fact",
      "Invalid Drop game identity or version.",
    );
  const tag = tagOf(game.playerTag, "playerTag");
  const at = instantOf(game.completedAt, "completedAt");
  const detail = checkDetail("drop_game", {
    game_id: game.gameId,
    mode: game.mode,
    score: game.score,
    answers: game.answers,
    started_at: game.startedAt,
    cards: game.cards,
  });
  if (
    detail.mode === "exact-ten" &&
    (detail.score !== 10 ||
      !detail.cards.length ||
      new Set(detail.cards.map((c) => c.id)).size !== detail.cards.length ||
      detail.cards.some((c) => c.reason !== "solution") ||
      detail.cards.reduce((sum, c) => sum + c.cost, 0) !== 10)
  ) {
    throw new FactError(400, "invalid_fact", "Invalid Exact Ten solution.");
  }
  if (detail.started_at > at)
    throw new FactError(
      400,
      "invalid_fact",
      "Game finished before it started.",
    );
  const result = await db.query(
    `insert into attested_fact(subject_kind,player_tag,fact_type,detail,visibility,source,source_ref,occurred_at,attester_account_id)
    select 'player', c.player_tag, 'drop_game', $3::jsonb, 'player', 'elixir-drop', $4, $5::timestamptz, c.account_id
      from claim c join account a using (account_id)
     where c.account_id=$1 and c.player_tag=$2 and c.status='verified'
       and (c.is_primary or c.relationship in ('primary','alt')) and a.kind='person' and a.status='approved'
    on conflict (source, source_ref) do nothing`,
    [game.accountId, tag, JSON.stringify(detail), `game/${game.gameId}`, at],
  );
  return result.rowCount;
}

function refOf(value) {
  const ref = String(value ?? "");
  if (!ref || ref.length > 128)
    throw new FactError(
      400,
      "invalid_fact",
      "ref is the app's own id for the fact, 1 to 128 characters.",
    );
  return ref;
}

/** The person's verified player in the clan today, with the role the
 *  record holds for it (the higher, if two of theirs are there). */
async function seatIn(db, accountId, clanTag) {
  const { rows } = await db.query(
    `select c.player_tag, cm.role
       from claim c
       join clan_membership cm
         on cm.player_tag = c.player_tag and cm.left_observed_at is null
      where c.account_id = $1 and c.status = 'verified' and cm.clan_tag = $2`,
    [accountId, clanTag],
  );
  return (
    rows.sort(
      (a, b) => (ROLE_RANK[b.role] ?? 0) - (ROLE_RANK[a.role] ?? 0),
    )[0] ?? null
  );
}

/** The key a person's clan facts carry: the host Clan wrote them under
 *  before it moved into Elixir (2026-09-28), an identifier now, not an
 *  address, so Clan still corrects and removes the facts it wrote then. */
const CLAN_PERSON_SOURCE = "clan.poapkings.com";

function mayAttest(t, type, detail, seat, playerTag) {
  if (
    type === "clan_message" &&
    detail.channel === "leader_message" &&
    !LEADER_MESSAGE_ROLES.includes(seat.role)
  )
    return false;
  if (t.attesters.includes(seat.role)) return true;
  return t.attesters.includes("self") && seat.player_tag === playerTag;
}

/** The fact as the API answers it. */
function shapeFact(row) {
  return {
    id: String(row.fact_id),
    type: row.fact_type,
    ref: row.source_ref,
    subject:
      row.subject_kind === "clan"
        ? { kind: "clan", clan_tag: row.clan_tag, player_tag: row.player_tag }
        : { kind: "player", player_tag: row.player_tag },
    detail: row.detail,
    // Who sees it is the type's rule now, as the timeline reads it (9.3.0).
    visibility:
      ATTESTED_FACT_TYPES[row.fact_type]?.visibility ?? row.visibility,
    occurred_at: new Date(row.occurred_at).toISOString(),
    recorded_at: new Date(row.recorded_at).toISOString(),
    attested_by: {
      app: ATTESTED_SOURCE_NAMES[row.source] ?? row.source,
      player_tag: row.attester_tag,
      role: row.attester_role,
    },
  };
}

async function upsert(db, fact) {
  const { rows } = await db.query(
    `insert into attested_fact
       (subject_kind, clan_tag, player_tag, fact_type, detail, visibility,
        source, source_ref, attester_account_id, attester_tag, attester_role,
        occurred_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     on conflict (source, source_ref) do update set
       player_tag = excluded.player_tag,
       detail = excluded.detail,
       visibility = excluded.visibility,
       attester_account_id = excluded.attester_account_id,
       attester_tag = excluded.attester_tag,
       attester_role = excluded.attester_role,
       occurred_at = excluded.occurred_at,
       recorded_at = now()
     where attested_fact.fact_type = excluded.fact_type
       and attested_fact.subject_kind = excluded.subject_kind
       and attested_fact.clan_tag is not distinct from excluded.clan_tag
       and (attested_fact.subject_kind = 'clan'
            or attested_fact.player_tag = excluded.player_tag)
     returning *, (xmax = 0) as created`,
    [
      fact.subject_kind,
      fact.clan_tag,
      fact.player_tag,
      fact.fact_type,
      JSON.stringify(fact.detail),
      fact.visibility,
      fact.source,
      fact.source_ref,
      fact.attester_account_id,
      fact.attester_tag,
      fact.attester_role,
      fact.occurred_at,
    ],
  );
  if (!rows[0])
    throw new FactError(
      409,
      "ref_conflict",
      "This ref already names a different fact (another type or subject).",
    );
  return { ...shapeFact(rows[0]), created: rows[0].created };
}

/** Who may write a clan's facts, and as whom: shared by write and remove.
 *  Clan's session signed the person in; membership and role are checked
 *  here, against the record as it is now. */
async function clanAttester(db, account, clanTag) {
  if (account.kind !== "person") throw new FactError(403, "not_a_person");
  const { rows } = await db.query(`select 1 from clan where clan_tag = $1`, [
    clanTag,
  ]);
  if (!rows[0]) throw new FactError(404, "not_recorded");
  const seat = await seatIn(db, account.accountId, clanTag);
  if (!seat)
    throw new FactError(
      403,
      "not_in_clan",
      "No verified player of yours is in this clan.",
    );
  return { seat, source: CLAN_PERSON_SOURCE };
}

/** A person's clan fact, written through Clan. Clan's session signs the
 *  person in; verified current membership, role, type and replacement
 *  permission belong to this writer. */
export async function writeClanFactInClan(
  db,
  account,
  clanInput,
  body,
  { inTransaction = false } = {},
) {
  const clanTag = tagOf(clanInput, "clan_tag");
  const type = String(body.type ?? "");
  const t = ATTESTED_FACT_TYPES[type];
  if (!t || t.subject !== "clan")
    throw new FactError(
      400,
      "unknown_fact_type",
      `A clan fact is one of: ${Object.keys(ATTESTED_FACT_TYPES)
        .filter((k) => ATTESTED_FACT_TYPES[k].subject === "clan")
        .join(", ")}.`,
    );
  const ref = refOf(body.ref);
  const detail = checkDetail(type, body.detail);
  const playerTag = t.member ? tagOf(body.player_tag, "player_tag") : null;
  const occurredAt =
    body.occurred_at === undefined
      ? new Date().toISOString()
      : instantOf(body.occurred_at, "occurred_at");
  const { seat, source } = await clanAttester(db, account, clanTag);
  if (!mayAttest(t, type, detail, seat, playerTag))
    throw new FactError(
      403,
      "not_permitted",
      `Your role in this clan (${seat.role}) may not attest ${type}${type === "clan_message" && detail.channel === "leader_message" ? " as a Clan Leader Message" : ""}.`,
    );
  // A ref that already names a fact is an overwrite, and the writer must
  // be allowed the fact that is THERE as well as the one sent (review
  // §6.5). The ref is locked first, so no concurrent write slips between
  // the check and the upsert.
  if (!inTransaction) await db.query("begin");
  try {
    await db.query("select pg_advisory_xact_lock(hashtext($1))", [
      `attested_fact:${source}:${ref}`,
    ]);
    const { rows: prior } = await db.query(
      `select fact_type, detail, player_tag, subject_kind, clan_tag
         from attested_fact where source = $1 and source_ref = $2
        for update`,
      [source, ref],
    );
    const was = prior[0];
    if (was && was.subject_kind === "clan" && was.clan_tag === clanTag) {
      const wt = ATTESTED_FACT_TYPES[was.fact_type];
      if (
        !wt ||
        !mayAttest(wt, was.fact_type, was.detail, seat, was.player_tag)
      )
        throw new FactError(
          403,
          "not_permitted",
          `Your role in this clan (${seat.role}) may not replace the ${was.fact_type} this ref already names.`,
        );
    }
    const written = await upsertClanFact(db, {
      clanTag,
      playerTag,
      type,
      detail,
      t,
      source,
      ref,
      account,
      seat,
      occurredAt,
    });
    if (!inTransaction) await db.query("commit");
    return written;
  } catch (err) {
    if (!inTransaction) await db.query("rollback");
    throw err;
  }
}

function upsertClanFact(
  db,
  {
    clanTag,
    playerTag,
    type,
    detail,
    t,
    source,
    ref,
    account,
    seat,
    occurredAt,
  },
) {
  return upsert(db, {
    subject_kind: "clan",
    clan_tag: clanTag,
    player_tag: playerTag,
    fact_type: type,
    detail,
    visibility: t.visibility,
    source,
    source_ref: ref,
    attester_account_id: account.accountId,
    attester_tag: seat.player_tag,
    attester_role: seat.role,
    occurred_at: occurredAt,
  });
}

/** Take a clan fact back (a grant revoked, a message withdrawn), by its
 *  ref, by someone who may attest that type. */
export async function removeClanFactInClan(db, account, clanInput, refInput) {
  const clanTag = tagOf(clanInput, "clan_tag");
  const ref = refOf(refInput);
  const { seat, source } = await clanAttester(db, account, clanTag);
  const { rows } = await db.query(
    `select * from attested_fact
      where source = $1 and source_ref = $2 and clan_tag = $3`,
    [source, ref, clanTag],
  );
  const row = rows[0];
  if (!row) throw new FactError(404, "not_found");
  const t = ATTESTED_FACT_TYPES[row.fact_type];
  if (!mayAttest(t, row.fact_type, row.detail, seat, row.player_tag))
    throw new FactError(403, "not_permitted");
  await db.query(`delete from attested_fact where fact_id = $1`, [row.fact_id]);
  return { removed: true, id: String(row.fact_id), ref };
}

/** The clan fact types Clan computes itself (attesters ["app"]). */
const APP_CLAN_TYPES = Object.keys(ATTESTED_FACT_TYPES).filter(
  (k) =>
    ATTESTED_FACT_TYPES[k].subject === "clan" &&
    ATTESTED_FACT_TYPES[k].attesters.includes("app"),
);

/** The source key Clan's own computed facts are stored under, so Clan
 *  corrects and removes the facts it wrote on any earlier run. */
export const CLAN_FACT_SOURCE = "elixir-clan";

/** A clan fact Clan computed, stored under its source with no attester. */
async function writeComputedClanFact(db, writer, clanInput, body) {
  const clanTag = tagOf(clanInput, "clan_tag");
  const type = String(body.type ?? "");
  if (!APP_CLAN_TYPES.includes(type))
    throw new FactError(
      400,
      "unknown_fact_type",
      `Clan computes these clan facts itself: ${APP_CLAN_TYPES.join(", ")}. A person's kind of fact is written as that person.`,
    );
  const t = ATTESTED_FACT_TYPES[type];
  const ref = refOf(body.ref);
  const detail = checkDetail(type, body.detail);
  const playerTag = t.member ? tagOf(body.player_tag, "player_tag") : null;
  const occurredAt =
    body.occurred_at === undefined
      ? new Date().toISOString()
      : instantOf(body.occurred_at, "occurred_at");
  const { rows } = await db.query(`select 1 from clan where clan_tag = $1`, [
    clanTag,
  ]);
  if (!rows[0]) throw new FactError(404, "not_recorded");
  return upsert(db, {
    subject_kind: "clan",
    clan_tag: clanTag,
    player_tag: playerTag,
    fact_type: type,
    detail,
    visibility: t.visibility,
    source: writer.source,
    source_ref: ref,
    attester_account_id: null,
    attester_tag: null,
    attester_role: null,
    occurred_at: occurredAt,
  });
}

/** Take back a computed clan fact its writer wrote, by its ref. */
async function removeComputedClanFact(db, writer, clanInput, refInput) {
  const clanTag = tagOf(clanInput, "clan_tag");
  const ref = refOf(refInput);
  const { rows } = await db.query(
    `delete from attested_fact
      where source = $1 and source_ref = $2 and clan_tag = $3
        and fact_type = any($4)
      returning fact_id`,
    [writer.source, ref, clanTag, APP_CLAN_TYPES],
  );
  if (!rows[0]) throw new FactError(404, "not_found");
  return { removed: true, id: String(rows[0].fact_id), ref };
}

/** Clan's own computed clan fact (award standings), written by Elixir
 *  itself from the clan's rules on the morning run (Jamie, 2026-11-12:
 *  Clan is features inside Elixir, never an integration). Stored under
 *  `CLAN_FACT_SOURCE`, attested by no account and no person. */
export function writeClanFactBySystem(db, clanInput, body) {
  return writeComputedClanFact(
    db,
    { source: CLAN_FACT_SOURCE },
    clanInput,
    body,
  );
}

/** Take back a fact Clan computed itself, by its ref. */
export function removeClanFactBySystem(db, clanInput, refInput) {
  return removeComputedClanFact(
    db,
    { source: CLAN_FACT_SOURCE },
    clanInput,
    refInput,
  );
}

/** The season awards a clan granted in a window (`award_granted`, the
 *  clan's announced winners, 0178): the year recap's one read of them
 *  (@elixir-mcp/record/clan-year-recap). Each is the winner, the award's
 *  name, its season and its place when it had one; nothing else of the
 *  fact leaves this module. Only facts every verified member sees
 *  (visibility 'clan'). Oldest first, then by player tag. */
export async function clanAwardsGranted(db, clanTag, fromIso, toIso) {
  const { rows } = await db.query(
    `select player_tag, occurred_at,
            left(detail->>'award', 60) as award,
            case when detail->>'season_id' ~ '^[0-9]{1,6}$'
                 then (detail->>'season_id')::int end as season_id,
            case when detail->>'place' ~ '^[0-9]{1,3}$'
                 then (detail->>'place')::int end as place
       from attested_fact
      where subject_kind = 'clan' and clan_tag = $1
        and fact_type = 'award_granted' and visibility = 'clan'
        and player_tag is not null
        and occurred_at >= $2::timestamptz and occurred_at < $3::timestamptz
      order by occurred_at, player_tag, source_ref`,
    [clanTag, fromIso, toIso],
  );
  return rows.filter((r) => r.award);
}

/** The table, named here so the retention trim (retention.mjs) can list
 *  it without naming it: this module and the timeline's read are the
 *  only runtime code that may (services/mcp/test/attested-readers). */
export const ATTESTED_FACT_TABLE = "attested_fact";

/** The retention trim's SQL for facts past their window, by
 *  occurred_at: one batch's delete, and the count the dry run reports.
 *  Row counts only; no fact's content leaves this module. */
export const ATTESTED_FACT_RETENTION = Object.freeze({
  count: `select count(*)::bigint as n from attested_fact
           where occurred_at < now() - $1::interval`,
  deleteBatch: `delete from attested_fact
                 where ctid = any(array(
                   select ctid from attested_fact
                    where occurred_at < now() - $1::interval limit $2))`,
});
