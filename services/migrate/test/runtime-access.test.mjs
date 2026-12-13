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
        await db.query("delete from battle_participant where false");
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
