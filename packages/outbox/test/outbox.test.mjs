import { test } from "node:test";
import assert from "node:assert/strict";
import { makeOutbox, makeOutboxReader, countStuck } from "../src/outbox.mjs";

test("outbox: one JSON object per message under its lane; no bucket, no outbox", async () => {
  const puts = [];
  const s3 = { send: async (cmd) => puts.push(cmd.input) };
  const send = makeOutbox("outbox-bucket", s3);
  await send("email", { v: 1, kind: "welcome", to: "a@b.com" });
  assert.equal(puts.length, 1);
  assert.equal(puts[0].Bucket, "outbox-bucket");
  assert.match(puts[0].Key, /^email\/[0-9a-f-]{36}\.json$/);
  assert.deepEqual(JSON.parse(puts[0].Body), {
    v: 1,
    kind: "welcome",
    to: "a@b.com",
  });
  assert.equal(makeOutbox(undefined, s3), null);
});

test("dead letters: objects past their lane's last retry, across pages", async () => {
  const now = Date.parse("2026-09-24T20:00:00Z");
  const ago = (min) => new Date(now - min * 60_000);
  const pages = [
    {
      Contents: [
        { Key: "email/a.json", LastModified: ago(5) }, // still retrying
        { Key: "email/b.json", LastModified: ago(20) }, // stuck
      ],
      IsTruncated: true,
      NextContinuationToken: "p2",
    },
    {
      Contents: [
        { Key: "editor/c.json", LastModified: ago(30) }, // still editing
        { Key: "editor/d.json", LastModified: ago(90) }, // retired lane; preserved, not an active incident
      ],
      IsTruncated: false,
    },
  ];
  const s3 = {
    send: async (cmd) => {
      assert.equal(cmd.input.Prefix, "email/");
      return cmd.input.ContinuationToken === "p2" ? pages[1] : pages[0];
    },
  };
  assert.equal(await countStuck("outbox-bucket", { s3, now }), 1);
});

test("upgrade enqueue retries use the same conditional object key", async () => {
  const puts = [];
  const send = makeOutbox("outbox", {
    send: async (cmd) => {
      puts.push(cmd.input);
      if (puts.length === 1)
        throw new Error("response lost after accepted put");
      throw { $metadata: { httpStatusCode: 412 } };
    },
  });
  const opts = { id: "stable-send", once: true };
  await assert.rejects(send("email", { kind: "collector_activity" }, opts));
  await send("email", { kind: "collector_activity" }, opts);
  assert.equal(puts[0].Key, puts[1].Key);
  assert.equal(puts[1].IfNoneMatch, "*");
});

/** An S3 that answers each command by its name. */
function fakeS3(answers) {
  const sent = [];
  return {
    sent,
    send: async (cmd) => {
      sent.push({ name: cmd.constructor.name, ...cmd.input });
      const answer = answers[cmd.constructor.name];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}
const named = (name, message = name) =>
  Object.assign(new Error(message), { name });
const OBJ = { bucket: "outbox-bucket", key: "timeline-sync/a.json" };

test("reader: an object's text, and null for one S3 says is not there", async () => {
  const there = fakeS3({
    GetObjectCommand: { Body: { transformToString: async () => '{"v":1}' } },
  });
  assert.equal(await makeOutboxReader("outbox-bucket", there)(OBJ), '{"v":1}');
  assert.deepEqual(there.sent, [
    {
      name: "GetObjectCommand",
      Bucket: "outbox-bucket",
      Key: "timeline-sync/a.json",
    },
  ]);
  for (const name of ["NoSuchKey", "NotFound"]) {
    const gone = fakeS3({ GetObjectCommand: named(name) });
    assert.equal(await makeOutboxReader("outbox-bucket", gone)(OBJ), null);
    assert.equal(gone.sent.length, 1);
  }
});

test("reader: a missing key answered AccessDenied is gone once its exact-key list is empty (#1244)", async () => {
  const denied = named(
    "AccessDenied",
    "not authorized to perform: s3:ListBucket",
  );
  const gone = fakeS3({
    GetObjectCommand: denied,
    ListObjectsV2Command: { KeyCount: 0, IsTruncated: false },
  });
  assert.equal(await makeOutboxReader("outbox-bucket", gone)(OBJ), null);
  assert.deepEqual(gone.sent[1], {
    name: "ListObjectsV2Command",
    Bucket: "outbox-bucket",
    Prefix: "timeline-sync/a.json",
    MaxKeys: 1,
  });
});

test("reader: a refusal that is not an absence keeps its error", async () => {
  const denied = named(
    "AccessDenied",
    "not authorized to perform: s3:GetObject",
  );
  // The object is there, so the read itself was refused.
  const listedThere = fakeS3({
    GetObjectCommand: denied,
    ListObjectsV2Command: { KeyCount: 1, IsTruncated: false },
  });
  await assert.rejects(
    makeOutboxReader("outbox-bucket", listedThere)(OBJ),
    denied,
  );
  // The list is refused too: nothing proves the absence.
  const listDenied = fakeS3({
    GetObjectCommand: denied,
    ListObjectsV2Command: named("AccessDenied", "list refused"),
  });
  await assert.rejects(
    makeOutboxReader("outbox-bucket", listDenied)(OBJ),
    denied,
  );
  // Anything else is never an absence, and is not listed.
  const slow = fakeS3({ GetObjectCommand: named("TimeoutError") });
  await assert.rejects(makeOutboxReader("outbox-bucket", slow)(OBJ), {
    name: "TimeoutError",
  });
  assert.equal(slow.sent.length, 1);
});

test("reader: only its own bucket", async () => {
  const s3 = fakeS3({});
  await assert.rejects(
    makeOutboxReader("outbox-bucket", s3)({ bucket: "other", key: "a" }),
    /unknown bucket/,
  );
  await assert.rejects(makeOutboxReader(undefined, s3)(OBJ), /unknown bucket/);
  assert.equal(s3.sent.length, 0);
});
