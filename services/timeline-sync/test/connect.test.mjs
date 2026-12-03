import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { makeConnect } from "../src/connect.mjs";

test("a connection the server ends is logged by its class, and never ends the process", async (t) => {
  const made = [];
  class Client extends EventEmitter {
    constructor(opts) {
      super();
      this.opts = opts;
      made.push(this);
    }
    async connect() {
      this.connected = true;
    }
  }
  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args));
  const db = await makeConnect(Client, "postgres://example")();
  assert.equal(db, made[0]);
  assert.equal(db.connected, true);
  assert.deepEqual(db.opts, { connectionString: "postgres://example" });
  // An EventEmitter with no `error` listener throws here.
  db.emit(
    "error",
    Object.assign(new Error("Connection terminated unexpectedly"), {
      code: "57P01",
    }),
  );
  db.emit("error", new Error("Connection terminated unexpectedly"));
  assert.deepEqual(logged, [
    ["timeline_db_lost", "57P01"],
    ["timeline_db_lost", "Error"],
  ]);
});

test("the role may list one exact key in each lane the sync reads (#1244)", async () => {
  const template = await readFile(
    new URL("../../../infra/template.yaml", import.meta.url),
    "utf8",
  );
  const role = template.slice(
    template.indexOf("  TimelineSyncRole:"),
    template.indexOf("  OutboxBucket:"),
  );
  assert.match(
    role,
    /Action: s3:ListBucket\n\s+Resource: !Sub arn:aws:s3:::elixir-mcp-outbox-\$\{AWS::AccountId\}\n\s+Condition:\n\s+StringLike:\n\s+s3:prefix:\n\s+- timeline-sync\/\*\n\s+- timeline-hold\/\*\n\s+- timeline-editor\/\*\n\s+- discord-receipt\/\*\n\s+- push-receipt\/\*\n\s+NumericLessThanEquals:\n\s+s3:max-keys: "1"/,
  );
  // Never the whole bucket: every list this role has names its prefixes.
  for (const block of role.split("Action: s3:ListBucket").slice(1))
    assert.match(block.slice(0, 400), /s3:prefix:/);
});
