/** year_recap_mail (2026-12-06, docs/notes/2026-12-06-year-recap-mail.md):
 *  "Your 2026 is ready", run by hand once (Authority: Jamie, once, on
 *  2026-12-27; docs/OPERATIONS.md).
 *
 *  `{year_recap_mail: {dry_run: true}}` reads every person account and
 *  counts what a send would do: mails per shape (leader, member, player,
 *  following) and the skips with their reasons (mail_off: its mail is
 *  off or it has no address, so it gets the bell line and Home's card
 *  only; nothing_to_show; already_sent: told by an earlier run). It
 *  writes nothing and returns no address.
 *
 *  `{year_recap_mail: {dry_run: false}}` sends: per account, the one mail
 *  (when its mail is on) and the year_recap_notice row (0327), which is
 *  both the bell's line and the sent marker. Accounts go in id order, a
 *  batch at a time, and the run stops 90 seconds before its deadline;
 *  a second run carries on from where the notices say it stopped, and
 *  never tells anyone twice (the notice, and the mail ledger under it).
 *
 *  `{year_recap_mail: {preview_account: "<id>"}}` renders one account's
 *  mail (subject, preheader, text) without sending it or writing a row.
 *
 *  Each account's mail is its own issue (kind year_recap_ready, period
 *  the year, subject the account): the facts are that account's. */
import { openJobsClient } from "../db.mjs";
import { upsertIssue } from "@elixir-mcp/mail/ledger";
import { deliver } from "@elixir-mcp/mail/deliver";
import { emailOnSql } from "@elixir-mcp/mail/prefs";
import { renderMail, htmlToText } from "@elixir-mcp/mail";
import { MAIL_PATHS } from "@elixir-mcp/mail/paths";
import { readYearReady } from "@elixir-mcp/record/year-recap-ready";
import { RECAP_YEAR } from "@elixir-mcp/record/year-recap";
import { emailKindDefault } from "@elixir-mcp/contracts";

const KIND = "year_recap_ready";
const BATCH = 200;
const SHAPES = ["leader", "member", "player", "following"];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Person accounts after `after`, in id order, with whether this kind's
 *  mail is on for them and whether an earlier run told them. */
const ACCOUNTS_SQL = `
  select a.account_id, a.email, a.timezone,
         (a.email is not null and ${emailOnSql("a.account_id", "$3", "$4::boolean")}) as mail_on,
         exists (select 1 from year_recap_notice n
                  where n.account_id = a.account_id and n.year = $2) as told
    from account a
   where a.kind = 'person' and a.status = 'approved'
     and ($1::uuid is null or a.account_id > $1)
   order by a.account_id
   limit ${BATCH}`;

export async function runYearRecapMail({
  databaseUrl,
  db = null,
  spec,
  enqueue,
  secret,
  archive = null,
  remainingMs = null,
  now = () => new Date(),
}) {
  const s = spec && typeof spec === "object" ? spec : {};
  const year = s.year == null ? RECAP_YEAR : Number(s.year);
  if (!Number.isInteger(year)) throw new Error("year_recap_mail: bad year");
  const preview = s.preview_account ?? null;
  if (preview === null && typeof s.dry_run !== "boolean")
    throw new Error(
      'year_recap_mail: say {"dry_run": true} or {"dry_run": false}, or {"preview_account": "<id>"}',
    );
  if (preview !== null && !UUID.test(String(preview)))
    throw new Error("year_recap_mail: preview_account is an account id");
  const own = !db;
  if (own) db = await openJobsClient(databaseUrl, { op: "year_recap_mail" });
  try {
    if (preview !== null) return await previewOne(db, String(preview), year);
    return await run(db, {
      year,
      dryRun: s.dry_run,
      enqueue,
      secret,
      archive,
      remainingMs,
      now,
    });
  } finally {
    if (own) await db.end();
  }
}

async function previewOne(db, accountId, year) {
  const ready = await readYearReady(db, accountId, { year });
  if (ready.shape === "none")
    return { preview: null, reason: "nothing_to_show" };
  const { subject, preheader, html } = renderMail(KIND, ready, {
    unsubscribe: "https://elixir.poapkings.com/api/email/unsubscribe?t=preview",
    manage: MAIL_PATHS.emails,
    period: String(year),
    pixel: false,
  });
  return {
    preview: { shape: ready.shape, subject, preheader, text: htmlToText(html) },
  };
}

async function run(
  db,
  { year, dryRun, enqueue, secret, archive, remainingMs, now },
) {
  const out = {
    dry_run: dryRun,
    year,
    mailed: Object.fromEntries(SHAPES.map((k) => [k, 0])),
    noticed: 0,
    skipped: { mail_off: 0, nothing_to_show: 0, already_sent: 0 },
    incomplete: false,
  };
  let after = null;
  for (;;) {
    if (remainingMs && remainingMs() < 90_000) {
      out.incomplete = true;
      break;
    }
    const { rows } = await db.query(ACCOUNTS_SQL, [
      after,
      year,
      KIND,
      emailKindDefault(KIND),
    ]);
    if (rows.length === 0) break;
    for (const a of rows) {
      if (remainingMs && remainingMs() < 90_000) {
        out.incomplete = true;
        break;
      }
      after = a.account_id;
      if (a.told) {
        out.skipped.already_sent++;
        continue;
      }
      const ready = await readYearReady(db, a.account_id, { year });
      if (ready.shape === "none") {
        out.skipped.nothing_to_show++;
        continue;
      }
      let sendId = null;
      if (!a.mail_on) out.skipped.mail_off++;
      else if (dryRun) out.mailed[ready.shape]++;
      else {
        const issueKey = `${KIND}/${year}/${a.account_id}`;
        const issueId = await upsertIssue(db, {
          ownerId: a.account_id,
          kind: KIND,
          periodKey: String(year),
          subjectKey: a.account_id,
          facts: ready,
        });
        const sent = await deliver({
          db,
          enqueue,
          secret,
          archive,
          kind: KIND,
          issueId,
          issueKey,
          period: String(year),
          account: {
            accountId: a.account_id,
            email: a.email,
            timezone: a.timezone,
          },
          facts: ready,
          now: now(),
        });
        // Sent by a run that stopped before its notice: the ledger says
        // so, and the notice is written now without a second mail.
        if (sent.sent) {
          sendId = sent.send_id;
          out.mailed[ready.shape]++;
        } else out.skipped.already_sent++;
      }
      if (dryRun) continue;
      const notice = await db.query(
        `insert into year_recap_notice
           (account_id, year, shape, player_tag, clan_tag, send_id)
         select account_id,$2,$3,$4,$5,$6 from account
          where account_id=$1 and status='approved' for share
         on conflict (account_id, year) do nothing`,
        [
          a.account_id,
          year,
          ready.shape,
          ready.player?.tag ?? null,
          ready.clan?.tag ?? null,
          sendId,
        ],
      );
      out.noticed += notice.rowCount;
    }
    if (out.incomplete || rows.length < BATCH) break;
  }
  return out;
}
