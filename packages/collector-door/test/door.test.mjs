import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import pg from "pg";
import {
  makeCollectorDoor,
  parseClientVersion,
  clientMeetsMinimum,
  phasedCheckIn,
} from "../src/door.mjs";
import { RELEASE_SIGNED_SQL, signatureState } from "../src/signature.mjs";
import {
  enqueueJob,
  ledgerStats,
  settleLeases,
} from "../../ledger/src/ledger.mjs";
import { createScratch, dropScratch } from "../../ingest/test/helpers.mjs";

const ADMIN_URL =
  process.env.PG_ADMIN_URL ?? "postgres://otto@localhost:5432/postgres";
const NAME = `elixir_mcp_test_door_${process.pid}`;
const DB_URL = ADMIN_URL.replace(/\/postgres$/, `/${NAME}`);

const sha256 = (v) => crypto.createHash("sha256").update(v).digest("hex");
const TOKEN_BULK = "emcg_bulk_operator_token";
const TOKEN_LIVE = "emcg_live_owner_token";
const TOKEN_REVOKED = "emcg_revoked_token";
const TOKEN_ABANDON_OTHER = "emcg_abandon_other_settles_token";
const TOKEN_ABANDON_OWNER = "emcg_abandon_owner_settles_token";

let db;
let door;
// The door's idle-cycle clock, frozen so phase assertions are exact.
let clockMs = Date.now();
const notices = [];
const ingested = [];

const authed = (token) => ({ headers: { authorization: `Bearer ${token}` } });
const JOB = { endpoint: "player", entity_key: "#20JJJ2CCRU", lane: "bulk" };

async function gatewayRow(name) {
  const { rows } = await db.query(
    `select gateway_id, status, missed_streak, last_success_at, results_submitted
     from gateway where name = $1`,
    [name],
  );
  return rows[0];
}

before(async () => {
  await createScratch(NAME);
  db = new pg.Client({ connectionString: DB_URL });
  await db.connect();
  const {
    rows: [acct],
  } = await db.query(
    `insert into account (email_hash, status, is_owner) values ('door-owner', 'approved', true)
     returning account_id`,
  );
  for (const [name, token, channel, status] of [
    ["bulk-op", TOKEN_BULK, "bulk", "active"],
    ["live-own", TOKEN_LIVE, "live", "active"],
    ["revoked-op", TOKEN_REVOKED, "bulk", "revoked"],
    ["abandon-other", TOKEN_ABANDON_OTHER, "bulk", "active"],
    ["abandon-owner", TOKEN_ABANDON_OWNER, "bulk", "active"],
  ]) {
    await db.query(
      `insert into gateway (owner_account_id, name, token_hash, channel, status)
       values ($1, $2, $3, $4, $5)`,
      [acct.account_id, name, sha256(token), channel, status],
    );
  }
  await db.query(
    `insert into collector_release (platform, version, sha256, url)
     values ('go-darwin-arm64', '2.0.0', $1, 'https://example.com/collector')`,
    [sha256("binary")],
  );
  door = makeCollectorDoor({
    ingest: async (dbc, envelope) => {
      ingested.push(envelope);
      return { outcome: "admitted" };
    },
    notifyOwner: async (n) => notices.push(n),
    now: () => clockMs,
  });
  // Bulk fixtures represent actively requested recordings.
  await db.query(
    `insert into recording (subject_type, subject_tag, requested_by, origin)
    select 'player', tag, (select account_id from account limit 1), 'claim'
    from unnest($1::text[]) tag`,
    [
      [
        "#20JJJ2CCRU",
        "#00J00U28",
        "#0CR",
        "#00GQJ8",
        "#08P",
        "#0RU",
        "#0Q9",
        "#00C298UC",
        "#0R8YJPQPQ",
        "#0JY8UYYG",
        "#ABN1",
        "#ABN2",
        "#ABN3",
        "#0CC2QGGUU",
        "#0L990RRV",
        "#REJECT1",
        "#RETRY1",
        "#RETRY2",
        "#RETRY3",
        "#0QLG889LG",
        "#0UPV0C08",
      ],
    ],
  );
});

after(async () => {
  await db.end();
  await dropScratch(NAME);
});

test("held retired boards and stopped bulk subjects are acknowledged without ingest", async () => {
  const gateway = await gatewayRow("bulk-op");
  for (const [endpoint, tag] of [
    ["rankings_pol", "global"],
    ["player_battlelog", "#NOFOLLOW"],
  ]) {
    const {
      rows: [job],
    } = await db.query(
      `insert into job (endpoint, entity_key, lane, status, leased_by, leased_at)
       values ($1, $2, 'bulk', 'leased', $3, now()) returning job_id`,
      [endpoint, tag, gateway.gateway_id],
    );
    const before = ingested.length;
    const reply = await door.submit(db, authed(TOKEN_BULK), {
      lease: Number(job.job_id),
      status: "ok",
    });
    assert.deepEqual(reply, {
      status: 200,
      body: { ok: true, outcome: "retired" },
    });
    assert.equal(ingested.length, before);
    const {
      rows: [closed],
    } = await db.query("select status from job where job_id = $1", [
      job.job_id,
    ]);
    assert.equal(closed.status, "done");
  }
  const after = await gatewayRow("bulk-op");
  assert.equal(after.missed_streak, gateway.missed_streak);
});

test("auth: bad, missing, and revoked tokens never pass", async () => {
  for (const ev of [
    { headers: {} },
    authed("emcg_wrong"),
    { headers: { authorization: "Bearer svc_not_a_gateway" } },
  ]) {
    const r = await door.config(db, ev);
    assert.equal(r.status, 401);
    const l = await door.lease(db, ev, {});
    assert.equal(l.status, 401);
  }
  // A revoked token is refused everywhere, and told so on config only,
  // where `collector doctor` reads it: "revoked" is not "typo".
  const r = await door.config(db, authed(TOKEN_REVOKED));
  assert.equal(r.status, 403);
  assert.equal(r.body.error, "revoked");
  assert.equal((await door.lease(db, authed(TOKEN_REVOKED), {})).status, 401);
});

test("config: contract constants, channel, the update authority, and what doctor needs", async () => {
  // The operator's address is CloudFront's viewer metadata, not the
  // native socket peer (an edge shared by many operators).
  const r = await door.config(db, {
    headers: {
      ...authed(TOKEN_BULK).headers,
      "cloudfront-viewer-address": "203.0.113.7:50412",
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.pacing_ms, 1500);
  assert.deepEqual(r.body.submit_retry, {
    max_attempts: 3,
    timeout_s: 20,
    backoff_ms: 500,
    // A throttle burst is retried inside the lease.
    retry_statuses: [429],
  });
  assert.equal(r.body.gateway.channel, "bulk");
  assert.equal(r.body.update["go-darwin-arm64"].version, "2.0.0");
  assert.equal(
    r.body.observed_ip,
    "203.0.113.7",
    "the operator's egress IP, never the edge's",
  );
  assert.equal(r.body.doctor.cr_path, "/locations?limit=1");
  assert.equal(r.body.gateway.name, "bulk-op");
  assert.ok(
    "card" in r.body.gateway,
    "the public identity rides beside the private machine name",
  );
});

test("a pending token reads config (so doctor can say it waits for approval) but leases nothing", async () => {
  const TOKEN_PENDING = "emcg_pending_token";
  await db.query(
    `insert into gateway (owner_account_id, name, token_hash, channel, status)
     select owner_account_id, 'pending-op', $1, 'bulk', 'pending' from gateway limit 1`,
    [sha256(TOKEN_PENDING)],
  );
  const cfg = await door.config(db, authed(TOKEN_PENDING));
  assert.equal(cfg.status, 200);
  assert.equal(cfg.body.gateway.status, "pending");
  assert.equal((await door.lease(db, authed(TOKEN_PENDING), {})).status, 401);
  assert.equal((await door.submit(db, authed(TOKEN_PENDING), {})).status, 401);
});

test("ledger: enqueue dedups per subject and live upgrades bulk", async () => {
  await enqueueJob(db, JOB);
  await enqueueJob(db, JOB); // idempotent by construction
  const { rows: one } = await db.query(
    `select count(*)::int n from job where status = 'queued' and entity_key = $1`,
    [JOB.entity_key],
  );
  assert.equal(one[0].n, 1);
  await enqueueJob(db, { ...JOB, lane: "live" });
  const { rows: up } = await db.query(
    `select lane from job where status = 'queued' and entity_key = $1`,
    [JOB.entity_key],
  );
  assert.equal(up[0].lane, "live", "live upgrades the queued row");
  await db.query(`delete from job`);
});

test("phasedCheckIn: each collector owns an evenly spaced slot on the wall clock", () => {
  const idleS = 15;
  const fleet = 5;
  const nowMs = 1_000 * (15 * 4_000 + 4); // four seconds into a cycle
  const waits = Array.from({ length: fleet }, (_, rank) =>
    phasedCheckIn({ rank, fleet, idleS, nowMs }),
  );
  const phases = waits.map((w) => (4 + w) % idleS);
  assert.deepEqual(phases, [0, 3, 6, 9, 12], "one slot every idle_s / N");
  for (const w of waits) assert.ok(w >= 1 && w <= idleS, `1..idle_s: ${w}`);
  // Sitting on its own slot, a collector is told a full cycle, never 0.
  assert.equal(phasedCheckIn({ rank: 0, fleet, idleS, nowMs: 0 }), idleS);
  // A fleet of one still idles a whole cycle.
  assert.equal(phasedCheckIn({ rank: 0, fleet: 1, idleS, nowMs }), 11);
  // The phase is the fleet's, not the caller's: asked again at any
  // other instant the same collector lands on the same second.
  for (const tick of [0, 1, 7, 14, 29, 61]) {
    const w = phasedCheckIn({ rank: 2, fleet, idleS, nowMs: 1_000 * tick });
    assert.equal((tick + w) % idleS, 6);
  }
});

test("lease: every collector serves the live lane first; the server computes cr_path and says when to come back", async () => {
  // Check-ins, not polling (2026-09-11): an empty answer says come back
  // at the caller's own slot in the idle cycle (1..idle_s, phased per
  // collector so a fleet never arrives together); a granted job says
  // come straight back; there is no live channel.
  // Both collectors have to be in the fleet (heard from inside the
  // window) before their slots are comparable; a first contact grows
  // the fleet and re-spaces everyone on their next check-in.
  await door.lease(db, authed(TOKEN_LIVE), {});
  const idle = await door.lease(db, authed(TOKEN_BULK), {});
  assert.equal(idle.body.empty, true);
  assert.ok(
    idle.body.next_check_in_s >= 1 && idle.body.next_check_in_s <= 15,
    `idle: within the check-in cycle, got ${idle.body.next_check_in_s}`,
  );
  const nowS = Math.floor(clockMs / 1000);
  const phase = (nowS + idle.body.next_check_in_s) % 15;
  const other = await door.lease(db, authed(TOKEN_LIVE), {});
  assert.notEqual(
    (nowS + other.body.next_check_in_s) % 15,
    phase,
    "two collectors asked at the same instant get different slots",
  );
  clockMs += 7_000;
  const again = await door.lease(db, authed(TOKEN_BULK), {});
  assert.equal(
    (Math.floor(clockMs / 1000) + again.body.next_check_in_s) % 15,
    phase,
    "seven seconds later the same collector is steered to the same slot",
  );

  await enqueueJob(db, { ...JOB, entity_key: "#00C298UC", lane: "bulk" });
  await enqueueJob(db, { ...JOB, lane: "live" });
  const r = await door.lease(db, authed(TOKEN_BULK), {});
  assert.equal(r.status, 200);
  assert.equal(
    r.body.job.lane,
    "live",
    "a bulk operator takes the live job first",
  );
  assert.equal(r.body.next_check_in_s, 0, "work remains: come straight back");
  assert.equal(r.body.cr_path, "/players/%2320JJJ2CCRU");
  assert.match(r.body.lease, /^\d+$/, "the lease is a ledger row id");

  const live = await door.lease(db, authed(TOKEN_LIVE), { wait_s: 8 });
  assert.equal(live.body.job.entity_key, "#00C298UC");
  assert.equal(live.body.next_check_in_s, 0);

  for (const [tok, lease] of [
    [TOKEN_BULK, r.body.lease],
    [TOKEN_LIVE, live.body.lease],
  ]) {
    const done = await door.submit(db, authed(tok), {
      lease,
      status: "ok",
      body_gzip_b64: Buffer.from("x").toString("base64"),
      fetched_at: new Date().toISOString(),
    });
    assert.equal(done.status, 200);
  }
});

test("a bulk battlelog lease carries the observer's mark as a filter; live leases and unmarked observers do not; the counts ride the envelope", async () => {
  await db.query(`delete from job`);
  await db.query(
    `insert into player (player_tag) values ('#00GQJ8'), ('#0R8YJPQPQ') on conflict do nothing`,
  );
  await db.query(
    `insert into battlelog_high_water (observer_tag, battle_time)
     values ('#00GQJ8', '2026-09-11T12:34:56Z') on conflict do nothing`,
  );
  // Marked observer, bulk lane: the filter, in the API's own spelling.
  await enqueueJob(db, {
    endpoint: "player_battlelog",
    entity_key: "#00GQJ8",
    lane: "bulk",
  });
  const marked = await door.lease(db, authed(TOKEN_BULK), { wait_s: 0 });
  assert.equal(marked.status, 200);
  assert.deepEqual(marked.body.filter, {
    battles_after: "20260911T123456.999Z",
  });

  // Counts that cannot be true are refused while the lease is held, so
  // the job is neither ingested nor completed.
  for (const counts of [
    { observed: 3, filtered: 5 },
    { observed: -1 },
    { observed: 25, filtered: 1.5 },
    { filtered: "2" },
  ]) {
    const seen = ingested.length;
    const refused = await door.submit(db, authed(TOKEN_BULK), {
      lease: marked.body.lease,
      status: "ok",
      body_gzip_b64: Buffer.from("[]").toString("base64"),
      fetched_at: new Date().toISOString(),
      ...counts,
    });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.error, "bad_counts");
    assert.equal(ingested.length, seen);
  }
  const { rows: held } = await db.query(
    `select status from job where job_id = $1`,
    [marked.body.lease],
  );
  assert.equal(held[0].status, "leased");

  // The collector's counts are stamped into the envelope, validated.
  const before = ingested.length;
  const done = await door.submit(db, authed(TOKEN_BULK), {
    lease: marked.body.lease,
    status: "ok",
    body_gzip_b64: Buffer.from("[]").toString("base64"),
    fetched_at: new Date().toISOString(),
    observed: 25,
    filtered: 25,
  });
  assert.equal(done.status, 200);
  assert.equal(ingested.length, before + 1);
  assert.equal(ingested.at(-1).observed, 25);
  assert.equal(ingested.at(-1).filtered, 25);

  // Unmarked observer: no filter key at all.
  await enqueueJob(db, {
    endpoint: "player_battlelog",
    entity_key: "#0R8YJPQPQ",
    lane: "bulk",
  });
  const unmarked = await door.lease(db, authed(TOKEN_BULK), { wait_s: 0 });
  assert.equal(unmarked.body.job.entity_key, "#0R8YJPQPQ");
  assert.equal(unmarked.body.filter, undefined);
  await door.submit(db, authed(TOKEN_BULK), {
    lease: unmarked.body.lease,
    status: "ok",
    body_gzip_b64: Buffer.from("[]").toString("base64"),
    fetched_at: new Date().toISOString(),
  });

  // Marked observer, LIVE lane: the agent waiting gets the whole log.
  await enqueueJob(db, {
    endpoint: "player_battlelog",
    entity_key: "#00GQJ8",
    lane: "live",
  });
  const live = await door.lease(db, authed(TOKEN_LIVE), { wait_s: 0 });
  assert.equal(live.body.job.lane, "live");
  assert.equal(live.body.filter, undefined, "never on the live lane");
  await door.submit(db, authed(TOKEN_LIVE), {
    lease: live.body.lease,
    status: "ok",
    body_gzip_b64: Buffer.from("[]").toString("base64"),
    fetched_at: new Date().toISOString(),
  });
});

test("submit: inline ingest, server-stamped identity and job id, DB-bound lease", async () => {
  await enqueueJob(db, { ...JOB, entity_key: "#0JY8UYYG" });
  const r = await door.lease(db, authed(TOKEN_BULK), { wait_s: 0 });
  const before = ingested.length;

  // Another collector cannot submit this lease: it is a DB fact.
  const stolen = await door.submit(db, authed(TOKEN_LIVE), {
    lease: r.body.lease,
    status: "ok",
    body_gzip_b64: Buffer.from("z").toString("base64"),
  });
  assert.equal(stolen.status, 400);
  const junk = await door.submit(db, authed(TOKEN_BULK), {
    lease: "999999",
    status: "ok",
    body_gzip_b64: Buffer.from("z").toString("base64"),
  });
  assert.equal(junk.status, 400);

  const good = await door.submit(db, authed(TOKEN_BULK), {
    lease: r.body.lease,
    api_bytes: 4321,
    status: "ok",
    body_gzip_b64: Buffer.from("z").toString("base64"),
    fetched_at: new Date().toISOString(),
  });
  assert.equal(good.status, 200);
  assert.equal(good.body.outcome, "admitted", "pipeline outcome surfaces");
  assert.equal(ingested.length, before + 1);
  const envelope = ingested.at(-1);
  const bulk = await gatewayRow("bulk-op");
  assert.equal(envelope.gateway_id, bulk.gateway_id, "identity from token");
  assert.equal(
    envelope.api_bytes,
    4321,
    "what the collector read, on the envelope",
  );
  assert.equal(
    envelope.job.entity_key,
    "#0JY8UYYG",
    "job identity from the row",
  );
  assert.equal(
    envelope.job_id,
    Number(r.body.lease),
    "job id stamped server-side from the lease row (issue #3)",
  );
  const { rows: closed } = await db.query(
    `select status from job where job_id = $1`,
    [Number(r.body.lease)],
  );
  assert.equal(closed[0].status, "done");
});

test("submit: live_fetch's fetch-only job reaches ingest marked record: false, read from the row at submit (0209)", async () => {
  await enqueueJob(db, {
    endpoint: "player",
    entity_key: "#082QUGLG",
    lane: "live",
    record: false,
  });
  await enqueueJob(db, {
    endpoint: "player",
    entity_key: "#0L9C8CVR",
    lane: "live",
    record: false,
  });
  const submitOne = async () => {
    const r = await door.lease(db, authed(TOKEN_LIVE), { wait_s: 0 });
    const res = await door.submit(db, authed(TOKEN_LIVE), {
      lease: r.body.lease,
      status: "ok",
      body_gzip_b64: Buffer.from("z").toString("base64"),
      fetched_at: new Date().toISOString(),
    });
    assert.equal(res.status, 200);
    return { lease: Number(r.body.lease), envelope: ingested.at(-1) };
  };
  const a = await submitOne();
  assert.equal(a.envelope.job.record, false, "fetch-only reaches ingest");
  // A recording ask while the second is leased: it records after all.
  const r = await door.lease(db, authed(TOKEN_LIVE), { wait_s: 0 });
  await db.query(`update job set record = true where job_id = $1`, [
    Number(r.body.lease),
  ]);
  await door.submit(db, authed(TOKEN_LIVE), {
    lease: r.body.lease,
    status: "ok",
    body_gzip_b64: Buffer.from("z").toString("base64"),
    fetched_at: new Date().toISOString(),
  });
  assert.equal(ingested.at(-1).job.record, undefined, "recorded");
});

test("ingest exception leaves the lease held for expiry-requeue", async () => {
  const boom = makeCollectorDoor({
    ingest: async () => {
      throw new Error("db hiccup");
    },
    notifyOwner: async () => {},
  });
  await enqueueJob(db, { ...JOB, entity_key: "#0L990RRV" });
  const r = await boom.lease(db, authed(TOKEN_BULK), { wait_s: 0 });
  // One miss short of the drain, when the fault is ours.
  await db.query(`update gateway set missed_streak = 9 where name = 'bulk-op'`);
  const failed = await boom.submit(db, authed(TOKEN_BULK), {
    lease: r.body.lease,
    status: "ok",
    body_gzip_b64: Buffer.from("z").toString("base64"),
  });
  assert.equal(failed.status, 500);
  const { rows } = await db.query(`select status from job where job_id = $1`, [
    Number(r.body.lease),
  ]);
  assert.equal(rows[0].status, "leased", "held for expiry, not lost");
  assert.equal(
    (await gatewayRow("bulk-op")).missed_streak,
    0,
    "a submit we could not store is not the collector going quiet",
  );
  await db.query(
    `update job set status = 'done', done_at = now() where job_id = $1`,
    [Number(r.body.lease)],
  );
});

test("a deadlock or racing upsert is retried once in the door; anything else is not", async () => {
  const pgError = (code) =>
    Object.assign(new Error(`sqlstate ${code}`), { code });
  const run = async (failures, entity) => {
    let calls = 0;
    const flaky = makeCollectorDoor({
      ingest: async () => {
        calls += 1;
        if (calls <= failures.length) throw pgError(failures[calls - 1]);
        return { outcome: "admitted" };
      },
      notifyOwner: async () => {},
    });
    await enqueueJob(db, { ...JOB, entity_key: entity });
    const r = await flaky.lease(db, authed(TOKEN_BULK), { wait_s: 0 });
    const res = await flaky.submit(db, authed(TOKEN_BULK), {
      lease: r.body.lease,
      status: "ok",
      body_gzip_b64: Buffer.from("z").toString("base64"),
    });
    const { rows } = await db.query(
      `select status from job where job_id = $1`,
      [Number(r.body.lease)],
    );
    await db.query(
      `update job set status = 'done', done_at = now() where job_id = $1`,
      [Number(r.body.lease)],
    );
    return { status: res.status, calls, job: rows[0].status };
  };

  const deadlock = await run(["40P01"], "#0CR");
  assert.deepEqual(
    deadlock,
    { status: 200, calls: 2, job: "done" },
    "a deadlock is retried and the job completes",
  );
  const race = await run(["23505"], "#0Q9");
  assert.deepEqual(race, { status: 200, calls: 2, job: "done" });
  const twice = await run(["40P01", "40P01"], "#08P");
  assert.deepEqual(
    twice,
    { status: 500, calls: 2, job: "leased" },
    "once, not a loop: the second failure answers 500 and holds the lease",
  );
  const other = await run(["42703"], "#0RU");
  assert.deepEqual(
    other,
    { status: 500, calls: 1, job: "leased" },
    "a deterministic error is not retried",
  );
});

test("concurrent lease calls from one token never exceed the cap (issue #5)", async () => {
  await db.query(`delete from job`);
  for (const t of ["#0QLG889LG", "#00J00U28", "#0CC2QGGUU", "#0UPV0C08"]) {
    await enqueueJob(db, { ...JOB, entity_key: t });
  }
  // Three simultaneous calls on three separate connections — the race
  // the sequential cap test never exercised.
  const conns = await Promise.all(
    [1, 2, 3].map(async () => {
      const c = new pg.Client({ connectionString: DB_URL });
      await c.connect();
      return c;
    }),
  );
  try {
    const results = await Promise.all(
      conns.map((c) => door.lease(c, authed(TOKEN_BULK), { wait_s: 0 })),
    );
    const granted = results.filter((r) => r.status === 200 && r.body.job);
    const capped = results.filter((r) => r.status === 429);
    assert.equal(granted.length, 2, "exactly the cap is granted");
    assert.equal(capped.length, 1, "the third is refused, never a third lease");
    const { rows: outstanding } = await db.query(
      `select count(*)::int n from job j join gateway g on g.gateway_id = j.leased_by
       where g.name = 'bulk-op' and j.status = 'leased'`,
    );
    assert.equal(outstanding[0].n, 2);

    // A different gateway is independent of bulk-op's lock and cap.
    const other = await door.lease(conns[0], authed(TOKEN_LIVE), { wait_s: 0 });
    assert.equal(other.status, 200);
    assert.ok(other.body.job, "another gateway still leases concurrently");

    // Submitting releases capacity: the next lease succeeds.
    const done = await door.submit(db, authed(TOKEN_BULK), {
      lease: granted[0].body.lease,
      status: "ok",
      body_gzip_b64: Buffer.from("z").toString("base64"),
      fetched_at: new Date().toISOString(),
    });
    assert.equal(done.status, 200);
    const again = await door.lease(db, authed(TOKEN_BULK), { wait_s: 0 });
    assert.equal(again.status, 200);
    assert.ok(again.body.job, "capacity released by the submit");
    for (const r of [granted[1], again, other]) {
      const tok = r === other ? TOKEN_LIVE : TOKEN_BULK;
      await door.submit(db, authed(tok), {
        lease: r.body.lease,
        status: "ok",
        body_gzip_b64: Buffer.from("z").toString("base64"),
        fetched_at: new Date().toISOString(),
      });
    }
  } finally {
    await Promise.all(conns.map((c) => c.end()));
  }
});

test("a rejected admission never advances last_success_at; contact is still recorded (issue #7)", async () => {
  const rejecting = makeCollectorDoor({
    ingest: async () => ({ outcome: "rejected", errors: ["body:unparseable"] }),
    notifyOwner: async () => {},
  });
  await db.query(`delete from job`);
  await enqueueJob(db, { ...JOB, entity_key: "#REJECT1" });
  const before = await gatewayRow("bulk-op");
  assert.equal(
    before.last_success_at,
    null,
    "mocked ingest never stamped success",
  );
  const r = await rejecting.lease(db, authed(TOKEN_BULK), { wait_s: 0 });
  const res = await rejecting.submit(db, authed(TOKEN_BULK), {
    lease: r.body.lease,
    status: "ok", // the client SAYS ok...
    body_gzip_b64: Buffer.from("z").toString("base64"),
    fetched_at: new Date().toISOString(),
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.outcome, "rejected");
  assert.deepEqual(res.body.admission_errors, ["body:unparseable"]);
  const after = await gatewayRow("bulk-op");
  assert.equal(after.last_success_at, null, "...but admission decides success");
  assert.equal(
    Number(after.results_submitted),
    Number(before.results_submitted) + 1,
    "contact is still counted",
  );
  assert.equal(after.missed_streak, 0, "a submit resets the streak");
});

test("abandoned leases reach quarantine when ANOTHER actor settles first (issue #6)", async () => {
  await db.query(`delete from job`);
  await db.query(
    `update gateway set missed_streak = 8 where name = 'abandon-other'`,
  );
  for (const t of ["#ABN1", "#ABN2"]) {
    await enqueueJob(db, { ...JOB, entity_key: t });
    const r = await door.lease(db, authed(TOKEN_ABANDON_OTHER), { wait_s: 0 });
    assert.equal(r.status, 200);
  }
  await db.query(
    `update job set leased_at = now() - interval '10 minutes' where status = 'leased'`,
  );
  // The scheduler (or any other collector) settles before the owner polls.
  const settled = await settleLeases(db);
  assert.equal(settled.missed, 2, "the expiries are attributed at settlement");
  assert.equal((await gatewayRow("abandon-other")).missed_streak, 10);

  // Pre-fix: ownership was already cleared, so this poll saw streak 8.
  const quarantined = await door.lease(db, authed(TOKEN_ABANDON_OTHER), {
    wait_s: 0,
  });
  assert.equal(quarantined.status, 409);
  const gw = await gatewayRow("abandon-other");
  assert.equal(gw.status, "draining");
  assert.equal(gw.missed_streak, 10, "no double count on the owner's poll");
  assert.equal(notices.at(-1).kind, "gateway_quarantined");
  const stats = await ledgerStats(db);
  assert.ok(stats.queued_bulk >= 1, "expired leases requeued, not lost");
});

test("owner-first settlement charges the same (issue #6)", async () => {
  await db.query(`delete from job`);
  await db.query(
    `update gateway set missed_streak = 9 where name = 'abandon-owner'`,
  );
  await enqueueJob(db, { ...JOB, entity_key: "#ABN3" });
  const r = await door.lease(db, authed(TOKEN_ABANDON_OWNER), { wait_s: 0 });
  assert.equal(r.status, 200);
  await db.query(
    `update job set leased_at = now() - interval '10 minutes' where status = 'leased'`,
  );
  // Settlement runs on the scheduler tick since 2026-09-11, never per
  // lease call; the owner's own poll then reads the settled streak.
  await settleLeases(db);
  const quarantined = await door.lease(db, authed(TOKEN_ABANDON_OWNER), {
    wait_s: 0,
  });
  assert.equal(quarantined.status, 409);
  assert.equal((await gatewayRow("abandon-owner")).missed_streak, 10);
});

test("client version gate: parses real client strings, fails open on unknown", () => {
  // Clients report a build string, not a bare semver.
  assert.deepEqual(parseClientVersion("v2.0.19"), [2, 0, 19]);
  assert.deepEqual(parseClientVersion("py-v2.0.19"), [2, 0, 19]);
  assert.deepEqual(parseClientVersion("2.0.0"), [2, 0, 0]);
  // A local build names no version, and must not be judged as one.
  assert.equal(parseClientVersion("dev"), null);
  assert.equal(parseClientVersion("py-dev"), null);
  assert.equal(parseClientVersion(""), null);
  assert.equal(parseClientVersion(undefined), null);

  // The generation that predates the rename is below 2.0.0.
  assert.equal(clientMeetsMinimum("v0.1.16", "2.0.0"), false);
  assert.equal(clientMeetsMinimum("py-v0.1.17", "2.0.0"), false);
  // The current generation clears it, in both clients.
  assert.equal(clientMeetsMinimum("v2.0.19", "2.0.0"), true);
  assert.equal(clientMeetsMinimum("py-v2.0.19", "2.0.0"), true);
  // Exactly the minimum is allowed; "at least" is not "greater than".
  assert.equal(clientMeetsMinimum("2.0.0", "2.0.0"), true);
  // Ordering is numeric, not lexical: 10 > 9 even though "10" < "9".
  assert.equal(clientMeetsMinimum("v2.0.10", "2.0.9"), true);
  assert.equal(clientMeetsMinimum("v2.0.9", "2.0.10"), false);
  assert.equal(clientMeetsMinimum("v3.0.0", "2.9.9"), true);
  assert.equal(clientMeetsMinimum("v1.9.9", "2.0.0"), false);

  // FAIL OPEN. An unparseable version, on either side, is allowed
  // through: this gate retires stale clients, it does not authenticate
  // anyone, and a formatting slip must never become a fleet outage.
  assert.equal(clientMeetsMinimum("dev", "2.0.0"), true);
  assert.equal(clientMeetsMinimum("", "2.0.0"), true);
  assert.equal(clientMeetsMinimum("v2.0.19", "not-a-version"), true);
});

test("a too-old client is refused work but NEVER refused config", async (t) => {
  const stale = {
    ...authed(TOKEN_BULK),
    headers: {
      ...authed(TOKEN_BULK).headers,
      "x-collector-version": "v3.0.5",
    },
  };
  const current = {
    ...authed(TOKEN_BULK),
    headers: {
      ...authed(TOKEN_BULK).headers,
      "x-collector-version": "v3.0.6",
    },
  };

  // Off by default: the gate cannot bite until it is switched on.
  delete process.env.COLLECTOR_MIN_ENFORCE;
  assert.equal((await door.lease(db, stale, {})).status !== 426, true);

  process.env.COLLECTOR_MIN_ENFORCE = "1";
  t.after(() => delete process.env.COLLECTOR_MIN_ENFORCE);

  const leased = await door.lease(db, stale, {});
  assert.equal(leased.status, 426);
  assert.equal(leased.body.error, "client_too_old");
  assert.equal(leased.body.min_client_version, "3.0.6");

  const submitted = await door.submit(db, stale, { lease: 1 });
  assert.equal(submitted.status, 426);

  // The one route that must always answer: it is how a stale client
  // learns which binary to install. Locking it out here would strand
  // the collector permanently.
  const cfg = await door.config(db, stale);
  assert.equal(cfg.status, 200);
  assert.equal(cfg.body.min_client_version, "3.0.6");
  assert.equal(cfg.body.update["go-darwin-arm64"].version, "2.0.0");

  // Every retired generation is refused, including the former minimum.
  for (const version of ["v2.0.30", "py-v2.0.35", "v3.0.0"]) {
    const old = {
      ...stale,
      headers: { ...stale.headers, "x-collector-version": version },
    };
    assert.equal((await door.lease(db, old, {})).status, 426, version);
    assert.equal(
      (await door.submit(db, old, { lease: 1 })).status,
      426,
      version,
    );
    assert.equal((await door.config(db, old)).status, 200, version);
  }

  // Exactly the minimum and later versions still reach the work routes.
  assert.notEqual((await door.lease(db, current, {})).status, 426);
  assert.notEqual((await door.submit(db, current, { lease: 1 })).status, 426);
  const newer = {
    ...current,
    headers: { ...current.headers, "x-collector-version": "v3.0.7" },
  };
  assert.notEqual((await door.lease(db, newer, {})).status, 426);
});

// --------------------------------------------------------------- #11
test("per-token request budgets are enforced, isolated, and recoverable", async () => {
  const acct = await db.query(`select account_id from account limit 1`);
  const mkGateway = async (name, token) => {
    await db.query(
      `insert into gateway (owner_account_id, name, token_hash, channel, status)
       values ($1, $2, $3, 'bulk', 'active')`,
      [acct.rows[0].account_id, name, sha256(token)],
    );
    return (await gatewayRow(name)).gateway_id;
  };
  const TOKEN_A = "emcg_budget_a";
  const TOKEN_B = "emcg_budget_b";
  const idA = await mkGateway("budget-a", TOKEN_A);
  await mkGateway("budget-b", TOKEN_B);

  // Config is the tight budget: a collector reads it on start and
  // refreshes hourly, so the cap is far above use but still bounds the
  // cheapest flood. Spend it directly rather than issuing 120 calls.
  const spend = (gatewayId, kind, n) =>
    db.query(
      `insert into rate_limit (bucket, window_start, count)
       values ($1, date_trunc('hour', now()), $2)
       on conflict (bucket, window_start) do update set count = $2`,
      [`collector-${kind}#${gatewayId}`, n],
    );

  // Just under: still served.
  await spend(idA, "config", 119);
  const ok = await door.config(db, authed(TOKEN_A));
  assert.equal(ok.status, 200, "the last call inside the budget is served");

  // Over: a structured refusal that tells the client when to return.
  const refused = await door.config(db, authed(TOKEN_A));
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error, "rate_limited");
  assert.equal(refused.body.scope, "config");
  assert.equal(refused.body.limit_per_hour, 120);
  assert.ok(refused.body.retry_after_s > 0);
  assert.ok(refused.body.retry_after_s <= 3600);
  assert.equal(
    refused.headers["retry-after"],
    String(refused.body.retry_after_s),
    "the header and the body agree",
  );

  // Budgets are per TOKEN: exhausting one collector never touches
  // another, which is the whole point of a per-token budget.
  assert.equal((await door.config(db, authed(TOKEN_B))).status, 200);

  // And they are per SCOPE: a spent config budget does not stop the
  // collector doing its actual work.
  assert.notEqual(
    (await door.lease(db, authed(TOKEN_A), {})).status,
    429,
    "config exhaustion must not halt collection",
  );

  // The work budget stops leases and submits alike.
  await spend(idA, "work", 10_000);
  const leaseRefused = await door.lease(db, authed(TOKEN_A), {});
  assert.equal(leaseRefused.status, 429);
  assert.equal(leaseRefused.body.scope, "work");
  const submitRefused = await door.submit(db, authed(TOKEN_A), { lease: 1 });
  assert.equal(submitRefused.status, 429, "a refused submit is metered too");
  assert.equal((await door.lease(db, authed(TOKEN_B), {})).status, 200);

  // The window is fixed, not sliding: the next hour is a clean slate.
  await db.query(
    `update rate_limit set window_start = window_start - interval '1 hour'
     where bucket like 'collector-%#' || $1`,
    [idA],
  );
  assert.equal(
    (await door.config(db, authed(TOKEN_A))).status,
    200,
    "the budget recovers when the window rolls",
  );

  // An unauthenticated caller is refused before it can charge - or
  // choose - any bucket. Metering ahead of auth would let a stranger
  // fill the table with buckets of their own naming.
  const countBuckets = async () =>
    (
      await db.query(
        `select count(*)::int as n from rate_limit where bucket like 'collector-%'`,
      )
    ).rows[0].n;
  const before = await countBuckets();
  const anon = await door.config(db, authed("emcg_not_a_real_token"));
  assert.equal(anon.status, 401);
  assert.equal(
    await countBuckets(),
    before,
    "a refused caller charges nothing and creates no bucket",
  );
});

// 0184: the door stamps what the collector says it runs, on every call,
// and the pages read a signed badge from it against every named release.
test("every door call stamps the build; the badge reads it against named releases", async () => {
  const SIGNED_NOW = sha256("collector v3.0.4 linux arm64");
  const SIGNED_BEFORE = sha256("collector v3.0.3 linux arm64");
  const FP = "SHA256:mktajl7kjMESYLyiY34rRu9hLTL6+EJS3I6aa/sGqeU";
  await db.query(
    `insert into collector_release_history (platform, version, sha256, url)
     values ('go-linux-arm64', 'v3.0.4', $1, 'u'), ('go-linux-arm64', 'v3.0.3', $2, 'u'),
            ('go-linux-amd64', 'v3.0.4', $3, 'u')`,
    [SIGNED_NOW, SIGNED_BEFORE, sha256("collector v3.0.4 linux amd64")],
  );
  const call = (headers) =>
    door.config(db, {
      headers: { ...authed(TOKEN_LIVE).headers, ...headers },
    });
  const badge = async () => {
    const { rows } = await db.query(
      `select g.last_seen_sha, g.binary_sha256, g.release_key_fingerprints,
              ${RELEASE_SIGNED_SQL}
       from gateway g where name = 'live-own'`,
    );
    return { row: rows[0], state: signatureState(rows[0]) };
  };

  // An older client: no hash, no key. Unverified, never a blank badge.
  assert.equal((await call({ "x-collector-version": "v3.0.1" })).status, 200);
  assert.equal((await badge()).state, "unverified");

  // The named build for its version, reported in capitals: signed.
  await call({
    "x-collector-version": "v3.0.4",
    "x-collector-binary-sha256": SIGNED_NOW.toUpperCase(),
    "x-collector-release-key": FP,
  });
  let b = await badge();
  assert.equal(b.state, "signed");
  assert.equal(b.row.binary_sha256, SIGNED_NOW);
  assert.equal(b.row.release_key_fingerprints, FP);
  assert.equal(b.row.last_seen_sha, "v3.0.4");

  // One release behind still verifies: history, not the current row.
  await call({
    "x-collector-version": "v3.0.3",
    "x-collector-binary-sha256": SIGNED_BEFORE,
  });
  assert.equal((await badge()).state, "signed");

  // A named hash under another version's name is not that version.
  await call({
    "x-collector-version": "v3.0.3",
    "x-collector-binary-sha256": SIGNED_NOW,
  });
  assert.equal((await badge()).state, "mismatch");

  // A local build says dev whatever it hashes to.
  await call({
    "x-collector-version": "dev",
    "x-collector-binary-sha256": sha256("my local build"),
  });
  assert.equal((await badge()).state, "dev_build");

  // A client that stops sending the hash loses the badge; the version
  // it last reported stays, as ingest's stamp does.
  await call({});
  b = await badge();
  assert.equal(b.state, "dev_build", "version kept, and it was dev");
  assert.equal(b.row.binary_sha256, null);
  await call({ "x-collector-version": "v3.0.4" });
  assert.equal((await badge()).state, "unverified");
});

test("the owner vets every operator (2026-11-23): a pending collector leases and submits nothing; approved, its first ADMITTED submit makes it active", async () => {
  const token = "emcg_probation_raise_token";
  const {
    rows: [acct],
  } = await db.query(`select account_id from account limit 1`);
  await db.query(
    `insert into gateway (owner_account_id, name, token_hash, channel, status)
     values ($1, 'probation-raise', $2, 'bulk', 'pending')`,
    [acct.account_id, sha256(token)],
  );
  let ingested = 0;
  const rejecting = makeCollectorDoor({
    ingest: async () => {
      ingested += 1;
      return { outcome: "rejected", errors: ["body:unparseable"] };
    },
    notifyOwner: async () => {},
  });
  await db.query(`delete from job`);
  await enqueueJob(db, { ...JOB, entity_key: "#RETRY1" });

  // Waiting for approval: work is queued, and none of it is handed over.
  const early = await rejecting.lease(db, authed(token), { wait_s: 0 });
  assert.equal(early.status, 401, "a pending collector leases nothing");
  const { rows: queued } = await db.query(
    `select status from job where entity_key = '#RETRY1'`,
  );
  assert.equal(queued[0].status, "queued", "the job stays for an approved one");
  // Nor can it hand in a result, even against a live lease it did not
  // earn: the payload never reaches ingest.
  const held = await rejecting.lease(db, authed(TOKEN_BULK), { wait_s: 0 });
  assert.equal(held.status, 200);
  const forged = await rejecting.submit(db, authed(token), {
    lease: held.body.lease,
    status: "ok",
    body_gzip_b64: Buffer.from("z").toString("base64"),
    fetched_at: new Date().toISOString(),
  });
  assert.equal(forged.status, 401, "a pending collector submits nothing");
  assert.equal(ingested, 0, "nothing reached the record");
  await db.query(`delete from job`);

  // The owner approves it (Admin: pending -> probation), and it leases.
  await db.query(
    `update gateway set status = 'probation' where name = 'probation-raise'`,
  );
  await enqueueJob(db, { ...JOB, entity_key: "#RETRY1" });
  const first = await rejecting.lease(db, authed(token), { wait_s: 0 });
  assert.equal(first.status, 200, "probation leases: approved by the owner");
  const refused = await rejecting.submit(db, authed(token), {
    lease: first.body.lease,
    status: "ok",
    body_gzip_b64: Buffer.from("z").toString("base64"),
    fetched_at: new Date().toISOString(),
  });
  assert.equal(refused.body.outcome, "rejected");
  assert.equal(
    (await gatewayRow("probation-raise")).status,
    "probation",
    "a rejected payload promotes nothing",
  );

  await enqueueJob(db, { ...JOB, entity_key: "#RETRY2" });
  const second = await door.lease(db, authed(token), { wait_s: 0 });
  const admitted = await door.submit(db, authed(token), {
    lease: second.body.lease,
    status: "ok",
    body_gzip_b64: Buffer.from("z").toString("base64"),
    fetched_at: new Date().toISOString(),
  });
  assert.equal(admitted.body.outcome, "admitted");
  assert.equal(
    (await gatewayRow("probation-raise")).status,
    "active",
    "its first admitted fetch makes it active",
  );
  // A collector drained while it held a lease hands it back and stays
  // drained: only probation is promoted.
  await enqueueJob(db, { ...JOB, entity_key: "#RETRY3" });
  const third = await door.lease(db, authed(token), { wait_s: 0 });
  await db.query(
    `update gateway set status = 'draining' where name = 'probation-raise'`,
  );
  await door.submit(db, authed(token), {
    lease: third.body.lease,
    status: "ok",
    body_gzip_b64: Buffer.from("z").toString("base64"),
    fetched_at: new Date().toISOString(),
  });
  assert.equal((await gatewayRow("probation-raise")).status, "draining");
  await db.query(
    `update gateway set status = 'revoked' where name = 'probation-raise'`,
  );
});

test("submit rechecks recording intent and lease generation at fetch-only commit", async () => {
  const { fixture } = await import("../../ingest/test/helpers.mjs");
  const { processResult } = await import("../../ingest/src/pipeline.mjs");
  const { makeLive } = await import("../../tools/src/live.mjs");
  const { gzipSync } = await import("node:zlib");
  const reader = new pg.Client({ connectionString: DB_URL });
  await reader.connect();
  try {
    const tag = "#0CLVCJQG";
    const body = await fixture("player/profile.json");
    body.tag = tag;
    const live = makeLive({ enqueue: enqueueJob });
    const {
      rows: [gw],
    } = await db.query("select gateway_id from gateway where token_hash=$1", [
      sha256(TOKEN_LIVE),
    ]);
    for (const mode of ["expired", "completed", "upgraded"]) {
      const job = await enqueueJob(db, {
        endpoint: "player",
        entity_key: tag,
        lane: "live",
        record: false,
      });
      await db.query(
        "update job set status='leased',leased_by=$1,leased_at=now(),attempts=1 where job_id=$2",
        [gw.gateway_id, job.job_id],
      );
      let submitted;
      const submitter = makeCollectorDoor({
        ingest: async (client, msg, lease) => {
          assert.equal(msg.job.record, false);
          if (mode === "expired")
            await reader.query("update job set attempts=2 where job_id=$1", [
              job.job_id,
            ]);
          if (mode === "upgraded") {
            const r = await live(reader, {
              endpoint: "player",
              entityKey: tag,
            });
            assert.equal(r.job_id, Number(job.job_id));
            assert.equal(r.minted, false);
          }
          return processResult(client, msg, lease);
        },
      });
      const submit = () =>
        submitter.submit(db, authed(TOKEN_LIVE), {
          lease: job.job_id,
          status: "ok",
          body_gzip_b64: gzipSync(JSON.stringify(body)).toString("base64"),
          fetched_at: new Date().toISOString(),
        });
      if (mode === "completed") {
        await db.query("update budget_state set tokens=1");
        const racing = makeLive({
          enqueue: enqueueJob,
          markRecord: async (client, id) => {
            submitted = await submit();
            const { recordOpenJob } =
              await import("../../ledger/src/ledger.mjs");
            return recordOpenJob(client, id);
          },
        });
        const r = await racing(reader, { endpoint: "player", entityKey: tag });
        assert.equal(r.minted, true);
        assert.notEqual(r.job_id, Number(job.job_id));
        assert.equal(
          (await db.query("select tokens::int n from budget_state")).rows[0].n,
          0,
        );
        await db.query("update job set status='done' where job_id=$1", [
          r.job_id,
        ]);
      } else submitted = await submit();
      assert.equal(submitted.status, mode === "expired" ? 400 : 200);
      const {
        rows: [state],
      } = await db.query(
        `select status,record,
 (select count(*)::int from live_fetch_result where job_id=$1) as fetched,
 (select count(*)::int from api_receipt where job_id=$1) as recorded from job where job_id=$1`,
        [job.job_id],
      );
      assert.deepEqual(state, {
        status: mode === "expired" ? "leased" : "done",
        record: mode === "upgraded",
        fetched: Number(mode === "completed"),
        recorded: Number(mode === "upgraded"),
      });
      if (mode === "expired")
        await db.query("update job set status='done' where job_id=$1", [
          job.job_id,
        ]);
    }
  } finally {
    await reader.end();
  }
});
