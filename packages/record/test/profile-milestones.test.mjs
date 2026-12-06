import assert from "node:assert/strict";
import test from "node:test";
import {
  BEST_TROPHIES_BAND,
  CAREER_WINS_STEP,
  collectionLevelStep,
  crossed,
} from "../src/profile-milestones.mjs";

test("profile milestones require two observed values and an upward crossing", () => {
  assert.equal(crossed(null, 500, BEST_TROPHIES_BAND), false);
  assert.equal(crossed(499, undefined, BEST_TROPHIES_BAND), false);
  assert.equal(crossed(490, 499, BEST_TROPHIES_BAND), false);
  assert.equal(crossed(499, 500, BEST_TROPHIES_BAND), true);
  assert.equal(crossed(500, 500, BEST_TROPHIES_BAND), false);
  assert.equal(crossed(500, 499, BEST_TROPHIES_BAND), false);
  assert.equal(crossed(500, 999, CAREER_WINS_STEP), false);
  assert.equal(crossed(999, 1000, CAREER_WINS_STEP), true);
  assert.equal(crossed(999, 3000, CAREER_WINS_STEP), true);
});

test("collection level steps widen at 100 and 1000", () => {
  assert.equal(collectionLevelStep(99), 5);
  assert.equal(collectionLevelStep(100), 50);
  assert.equal(collectionLevelStep(999), 50);
  assert.equal(collectionLevelStep(1000), 100);
});
