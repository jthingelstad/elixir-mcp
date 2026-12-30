import { test } from "node:test";
import assert from "node:assert/strict";
import { timelineDiscordStore } from "../src/store.mjs";

const BUCKET = "outbox-bucket";
const OBJ = {
  bucket: BUCKET,
  key: "timeline-discord/clan-example.1798551527055.0.json",
};
const named = (name) => Object.assign(new Error(name), { name });

/** An S3 that answers each command by name; an Error is thrown. */
function fakeS3(answers) {
  const sent = [];
  return {
    sent,
    send: async (cmd) => {
      const name = cmd.constructor.name;
      sent.push({ name, ...cmd.input });
      const answer = answers[name];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}
const read = (s3, obj = OBJ) =>
  timelineDiscordStore(BUCKET, s3).readObject(obj);

test("a post still in the outbox is read as its text, with no list", async () => {
  const s3 = fakeS3({
    GetObjectCommand: { Body: { transformToString: async () => "{}" } },
  });
  assert.equal(await read(s3), "{}");
  assert.equal(s3.sent.length, 1);
});

test("a post an earlier notice delivered is gone, whichever way S3 says so", async () => {
  for (const name of ["NoSuchKey", "NotFound"])
    assert.equal(await read(fakeS3({ GetObjectCommand: named(name) })), null);
  // The role cannot list the bucket, so S3 answers 403 for a missing key.
  const s3 = fakeS3({
    GetObjectCommand: named("AccessDenied"),
    ListObjectsV2Command: { KeyCount: 0, IsTruncated: false },
  });
  assert.equal(await read(s3), null);
  assert.deepEqual(s3.sent[1], {
    name: "ListObjectsV2Command",
    Bucket: BUCKET,
    Prefix: OBJ.key,
    MaxKeys: 1,
  });
});

test("a refusal that is not an absence still throws, so the post is retried", async () => {
  const denied = named("AccessDenied");
  await assert.rejects(
    read(
      fakeS3({
        GetObjectCommand: denied,
        ListObjectsV2Command: { KeyCount: 1, IsTruncated: false },
      }),
    ),
    denied,
  );
  await assert.rejects(
    read(
      fakeS3({
        GetObjectCommand: denied,
        ListObjectsV2Command: named("AccessDenied"),
      }),
    ),
    { name: "AccessDenied" },
  );
  const slow = fakeS3({ GetObjectCommand: named("TimeoutError") });
  await assert.rejects(read(slow), { name: "TimeoutError" });
  assert.equal(slow.sent.length, 1);
});

test("another bucket's object is never read", async () => {
  const s3 = fakeS3({});
  await assert.rejects(
    read(s3, { ...OBJ, bucket: "other" }),
    /timeline_discord_unknown_bucket/,
  );
  assert.equal(s3.sent.length, 0);
});
