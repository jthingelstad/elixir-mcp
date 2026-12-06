import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import pg from "pg";

export {
  createScratch,
  dropScratch,
  holdSlot,
  scratchDb,
} from "../../../infra/test-support/scratch-db.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, "../../..");

export async function fixture(rel) {
  return JSON.parse(
    await readFile(path.join(repoRoot, "fixtures", rel), "utf8"),
  );
}

export async function fixtureMeta() {
  return JSON.parse(
    await readFile(path.join(repoRoot, "fixtures/meta.json"), "utf8"),
  );
}

/** A receipt needs an account + gateway; battles need a receipt. */
export async function seedReceipt(
  db,
  { endpoint = "player_battlelog", entityKey = "#TEST" } = {},
) {
  const {
    rows: [account],
  } = await db.query(
    `insert into account (email_hash, status, is_owner, role) values ('test-owner', 'approved', true, 'owner')
     on conflict (email_hash) do update set status = 'approved' returning account_id`,
  );
  const {
    rows: [gateway],
  } = await db.query(
    `insert into gateway (owner_account_id, name, static_ip, status)
     values ($1, 'test-gw', '127.0.0.1', 'active') returning gateway_id`,
    [account.account_id],
  );
  const {
    rows: [receipt],
  } = await db.query(
    `insert into api_receipt (endpoint, entity_key, payload_hash, gateway_id, admission)
     values ($1, $2, 'test-hash', $3, 'admitted') returning receipt_id`,
    [endpoint, entityKey, gateway.gateway_id],
  );
  return receipt.receipt_id;
}

/** Who `waitUntilBlocked` waits for, as a condition on a pg_locks row
 *  `l` and its parameter. */
const BLOCKED = {
  // Any backend queued behind this one (a row lock, an advisory lock, a
  // unique-index insert waiting on the holder's transaction).
  blockedBy: "$1::int = any(pg_blocking_pids(l.pid))",
  // These backends.
  pids: "l.pid = any($1::int[])",
  // A waiter for pg_advisory_[xact_]lock(hashtext($1)) in this database.
  advisoryKey: `l.locktype = 'advisory'
      and l.database = (select oid from pg_database where datname = current_database())
      and l.objid = (hashtext($1)::bigint & 4294967295) and l.objsubid = 1`,
  // Backends that connected with this application_name.
  applicationName:
    "l.pid in (select pid from pg_stat_activity where application_name = $1)",
};

/** Wait until PostgreSQL says a backend is queued behind a lock, rather
 *  than sleeping a fixed time and assuming it got there: on a loaded host
 *  a sleep ends before the other connection has sent its statement, and
 *  the test takes a path it never meant to (the 2026-11-14 assessment).
 *  `target` names exactly one of `blockedBy` (a holder's pid), `pids`,
 *  `advisoryKey` (the text hashed into an advisory lock) or
 *  `applicationName`; `count` is how many must be waiting. Reads pg_locks,
 *  which is live, so `db` may be inside a transaction, even the holder's
 *  own (pg_stat_activity is a snapshot held for the reader's whole
 *  transaction). Fails after `timeoutMs`, naming what never queued. */
export async function waitUntilBlocked(
  db,
  target,
  { count = 1, timeoutMs = 30_000 } = {},
) {
  const keys = Object.keys(target);
  if (keys.length !== 1 || !(keys[0] in BLOCKED))
    throw new Error(
      `waitUntilBlocked takes one of ${Object.keys(BLOCKED).join(", ")}`,
    );
  const [key] = keys;
  const sql = `select count(distinct l.pid)::int as n from pg_locks l
    where not l.granted and ${BLOCKED[key]}`;
  const until = Date.now() + timeoutMs;
  for (;;) {
    const {
      rows: [{ n }],
    } = await db.query(sql, [target[key]]);
    if (n >= count) return n;
    if (Date.now() > until)
      throw new Error(
        `waitUntilBlocked: ${n} of ${count} waiting (${key} ${JSON.stringify(target[key])}) after ${timeoutMs} ms`,
      );
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Record clans so their rosters write every member (rosterRecords). */
export async function trackClans(db, tags) {
  const {
    rows: [account],
  } = await db.query(
    `insert into account (email_hash, status, role)
     values ('test-clan-tracker', 'approved', 'member')
     on conflict (email_hash) do update set status = excluded.status
     returning account_id`,
  );
  for (const tag of tags)
    await db.query(
      `insert into recording (subject_type, subject_tag, requested_by, status, scope)
       values ('clan', $1, $2, 'active', 'comprehensive')`,
      [tag, account.account_id],
    );
}

/** Other backends in `db`'s database that hold a snapshot or a
 *  transaction id: what keeps VACUUM from marking a page all-visible. */
export async function snapshotHolders(db) {
  const { rows } = await db.query(
    `select pid, backend_type, state, left(query, 60) as query
       from pg_stat_activity
      where datname = current_database() and pid <> pg_backend_pid()
        and (backend_xmin is not null or backend_xid is not null)`,
  );
  return rows;
}

/** Wait until no other backend in `db`'s database holds a snapshot.
 *  Fails after `timeoutMs` (a hang guard, not a budget), naming them. */
export async function quietHorizon(db, { timeoutMs = 120_000 } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const holders = await snapshotHolders(db);
    if (holders.length === 0) return;
    if (Date.now() > until)
      throw new Error(
        `quietHorizon: snapshots still held after ${timeoutMs} ms: ${JSON.stringify(holders)}`,
      );
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Heap pages a vacuum may leave unmarked without its readers' plans or
 *  buffers moving: a plain VACUUM skips a page whose cleanup lock it
 *  cannot take (#979), one or two at a time. */
const mapSlack = (pages) => Math.max(2, Math.ceil(pages / 100));

/** The tables (all ordinary public ones when `tables` is null) whose
 *  visibility map is short of their heap by more than the slack. */
export async function shortMaps(db, tables = null) {
  const { rows } = await db.query(
    `select c.relname as table, c.relpages, c.relallvisible
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
        and ($1::text[] is null or c.relname = any($1::text[]))
      order by c.relname`,
    [tables],
  );
  return rows.filter(
    (r) => r.relpages - r.relallvisible > mapSlack(r.relpages),
  );
}

/**
 * VACUUM (ANALYZE) `tables` (or the whole database) so the visibility
 * map is whole, for a test that measures plans or shared buffers.
 *
 * A plan and its buffers are only a measure of the code when the map is
 * whole: with it short, an index-only scan reads the heap for every
 * unmarked page, and the planner prices index-only out and picks a whole
 * table scan. VACUUM marks a page only when its rows are older than
 * every snapshot other backends in the database hold, and on a shared
 * local server those exist (the server's autovacuum analyzing a freshly
 * cloned scratch database, while other runs' transactions keep the
 * snapshots it takes old). A seed's bare `vacuum analyze` under that left
 * the map short and the budget tests' plans and buffer ceilings failed
 * for a reason that was not the code (2026-11-17). So: wait until no
 * other backend holds a snapshot, vacuum, and confirm the map. A backend
 * that takes an old snapshot between the wait and the vacuum can still
 * cost a pass; then the wait and the vacuum run again, `attempts` times
 * at most, and the error names what was still short. A snapshot held
 * past `quietMs` fails it at once, naming its holder.
 */
export async function vacuumWhole(
  db,
  tables = null,
  { attempts = 5, quietMs = 120_000 } = {},
) {
  const names = tables?.map((t) => pg.escapeIdentifier(t)).join(", ");
  let short = [];
  for (let i = 0; i < attempts; i++) {
    await quietHorizon(db, { timeoutMs: quietMs });
    await db.query(names ? `vacuum (analyze) ${names}` : "vacuum (analyze)");
    short = await shortMaps(db, tables);
    if (short.length === 0) return;
  }
  throw new Error(
    `vacuumWhole: the visibility map is short after ${attempts} vacuums: ${JSON.stringify(short)}`,
  );
}
