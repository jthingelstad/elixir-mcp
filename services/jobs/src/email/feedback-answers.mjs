/** feedback_answer (0204; Jamie, 2026-10-08): one mail per answer the
 *  maintainer writes, to the person who filed the item, from any part of
 *  Elixir. The answer is mailed only when it has settled (a few minutes,
 *  so a typo fixed straight away is one mail) and the filer has not
 *  already read it where they filed it. Event-based mail: no once-a-day
 *  gate ("One a day is for scheduled mail only", Jamie, 2026-10-12).
 *
 *  What it says is the answer's timeline item (#536 stage 2,
 *  `account_feedback_responded`), read through the composer
 *  (`accountWindowItems`, `digest`): the SQL here is delivery state only,
 *  what is owed and whether it may go. Sending marks nothing seen.
 *
 *  The journal is the item itself: response_mailed_at is the responded_at
 *  whose answer this drain has handled, sent or skipped. A revised answer
 *  moves responded_at and is owed a mail again. Each answer is its own
 *  issue (the item and the instant it was answered), so a retry after an
 *  enqueue that was not marked finds it already sent and only marks it.
 *  The jobs function has concurrency one. */
import { openJobsClient } from "../db.mjs";
import { createHash } from "node:crypto";
import { upsertIssue } from "@elixir-mcp/mail/ledger";
import { deliver } from "@elixir-mcp/mail/deliver";
import { emailOnSql } from "@elixir-mcp/mail/prefs";
import { MAIL_PATHS } from "@elixir-mcp/mail/paths";
import { accountWindowItems, digest } from "./digest.mjs";

const SETTLE_MINUTES = 10;
const ANSWER_KIND = "account_feedback_responded";

// A stable UUIDv8 scoped to the recipient and exact answer revision.
// The issue's creation time pins the archive day even after midnight.
function answerSendId(f) {
  const bytes = createHash("sha256")
    .update(`feedback-answer/${f.account_id}/${f.feedback_id}/${f.revision_us}`)
    .digest();
  bytes[6] = 0x80 | (bytes[6] & 0x0f);
  bytes[8] = 0x80 | (bytes[8] & 0x3f);
  const h = bytes.subarray(0, 16).toString("hex");
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    h.slice(12, 16),
    h.slice(16, 20),
    h.slice(20),
  ].join("-");
}

/** The answer's item: the account's own item for this feedback, answered
 *  at this instant (the row and its event are written in one statement,
 *  so they share it). Null when the record holds none. */
async function answerItem(db, { accountId, feedbackId, respondedAt }) {
  const atMs = respondedAt.getTime();
  const found = await accountWindowItems(db, {
    accountId,
    fromMs: atMs - 1000,
    toMs: atMs + 1000,
    kinds: new Set([ANSWER_KIND]),
    keyOf: (kind, f) =>
      String(f.feedback_id) === String(feedbackId) &&
      Date.parse(f.answered_at) === atMs
        ? `${f.feedback_id}/${f.answered_at}`
        : null,
  });
  // One mail per answer: the fold leads with the one answer, nothing rides.
  const { shown } = digest(found, {
    told: new Set(),
    order: (a, b) => b.at.localeCompare(a.at),
    fold: (news) => news.slice(0, 1),
  });
  return shown[0] ?? null;
}

/** The mail's facts, from the item alone. */
const mailFacts = (f) => ({
  feedback_id: String(f.feedback_id),
  area: f.area,
  category: f.category,
  status: f.status,
  message: f.message ?? "",
  filed_at: f.filed_at,
  response: f.response,
  answered_at: f.answered_at,
  shipped_in: f.shipped_in ?? null,
  link: MAIL_PATHS.feedback(f.feedback_id),
});

export async function runFeedbackAnswers({
  databaseUrl,
  db = null,
  enqueue,
  secret,
  archive = null,
  settleMinutes = SETTLE_MINUTES,
  remainingMs = null,
}) {
  const own = !db;
  if (own) {
    db = await openJobsClient(databaseUrl, { op: "feedback_answers" });
  }
  const result = { sent: 0, skipped: 0, details: [] };
  try {
    // Delivery state only: settled, not yet handled, and who it may go to.
    const { rows } = await db.query(
      `select f.feedback_id, f.account_id, f.responded_at,
              f.responded_at::text as responded_at_exact,
              (extract(epoch from f.responded_at)*1000000)::bigint as revision_us,
              f.response_seen_at,
              coalesce(btrim(f.response), '') <> '' as has_words,
              a.email, a.timezone, a.kind, a.status as account_status, a.is_owner,
              ${emailOnSql("f.account_id", "'feedback_answer'", "true")} as enabled
         from feedback f join account a on a.account_id = f.account_id
        where f.responded_at is not null
          and f.responded_at is distinct from f.response_mailed_at
          and f.responded_at < now() - make_interval(mins => $1)
        order by f.responded_at, f.feedback_id limit 100`,
      [settleMinutes],
    );
    for (const f of rows) {
      if (remainingMs && remainingMs() < 90_000) break;
      let outcome = "skipped";
      if (
        f.response_seen_at === null &&
        f.has_words &&
        f.enabled &&
        f.email &&
        f.kind === "person" &&
        f.account_status === "approved" &&
        !f.is_owner
      ) {
        const answeredAt = f.responded_at.toISOString();
        const item = await answerItem(db, {
          accountId: f.account_id,
          feedbackId: f.feedback_id,
          respondedAt: f.responded_at,
        });
        if (!item || !String(item.facts.response ?? "").trim()) {
          result.skipped++;
          result.details.push({
            feedback_id: String(f.feedback_id),
            skipped: "no_item",
          });
          await markHandled(db, f);
          continue;
        }
        const facts = mailFacts(item.facts);
        const issueKey = `feedback-answer/${f.feedback_id}/${answeredAt}`;
        const issueId = await upsertIssue(db, {
          ownerId: f.account_id,
          kind: "feedback_answer",
          periodKey: issueKey,
          subjectKey: String(f.feedback_id),
          facts,
        });
        const {
          rows: [issue],
        } = await db.query(
          "select composed_at from email_issue where issue_id=$1",
          [issueId],
        );
        if (!issue) {
          result.skipped++;
          continue;
        }
        const sendId = answerSendId(f);
        // A crash after the archive PUT can outlive both the answer
        // and its owner. Reserve its opaque cleanup key until recordSend
        // takes ownership. Jobs runs this producer and drain serially.
        // A retry after a committed send must never re-arm deletion.
        if (archive?.s3 && archive.bucket)
          await db.query(
            `insert into mail_archive_cleanup(send_id,archive_day)
             select $1,($2::timestamptz at time zone 'UTC')::date
             where not exists (select from email_send where send_id=$1)
             on conflict do nothing`,
            [sendId, issue.composed_at],
          );
        const sent = await deliver({
          sendId,
          now: issue.composed_at,
          db,
          enqueue,
          secret,
          archive,
          kind: "feedback_answer",
          issueId,
          issueKey,
          period: answeredAt.slice(0, 10),
          account: {
            accountId: f.account_id,
            email: f.email,
            timezone: f.timezone,
          },
          facts,
        });
        outcome = sent.sent ? "queued" : sent.reason;
        if (sent.sent) {
          result.sent++;
          result.details.push({
            feedback_id: String(f.feedback_id),
            send_id: sent.send_id,
          });
        }
      }
      if (outcome !== "queued") result.skipped++;
      await markHandled(db, f);
    }
    return result;
  } finally {
    if (own) await db.end();
  }
}

/** Only the answer this run read: one revised meanwhile stays owed.
 *  Compared as the database's text, never a JS Date: a Date drops the
 *  microseconds and would match nothing. */
async function markHandled(db, f) {
  await db.query(
    `update feedback set response_mailed_at = responded_at
      where feedback_id = $1 and responded_at = $2::timestamptz`,
    [f.feedback_id, f.responded_at_exact],
  );
}
