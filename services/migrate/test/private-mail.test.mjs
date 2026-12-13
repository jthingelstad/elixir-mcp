import { test } from "node:test";
import assert from "node:assert/strict";
import { scratchDb } from "../../../infra/test-support/scratch-db.mjs";
import { removeAccount } from "@elixir-mcp/auth/account-remove";
import { upsertIssue, recordSend } from "@elixir-mcp/mail/ledger";
import { randomUUID } from "node:crypto";
import { lastDigests } from "../../jobs/src/email/index.mjs";

test("clear owned mail before losing its source, including unsent and manual issues", async () => {
  const s = await scratchDb("private_mail");
  const { db } = s;
  try {
    for (const via of ["self", "admin", "ops"]) {
      await db.query("begin");
      const {
        rows: [{ account_id: id }, { account_id: other }],
      } = await db.query(
        "insert into account(email_hash,status) values('one','approved'),('two','approved') returning account_id",
      );
      const {
        rows: [f],
      } = await db.query(
        "insert into feedback(account_id,surface,message) values($1,'web','canary-question') returning feedback_id",
        [id],
      );
      const privateIssue = {
        kind: "feedback_answer",
        periodKey: "manual",
        subjectKey: String(f.feedback_id),
        ownerId: id,
        facts: { response: "canary-answer" },
      };
      const personal = await upsertIssue(db, privateIssue);
      assert.equal(
        (
          await db.query("select facts from email_issue where issue_id=$1", [
            personal,
          ])
        ).rows[0].facts,
        null,
      );
      await recordSend(db, personal, id, { sendId: randomUUID() });
      await db.query(
        `update email_issue set facts='{"question":"canary-question","response":"canary-answer"}' where issue_id=$1`,
        [personal],
      );
      await db.query(
        `insert into email_issue(kind,period_key,subject_key,facts)
select k,'week~m1',$1,'{"nickname":"canary-name"}' from unnest(array['tracking_report','digest_daily','year_recap_ready','activity_today','collector_activity']) k`,
        [id],
      );
      const shared = await upsertIssue(db, {
        kind: "clan_actions_waiting",
        periodKey: "day",
        subjectKey: "#0CLVCJQG",
        facts: { source: "clan" },
      });
      for (const account of [id, other])
        await recordSend(db, shared, account, { sendId: randomUUID() });
      const old = await upsertIssue(db, {
        kind: "tracking_report",
        periodKey: "day",
        ownerId: other,
        subjectKey: other,
        facts: { cadence: "daily", nickname: "canary-name" },
      });
      await recordSend(db, old, other, { sendId: randomUUID() });
      for (const dryRun of [true, false]) {
        const r = await removeAccount(db, { accountId: id, dryRun, via });
        assert.equal(r.removed.email_issue, 6);
        assert.equal(
          (
            await db.query(
              "select from email_issue where facts::text like '%canary%'",
            )
          ).rowCount,
          dryRun ? 6 : 0,
        );
      }
      assert.equal(await upsertIssue(db, privateIssue), null);
      await recordSend(db, shared, id, { sendId: randomUUID() });
      assert.deepEqual(
        (
          await db.query(
            "select account_id from email_send where issue_id=$1",
            [shared],
          )
        ).rows,
        [{ account_id: other }],
      );
      assert.equal((await lastDigests(db, "tracking_report", [other])).size, 0);
      await db.query("rollback");
    }
  } finally {
    await s.drop();
  }
});
