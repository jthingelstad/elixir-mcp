import assert from "node:assert/strict";
import test from "node:test";
import {
  learnedLate,
  restoredItem,
  sessionDeck,
  sessionSpark,
  storedItem,
} from "../src/activity/story-format.mjs";

test("reading a stored story keeps its internal fields off the wire and preserves them for storage", () => {
  const row = {
    id: "example-session",
    _spark: [{ outcome: "win", crowns: 2, against: 1 }],
    _deck: null,
    _evidence_source: { late_battles: true },
    _learned_late: true,
    _superset: { crossings: [] },
  };
  const item = restoredItem(row);
  assert.deepEqual(JSON.parse(JSON.stringify(item)), { id: row.id });
  assert.deepEqual(sessionSpark(item), row._spark);
  assert.equal(learnedLate(item), true);
  assert.deepEqual(JSON.parse(JSON.stringify(storedItem(item))), row);
});

test("an older row with no internal fields gains none on a round trip", () => {
  const row = { id: "old-session" };
  const item = restoredItem(row);
  assert.equal(sessionSpark(item), null);
  assert.equal(sessionDeck(item), null);
  assert.equal(learnedLate(item), false);
  assert.deepEqual(storedItem(item), row);
});
