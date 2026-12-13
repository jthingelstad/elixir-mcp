import { test } from "node:test";
import assert from "node:assert/strict";
import { scratchDb } from "../../../packages/ingest/test/helpers.mjs";
import { runFeedbackAnswers } from "../src/email/feedback-answers.mjs";
import { removeAccount } from "@elixir-mcp/auth/account-remove";
import { drainArchiveCleanup } from "@elixir-mcp/mail/archive";

test("feedback answers: one mail per settled, unread answer to a person; a revision is owed again; nothing twice", async () => {
  const s = await scratchDb("feedback_answers");
  const { db } = s;
  try {
    const account = async (hash, extra = "") =>
      (
        await db.query(
          `insert into account (email_hash, email, status${extra ? ", kind" : ""})
           values ($1, $2, 'approved'${extra ? ", $3" : ""}) returning account_id`,
          extra
            ? [hash, `${hash}@example.com`, extra]
            : [hash, `${hash}@example.com`],
        )
      ).rows[0].account_id;
    const person = await account("person");
    const switchedOff = await account("off");
    const owner = (
      await db.query(
        `insert into account (email_hash, email, status, is_owner, role)
         values ('owner', 'owner@example.com', 'approved', true, 'owner') returning account_id`,
      )
    ).rows[0].account_id;
    await db.query(
      `insert into account_email_pref (account_id, kind, enabled, via) values ($1, 'feedback_answer', false, 'profile')`,
      [switchedOff],
    );
    // As answerFeedback writes an answer: the row and its timeline event
    // in one instant, the event carrying the answer's words (#536).
    const item = async (
      accountId,
      { ago = 20, seen = false, area = "ladder" } = {},
    ) =>
      (
        await db.query(
          `with f as (
             insert into feedback (account_id, surface, area, category, message, status,
                                   response, responded_at, response_seen_at)
             values ($1, 'web', $2, 'bug', 'The rank looked off', 'done',
                     'Fixed: it reads the live board now.',
                     now() - make_interval(mins => $3),
                     case when $4 then now() end)
             returning feedback_id, account_id, status, response, responded_at),
           e as (
             insert into account_event (account_id, kind, detail, created_at)
             select account_id, 'feedback_responded',
                    jsonb_build_object('feedback_id', feedback_id, 'status', status,
                                       'response', response, 'shipped_in', null),
                    responded_at
               from f)
           select feedback_id from f`,
          [accountId, area, ago, seen],
        )
      ).rows[0].feedback_id;
    /** A revised answer, as answerFeedback writes one. */
    const revise = (feedbackId, response, ago) =>
      db.query(
        `with f as (
           update feedback set response = $2,
                  responded_at = now() - make_interval(mins => $3), response_seen_at = null
            where feedback_id = $1
           returning feedback_id, account_id, status, response, responded_at)
         insert into account_event (account_id, kind, detail, created_at)
         select account_id, 'feedback_responded',
                jsonb_build_object('feedback_id', feedback_id, 'status', status,
                                   'response', response, 'shipped_in', null),
                responded_at
           from f`,
        [feedbackId, response, ago],
      );
    const due = await item(person);
    const read = await item(person, { seen: true });
    const fresh = await item(person, { ago: 1 });
    const off = await item(switchedOff);
    const own = await item(owner);
    // An item answered before 0204 was marked mailed by the migration;
    // one answered with no words is never mail.
    const sent = [];
    const opts = {
      db,
      secret: "test-secret",
      enqueue: async (m) => sent.push(m),
    };
    const r = await runFeedbackAnswers(opts);
    assert.equal(r.sent, 1, JSON.stringify(r));
    assert.equal(r.skipped, 3);
    assert.equal(sent[0].to, "person@example.com");
    assert.equal(sent[0].kind, "feedback_answer");
    assert.match(sent[0].subject, /^Answered: “The rank looked off”$/);
    assert.match(sent[0].text, /Fixed: it reads the live board now\./);
    assert.match(sent[0].html, new RegExp(`/settings/feedback/${due}`));
    assert.ok(sent[0].unsubscribe.url, "a bulk kind, one-click off");
    const { rows } = await db.query(
      `select feedback_id, response_mailed_at is not distinct from responded_at as handled
         from feedback order by feedback_id`,
    );
    const handled = Object.fromEntries(
      rows.map((x) => [x.feedback_id, x.handled]),
    );
    assert.equal(handled[due], true);
    assert.equal(handled[read], true, "read where filed: handled, not mailed");
    assert.equal(handled[off], true);
    assert.equal(handled[own], true);
    assert.equal(handled[fresh], false, "not settled yet");
    const { rows: sends } = await db.query(
      `select s.account_id from email_send s join email_issue i using (issue_id)
        where i.kind = 'feedback_answer'`,
    );
    assert.equal(sends.length, 1);

    // Nothing twice.
    assert.equal((await runFeedbackAnswers(opts)).sent, 0);
    // A revised answer is news again: a new mail with its own send id.
    await revise(due, "Fixed, and backfilled.", 15);
    const again = await runFeedbackAnswers(opts);
    assert.equal(again.sent, 1);
    assert.notEqual(sent[1].send_id, sent[0].send_id);
    assert.match(sent[1].text, /Fixed, and backfilled\./);
    // Settled later, the fresh one goes too.
    // One statement, one now(): the row and its event keep one instant.
    await db.query(
      `with e as (
         update account_event set created_at = now() - interval '11 minutes'
          where kind = 'feedback_responded' and detail->>'feedback_id' = $1::text)
       update feedback set responded_at = now() - interval '11 minutes' where feedback_id = $1::bigint`,
      [fresh],
    );
    // Crash before handoff, after queue acceptance, then after recording
    // the send. A repeat may reach the relay twice, with one identity.
    const keys = [];
    const archive = {
      bucket: "archive",
      s3: {
        send: async (cmd) => {
          keys.push(cmd.input.Key);
          return {};
        },
      },
    };
    const retry = { ...opts, archive };
    await assert.rejects(
      runFeedbackAnswers({
        ...retry,
        enqueue: async () => {
          throw Error("outbox");
        },
      }),
      /outbox/,
    );
    const interrupt = (pattern) => ({
      ...retry,
      db: {
        query: (sql, args) => {
          if (pattern.test(sql)) throw Error("interrupted");
          return db.query(sql, args);
        },
      },
    });
    await assert.rejects(
      runFeedbackAnswers(interrupt(/insert into email_send/)),
      /interrupted/,
    );
    await assert.rejects(
      runFeedbackAnswers(interrupt(/update feedback set response_mailed_at/)),
      /interrupted/,
    );
    assert.equal((await runFeedbackAnswers(retry)).sent, 0);
    assert.equal(sent.length, 4);
    assert.equal(sent[2].send_id, sent[3].send_id);
    assert.equal(keys.length, 3);
    assert.equal(new Set(keys).size, 1);
    const ledger = await db.query(
      "select enqueued_at from email_send where send_id=$1",
      [sent[2].send_id],
    );
    assert.equal(ledger.rowCount, 1);
    assert.ok(
      keys[0].includes(ledger.rows[0].enqueued_at.toISOString().slice(0, 10)),
    );
    assert.ok(keys[0].includes(sent[2].send_id));
    assert.equal(
      (await db.query("select from mail_archive_cleanup")).rowCount,
      0,
    );

    // If removal wins before the next retry there is no feedback or send
    // row from which to recover the key. Only the interrupted body remains
    // alongside those already known to removal.
    await revise(due, "One more correction.", 18);
    await assert.rejects(
      runFeedbackAnswers(interrupt(/insert into email_send/)),
      /interrupted/,
    );
    const interruptedKey = keys.at(-1);
    assert.notEqual(interruptedKey, keys[0]);
    await db.query("begin");
    await removeAccount(db, { accountId: person, via: "self", dryRun: false });
    await db.query("commit");
    const removed = [];
    const result = await drainArchiveCleanup(db, {
      bucket: "archive",
      s3: {
        send: async (cmd) => {
          removed.push(...cmd.input.Delete.Objects.map((x) => x.Key));
          return {};
        },
      },
    });
    assert.ok(removed.includes(keys[0]));
    assert.ok(
      removed.includes(interruptedKey),
      "unrecorded feedback body must not survive removal",
    );
    assert.equal(result.pending, 0);
  } finally {
    await s.drop();
  }
});
