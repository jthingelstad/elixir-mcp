import { test } from "node:test";
import assert from "node:assert/strict";
import { scratchDb } from "../../../infra/test-support/scratch-db.mjs";
import { readPlayersStories } from "../src/story-store.mjs";

test("one marker read, one freshness probe and one story read for 1 to 56 players", async () => {
  const ctx = await scratchDb("timeline_batch");
  try {
    const now = Date.now();
    const tags = Array.from(
      { length: 56 },
      (_, i) =>
        "#0" +
        String(i)
          .padStart(3, "0")
          .split("")
          .map((x) => "0289PYLQGR"[Number(x)])
          .join(""),
    );
    await ctx.db.query(
      "insert into timeline_story_subject (subject_kind,subject_tag,written_at,stories,build_ms) select 'player',tag,$2,0,1 from unnest($1::text[]) as f(tag)",
      [tags, new Date(now - 30000)],
    );
    for (const n of [1, 10, 56]) {
      let queries = 0;
      const db = {
        query(...a) {
          queries++;
          return ctx.db.query(...a);
        },
      };
      const result = await readPlayersStories(db, tags.slice(0, n), {
        fromMs: now - 86400000,
        toMs: now,
        now,
        probesMs: Infinity,
      });
      assert.equal(result.size, n);
      assert.ok([...result.values()].every((x) => x.ok));
      assert.equal(queries, 3);
    }
  } finally {
    await ctx.drop();
  }
});
