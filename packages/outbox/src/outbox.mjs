/** The sending half of the outbox (2026-09-24; the contract is
 *  packages/contracts, outboxKey). A VPC Lambda reaches S3 through the
 *  free gateway endpoint and nothing else, so a message for the relay is one JSON object here; S3 notifies that lane's queue and
 *  the worker deletes the object once it has acted on it. */

import { randomUUID } from "node:crypto";
import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { outboxKey } from "@elixir-mcp/contracts";

/** `send(lane, message)`, or null without a bucket (tests, local runs). */
export function makeOutbox(bucket, s3 = new S3Client({})) {
  if (!bucket) return null;
  return async (lane, message, { id = randomUUID(), once = false } = {}) => {
    try {
      return await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: outboxKey(lane, id),
          ...(once ? { IfNoneMatch: "*" } : {}),
          ContentType: "application/json",
          Body: JSON.stringify(message),
        }),
      );
    } catch (err) {
      if (once && err?.$metadata?.httpStatusCode === 412) return;
      throw err;
    }
  };
}

/** Past each lane's last retry, the queue's retry window: an object
 *  still here then is what dead-lettered, since the worker deletes every
 *  object it acted on. Email retries five times two minutes apart. */
const STUCK_AFTER_MINUTES = { email: 15 };

export async function countStuck(
  bucket,
  { s3 = new S3Client({}), now = Date.now() } = {},
) {
  let stuck = 0;
  let token;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: "email/",
        ContinuationToken: token,
      }),
    );
    for (const o of page.Contents ?? []) {
      const minutes = STUCK_AFTER_MINUTES[o.Key.split("/")[0]];
      if (minutes === undefined) continue;
      if (new Date(o.LastModified).getTime() < now - minutes * 60_000)
        stuck += 1;
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return stuck;
}

/**
 * The receiving half: `read({ bucket, key })` is a lane object's text,
 * or null once the object is gone (its wake was already run, by an
 * earlier copy of the notification or by a run that ended before it
 * answered the queue). A worker's role lists only its own lanes, one
 * exact key at a time, so S3 answers a missing key AccessDenied, never
 * NoSuchKey (#1244: such a wake threw five times and dead-lettered).
 * An exact-key list that comes back empty proves the absence; a denied
 * list, or anything listed, keeps the first error.
 */
export function makeOutboxReader(bucket, s3 = new S3Client({})) {
  return async function read(obj) {
    if (!bucket || obj.bucket !== bucket) throw new Error("unknown bucket");
    try {
      const out = await s3.send(
        new GetObjectCommand({ Bucket: bucket, Key: obj.key }),
      );
      return await out.Body.transformToString();
    } catch (err) {
      if (["NoSuchKey", "NotFound"].includes(err?.name)) return null;
      if (err?.name !== "AccessDenied") throw err;
      let listed;
      try {
        listed = await s3.send(
          new ListObjectsV2Command({
            Bucket: bucket,
            Prefix: obj.key,
            MaxKeys: 1,
          }),
        );
      } catch {
        throw err;
      }
      if (
        (listed.KeyCount ?? listed.Contents?.length) === 0 &&
        !listed.IsTruncated
      )
        return null;
      throw err;
    }
  };
}
