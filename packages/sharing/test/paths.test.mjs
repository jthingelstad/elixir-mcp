import test from "node:test";
import assert from "node:assert/strict";
import {
  RECAP_ITEM_ID,
  recapItemId,
  recapOfItemId,
  sharePath,
  shareUrl,
} from "../src/paths.mjs";

test("a shared item has one opaque destination, with no direct record or account address", () => {
  const id = "abcdefghijklmnopqrstuvwx";
  assert.equal(sharePath(id), `/share/${id}`);
  assert.equal(shareUrl(id), `https://elixir.poapkings.com/share/${id}`);
  for (const value of [
    null,
    "",
    id.toUpperCase(),
    "a".repeat(23),
    "a".repeat(25),
    `${id}?x=1`,
    `${id}/more`,
    "tl_0123456789abcdef0123",
    "0".repeat(24),
  ])
    assert.equal(shareUrl(value), null, String(value));
});

test("a year recap's item id names its subject and year, and nothing else (0325)", () => {
  assert.equal(
    recapItemId("player", "#0QU8VGV", 2026),
    "yr_player_0QU8VGV_2026",
  );
  assert.deepEqual(recapOfItemId("yr_player_0QU8VGV_2026"), {
    kind: "player",
    tag: "#0QU8VGV",
    year: 2026,
  });
  for (const [kind, tag, year] of [
    ["account", "#0QU8VGV", 2026],
    ["player", "#0qu8vgv", 2026],
    ["player", "#0QU8VGV/x", 2026],
    ["player", "#0QU8VGV", 2026.5],
    ["player", "#0QU8VGV", 20260],
    ["player", "", 2026],
  ])
    assert.equal(recapItemId(kind, tag, year), null, `${kind} ${tag} ${year}`);
  for (const id of ["tl_0123456789abcdef0123", "yr_player_0QU8VGV", null])
    assert.equal(recapOfItemId(id), null, String(id));
  assert.equal(RECAP_ITEM_ID.test("yr_clan_J2RGCRVG_2026"), true);
});
