/** The sent mail itself, kept: every product send's rendered HTML goes
 *  to the archive bucket under mail/sent/, keyed by the send's own id,
 *  so the console can show a person the email they were sent
 *  (/settings/emails/sent) and a report about one can carry it.
 *
 *  Same split as call capture (packages/tools/src/capture.mjs): S3 holds
 *  the body, email_send holds the pointer (archived). Written BEFORE
 *  the enqueue so the footer's id opens something the moment the mail
 *  lands; a failed write logs mail_archive_failed and the row says
 *  archived=false. A send is never refused because the archive failed.
 *  Absent store (local dev, tests) = nothing archived. */
import { promisify } from "node:util";
import { gzip, gunzip } from "node:zlib";
import {
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectsCommand,
} from "@aws-sdk/client-s3";

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

/** Partitioned by the send's UTC day, like calls/, so a reader finds
 *  it from the row's enqueued_at and a lifecycle rule could scope it. */
export function sentMailKey(at, sendId) {
  const dt = new Date(at).toISOString().slice(0, 10);
  return `mail/sent/dt=${dt}/send_id=${sendId}.json.gz`;
}

export async function archiveSentMail({
  store,
  sendId,
  at = Date.now(),
  kind,
  subject,
  html,
  text,
}) {
  if (!store?.s3 || !store?.bucket) return false;
  try {
    const body = await gzipAsync(
      JSON.stringify({
        send_id: sendId,
        kind,
        subject,
        html,
        text,
        archived_at: new Date().toISOString(),
      }),
    );
    await store.s3.send(
      new PutObjectCommand({
        Bucket: store.bucket,
        Key: sentMailKey(at, sendId),
        Body: body,
        ContentType: "application/json",
        ContentEncoding: "gzip",
      }),
    );
    return true;
  } catch (err) {
    console.error("mail_archive_failed", sendId, err?.message);
    return false;
  }
}

/** The archived mail as written. Throws on a miss; the web API decides
 *  how to render that. */
export async function readSentMail({ store, at, sendId }) {
  const out = await store.s3.send(
    new GetObjectCommand({
      Bucket: store.bucket,
      Key: sentMailKey(at, sendId),
    }),
  );
  const raw = await out.Body.transformToByteArray();
  return JSON.parse((await gunzipAsync(raw)).toString("utf8"));
}

/** A deleted account's archived mail (2026-11-23): the bodies removed,
 *  after the removal has committed. S3's batch delete, a
 *  thousand keys a call, each call capped at five seconds, so a long mail
 *  history stays inside the web handler's deadline (Codex on #1218).
 *  Never throws; answers how many went and how many did not, so the
 *  caller logs counts and never a key. Absent store = nothing deleted. */
export async function deleteSentMail({ db, store, sends, timeoutMs = 5_000 }) {
  if (!store?.s3 || !store?.bucket || !sends?.length)
    return { deleted: 0, failed: sends?.length ?? 0 };
  const keys = sends.map(({ enqueued_at: at, send_id: sendId }) =>
    sentMailKey(at, sendId),
  );
  let deleted = 0;
  let failed = 0;
  for (let i = 0; i < keys.length; i += 1000) {
    const batch = keys.slice(i, i + 1000);
    try {
      const out = await store.s3.send(
        new DeleteObjectsCommand({
          Bucket: store.bucket,
          Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
        }),
        { abortSignal: AbortSignal.timeout(timeoutMs) },
      );
      const errors = new Set((out?.Errors ?? []).map((e) => e.Key));
      // Quiet responses name only failures. Preserve the whole batch
      // if S3 cannot identify which key failed.
      const done = errors.has(undefined)
        ? []
        : sends
            .slice(i, i + batch.length)
            .filter((_, j) => !errors.has(batch[j]));
      if (db && done.length)
        await db.query(
          "delete from mail_archive_cleanup where send_id=any($1::uuid[])",
          [done.map((x) => x.send_id)],
        );
      failed += batch.length - done.length;
      deleted += done.length;
    } catch {
      failed += batch.length;
    }
  }
  return { deleted, failed };
}

// One bounded batch per hourly sweep. S3 deletion of an absent key
// succeeds, including after a crash between deletion and acknowledgement.
export async function drainArchiveCleanup(db, store) {
  const expired = await db.query(
    "delete from mail_archive_cleanup where requested_at<=now()-interval '24 hours'",
  );
  const { rows: sends } =
    await db.query(`select send_id,archive_day::text as enqueued_at
   from mail_archive_cleanup order by requested_at,send_id limit 1000`);
  const result = await deleteSentMail({ db, store, sends });
  const {
    rows: [remaining],
  } = await db.query(`select count(*)::int as pending,
 coalesce(extract(epoch from now()-min(requested_at))::int,0) as oldest_s from mail_archive_cleanup`);
  return { ...result, ...remaining, expired: expired.rowCount };
}
