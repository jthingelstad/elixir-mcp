/** email_issue / email_send (0137): what was composed, who it went to.
 *  A send row is written AFTER the enqueue succeeds (write-after-send),
 *  so a re-run resends nothing the queue already has and a failed
 *  enqueue is retried by the next run. */

export async function upsertIssue(
  db,
  {
    kind,
    periodKey,
    subjectKey = "",
    facts = null,
    ownerId = null,
    subjectLine = null,
    status = "composed",
    note = null,
  },
) {
  // Detailed render inputs belong to the composer alone. Only the old
  // daily vs weekly tracking discriminator has a ledger reader.
  const shared = kind === "clan_actions_waiting";
  if (!shared && !ownerId) throw new Error("personal mail requires an owner");
  const stored = shared
    ? facts
    : kind === "tracking_report" && ["daily", "weekly"].includes(facts?.cadence)
      ? { cadence: facts.cadence }
      : null;
  const { rows } = await db.query(
    `insert into email_issue (kind, period_key, subject_key, facts, subject_line, status, note)
     select $1,$2,$3,$4,$5,$6,$7
      where $8::uuid is null or exists
        (select from account where account_id=$8 and status='approved' for share)
     on conflict (kind, period_key, subject_key) do update
       set facts = coalesce(excluded.facts, email_issue.facts),
           subject_line = coalesce(excluded.subject_line, email_issue.subject_line),
           status = excluded.status, note = excluded.note
     returning issue_id`,
    [
      kind,
      periodKey,
      subjectKey,
      stored ? JSON.stringify(stored) : null,
      subjectLine,
      status,
      note,
      ownerId,
    ],
  );
  return rows[0]?.issue_id ?? null;
}

export async function alreadySent(db, issueId, accountId) {
  const { rows } = await db.query(
    `select 1 from email_send where issue_id = $1 and account_id = $2`,
    [issueId, accountId],
  );
  return rows.length > 0;
}

/** The send row carries the send's own id and subject (0139) so the
 *  console can list what was sent without opening the archive, and
 *  `archived` says whether the body landed there. `at` is the row's
 *  enqueued_at, the archive key's day. A re-send under force (the
 *  account page's "send me this now") is a NEW row: the primary key is
 *  the send id, and (issue, account) is what alreadySent reads. */
export async function recordSend(
  db,
  issueId,
  accountId,
  { sendId, subject = null, archived = false, at = new Date() } = {},
) {
  const sent = await db.query(
    `with saved as (
      insert into email_send (send_id, issue_id, account_id, subject, archived, enqueued_at)
     select $1,$2,$3,$4,$5,$6 from account
      where account_id=$3 and status='approved' for share
     on conflict do nothing returning send_id, archived
    ), claimed as (
      delete from mail_archive_cleanup c using saved s
      where s.archived and c.send_id=s.send_id
    ) select send_id from saved`,
    [sendId, issueId, accountId, subject, archived, at],
  );
  // Removal may have won between composing the body and this write.
  // A duplicate on an active account must never schedule deletion.
  if (archived && sent.rowCount === 0)
    await db.query(
      `insert into mail_archive_cleanup(send_id,archive_day)
     select $1,($2::timestamptz at time zone 'UTC')::date from account
     where account_id=$3 and email_hash like 'removed:%' on conflict do nothing`,
      [sendId, at, accountId],
    );
}
