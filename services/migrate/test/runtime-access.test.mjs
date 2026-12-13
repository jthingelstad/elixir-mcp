import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { scratchDb } from "../../../infra/test-support/scratch-db.mjs";
import { checkDatabaseAccess } from "../../../infra/scripts/parameters.mjs";
import { grantRuntime, reconcileRuntime } from "../src/runtime-access.mjs";
import { sweepOperationalRows } from "../../jobs/src/index.mjs";
import { removeAccount } from "../../../packages/auth/src/account-remove.mjs";
import { TRIMMED } from "../../../packages/record/src/retention.mjs";
import {
  accountsToWake,
  clansToWake,
} from "../../../packages/syndication/src/wake.mjs";

test("a deploy cannot switch traffic before role preparation", async () => {
  for (const stage of ["legacy", "prepare", undefined])
    checkDatabaseAccess(stage, false);
  for (const stage of ["collector", "app", "isolated"]) {
    assert.throws(() => checkDatabaseAccess(stage, false), /prepare/);
    checkDatabaseAccess(stage, true);
  }
  assert.equal(await reconcileRuntime(null, {}), false);
});

const fixture = {
  DATABASE_ACCESS: "prepare",
  DB_APP_PASSWORD: "A:/@%?#'\\".padEnd(40, "!"),
  DB_WORKER_PASSWORD: "b".repeat(64),
  DB_COLLECTOR_PASSWORD: "C".repeat(40),
};

test("a malformed preparation can be replaced but cannot move traffic", async () => {
  for (const value of [
    undefined,
    "x".repeat(39),
    "x".repeat(40) + "\n",
    fixture.DB_COLLECTOR_PASSWORD,
  ]) {
    const env = { ...fixture, DB_APP_PASSWORD: value };
    const ready = await reconcileRuntime(null, env);
    assert.equal(ready, false);
    assert.throws(() => checkDatabaseAccess("collector", ready), /prepare/);
    await assert.rejects(
      reconcileRuntime(null, { ...env, DATABASE_ACCESS: "isolated" }),
      /distinct/,
    );
  }
});

test("generated passwords and legacy hex pass validation before database work", async () => {
  const started = new Error("reached the transaction");
  const db = {
    query: async () => {
      throw started;
    },
  };
  await assert.rejects(reconcileRuntime(db, fixture), (err) => err === started);
});

test("pg keeps punctuation outside the connection URL", () => {
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import pg from 'pg';
    import assert from 'node:assert/strict';
    const client=new pg.Client({connectionString:"postgres://elixir_runtime_app@localhost:5432/test?sslmode=verify-full"});
    assert.equal(client.user,"elixir_runtime_app");
    assert.equal(client.password,process.env.PGPASSWORD);
    assert.ok(client.ssl);
  `,
    ],
    { env: { PGPASSWORD: fixture.DB_APP_PASSWORD } },
  );
});

test("runtime roles can use their own tables but cannot change the schema or migration ledger", async () => {
  const s = await scratchDb("runtime_access");
  const { db } = s;
  try {
    await db.query("begin");
    for (const kind of ["app", "collector", "worker"]) {
      const role = "scratch_" + randomUUID().replaceAll("-", "");
      await db.query(`create role ${role} nologin`);
      await grantRuntime(db, kind, role);
      await grantRuntime(db, kind, role);
      await db.query(`set local role ${role}`);
      const denied = async (sql) => {
        await db.query("savepoint negative");
        await assert.rejects(db.query(sql), { code: "42501" });
        await db.query("rollback to negative");
      };
      await denied("create table public.unexpected (id int)");
      await denied("delete from schema_migrations where false");
      await denied("alter table account add column unexpected int");
      if (kind === "collector") {
        await db.query("select job_id from job limit 0 for update");
        await db.query(
          "select account_id,role,is_owner,kind,max_player_recordings from account where false for update",
        );
        await accountsToWake(db, "#ABC");
        await clansToWake(db, "#ABC");
        for (const table of [
          "battle",
          "battle_participant",
          "api_receipt",
          "api_payload",
          "gateway",
        ]) {
          await denied(`delete from ${table} where false`);
          assert.equal(
            (
              await db.query(
                "select has_table_privilege(current_user,$1,'DELETE') as allowed",
                [table],
              )
            ).rows[0].allowed,
            false,
          );
        }
        for (const table of [
          "player_daily_battle_rollup",
          "live_fetch_result",
          "account_clan",
        ])
          await db.query(`delete from ${table} where false`);
        await denied("select email from account");
        await denied("select * from session");
        await denied("select * from service_token");
        await denied("select * from timeline_discord");
        await denied("delete from claim where false");
      } else {
        await db.query("select max(id) from schema_migrations");
        await db.query("select account_id from account limit 0");
        if (kind === "app") {
          await db.query("delete from timeline_reader where false");
          // Account removal generates part of its SQL from a table list.
          const {
            rows: [account],
          } = await db.query(
            "insert into account(email_hash,status) values ('scratch-removal','approved') returning account_id",
          );
          const result = await removeAccount(db, {
            accountId: account.account_id,
            dryRun: false,
            via: "self",
          });
          assert.equal(result.dry_run, false);
          assert.ok(result.removed);
          await denied("delete from battle where false");
          await denied("delete from email_issue where false");
          await denied("delete from timeline_story where false");
        } else {
          await db.query("delete from timeline_story where false");
          for (const { table } of TRIMMED)
            await db.query(`delete from ${table} where false`);
          await denied("delete from service_token where false");
          const sweep = await sweepOperationalRows(db);
          assert.equal(sweep.session_ip_scrubbed, 0);
          await denied("update session set account_id=null where false");
          await denied("insert into session default values");
        }
      }
      await db.query("reset role");
    }
  } finally {
    await db.query("rollback");
    await s.drop();
  }
});

test("collector admits and replays every recording family after reconciliation", async () => {
  const { gzipSync } = await import("node:zlib");
  const { fixture } = await import("../../../packages/ingest/test/helpers.mjs");
  const { processResult } =
    await import("../../../packages/ingest/src/pipeline.mjs");
  const s = await scratchDb("grant_ingest");
  const { db } = s;
  const role = "scratch_" + randomUUID().replaceAll("-", "");
  try {
    await db.query(`create role ${role} nologin`);
    const {
      rows: [gw],
    } =
      await db.query(`with a as (insert into account(email_hash,status) values('role-fixture','approved') returning account_id)
 insert into gateway(owner_account_id,name,status,channel) select account_id,'scratch','active','live' from a returning gateway_id`);
    const matrix = async () =>
      (
        await db.query(
          "select table_name,privilege_type from information_schema.role_table_grants where grantee=$1 order by 1,2",
          [role],
        )
      ).rows;
    await grantRuntime(db, "collector", role);
    const first = await matrix();
    assert.ok(first.length > 0);
    await grantRuntime(db, "collector", role);
    assert.deepEqual(await matrix(), first);
    await db.query(`set role ${role}`);
    for (const file of [
      "player/profile",
      "player_battlelog/with_boat_and_duel",
      "clan/roster",
      "currentriverrace/war_day",
      "riverracelog/log",
      "cards/catalog",
      "events/bare_array",
    ]) {
      const body = await fixture(file + ".json");
      const endpoint = file.split("/")[0];
      const key =
        body.tag ??
        body.clan?.tag ??
        body[0]?.team?.[0]?.tag ??
        (endpoint === "riverracelog" ? "#J2RGCRVG" : "GLOBAL");
      const msg = {
        v: 1,
        gateway_id: gw.gateway_id,
        job: { endpoint, entity_key: key, lane: "live" },
        fetched_at: new Date().toISOString(),
        status: "ok",
        body_gzip_b64: gzipSync(JSON.stringify(body)).toString("base64"),
      };
      assert.equal((await processResult(db, msg)).outcome, "admitted", file);
      assert.equal((await processResult(db, msg)).outcome, "duplicate", file);
      const later = {
        ...msg,
        fetched_at: new Date(Date.parse(msg.fetched_at) + 1000).toISOString(),
      };
      assert.equal((await processResult(db, later)).outcome, "admitted", file);
    }
    const failure = await processResult(db, {
      v: 1,
      gateway_id: gw.gateway_id,
      job: { endpoint: "player", entity_key: "#0CLVCJQG", lane: "live" },
      fetched_at: new Date().toISOString(),
      status: "error",
      error: { kind: "transport" },
    });
    assert.equal(failure.outcome, "fetch_error");
  } finally {
    await db.query("rollback");
    await db.query("reset role");
    try {
      await db.query(`drop owned by ${role}; drop role ${role}`);
    } finally {
      await s.drop();
    }
  }
});

test("worker can freeze a recomputed year, notify it once and drain lifecycle", async () => {
  const { runYearRecapMail } =
    await import("../../jobs/src/email/year-recap-mail.mjs");
  const { clanLifecycle } = await import("../../jobs/src/clan.mjs");
  const { freezeYearRecaps } =
    await import("@elixir-mcp/record/year-recap-freeze");
  const s = await scratchDb("worker_freeze");
  const { db } = s;
  const role = "scratch_" + randomUUID().replaceAll("-", "");
  try {
    await db.query(`create role ${role} nologin`);
    await grantRuntime(db, "worker", role);
    await db.query(`insert into account(email_hash,email,status) values('worker-mail','worker@example.com','approved');
 insert into player(player_tag,name) values('#0CLVCJQG','Solo');
 insert into claim(account_id,player_tag,status,relationship,is_primary,created_at)
 select account_id,'#0CLVCJQG','verified','primary',true,'2026-01-02' from account;
 insert into year_recap(subject_kind,subject_tag,year,version,facts)
 values('player','#0CLVCJQG',2026,1,'{"activity":{"battles":300},"modes":{"played":["ladder","war","casual"],"trophy_road":{"best_trophies":9000}}}')`);
    await db.query(`set role ${role}`);
    assert.equal(await clanLifecycle(db).drain(), 0);
    const sent = [];
    const mail = () =>
      runYearRecapMail({
        db,
        spec: { year: 2026, dry_run: false },
        secret: "test-secret",
        enqueue: async (m) => sent.push(m),
      });
    assert.equal((await mail()).noticed, 1);
    assert.equal((await mail()).noticed, 0);
    assert.equal(sent.length, 1);
    const freeze = () =>
      freezeYearRecaps(db, {
        year: 2026,
        dryRun: false,
        now: new Date("2027-01-02T00:00:00Z"),
      });
    const r = await freeze();
    assert.equal(r.incomplete, false);
    assert.equal(r.frozen, 1);
    assert.equal((await freeze()).frozen, 0);
  } finally {
    await db.query("rollback");
    await db.query("reset role");
    try {
      await db.query(`drop owned by ${role}; drop role ${role}`);
    } finally {
      await s.drop();
    }
  }
});
