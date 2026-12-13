import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { scratchDb } from "../../../infra/test-support/scratch-db.mjs";
import { grantRuntime } from "../../migrate/src/runtime-access.mjs";
import { addClan, addPlayer, followAccountLinked } from "@elixir-mcp/claims";
import { makeVisitMarker } from "../src/visit-day.mjs";
import { runRemoval } from "../src/account-removal.mjs";

test("removal fences authenticated writers, in either lock order", async () => {
  const s = await scratchDb("remove_overlap");
  const { db } = s;
  const role = "scratch_" + randomUUID().replaceAll("-", "");
  const writer = new pg.Client({ connectionString: s.url });
  try {
    await writer.connect();
    await db.query(`create role ${role} nologin`);
    await grantRuntime(db, "app", role);
    await writer.query(`set role ${role}`);
    const person = async () => ({
      accountId: (
        await db.query(
          "insert into account(email_hash,status,role) values($1,'approved','member') returning account_id",
          [randomUUID()],
        )
      ).rows[0].account_id,
    });
    const other = await person();
    const shared = { tag: "#0J0RVYRR", via: "test" };
    assert.ok((await addPlayer(writer, other, shared)).ok);
    for (const via of ["self", "admin"]) {
      const who = await person();
      const { accountId } = who;
      assert.ok((await addPlayer(writer, who, shared)).ok);
      assert.ok(
        (
          await addClan(writer, who, {
            tag: "#0JVRYLGG",
            scope: "activity",
            via: "test",
          })
        ).ok,
      );
      await db.query(`set role ${role}`);
      const add = () =>
        (via === "self" ? addPlayer : addClan)(writer, who, {
          tag: "#0CLVCJQG",
          via: "test",
        });
      let waiting;
      const held = {
        query: async (sql, args) => {
          if (sql === "commit") {
            waiting = add();
            const until = Date.now() + 3000;
            while (
              !(
                await db.query(
                  "select pg_backend_pid()=any(pg_blocking_pids($1)) as blocked",
                  [writer.processID],
                )
              ).rows[0].blocked
            )
              assert.ok(Date.now() < until, "add did not block behind removal");
          }
          return db.query(sql, args);
        },
      };
      const removal = await runRemoval(held, { accountId, via, dryRun: false });
      assert.equal(removal.refused, undefined);
      assert.equal((await waiting).error, "not_found");
      assert.equal((await add()).error, "not_found");
      for (const [reader, owner] of [
        [who, other],
        [other, who],
      ])
        assert.equal(
          (
            await followAccountLinked(writer, reader, owner.accountId, {
              via: "test",
            })
          ).error,
          "not_found",
        );
      await makeVisitMarker()(writer, accountId);
      await db.query("reset role");
      for (const table of [
        "claim",
        "account_clan",
        "account_follow",
        "account_visit_day",
      ])
        assert.equal(
          (
            await db.query(`select 1 from ${table} where account_id=$1`, [
              accountId,
            ])
          ).rowCount,
          0,
          table,
        );
      assert.deepEqual(
        (
          await db.query(
            "select subject_tag from recording where status='active'",
          )
        ).rows,
        [{ subject_tag: shared.tag }],
      );
      assert.equal(
        (await db.query("select 1 from job where entity_key='#0CLVCJQG'"))
          .rowCount,
        0,
      );
    }
  } finally {
    await db.query("rollback");
    await db.query("reset role");
    await writer.end();
    try {
      await db.query(`drop owned by ${role}; drop role ${role}`);
    } finally {
      await s.drop();
    }
  }
});
