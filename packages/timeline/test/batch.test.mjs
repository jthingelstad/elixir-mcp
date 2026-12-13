import { test } from "node:test";
import assert from "node:assert/strict";
import { scratchDb } from "../../../infra/test-support/scratch-db.mjs";
import { readPlayersStories, storiesToWake } from "../src/story-store.mjs";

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

test("the sweep keeps 64-marker boundaries and a shared time budget", async () => {
  const s = await scratchDb("sweep_batch");
  try {
    const now = Date.now();
    const { db } = s;
    await db.query(
      "insert into account(email_hash,status) values('batch','approved')",
    );
    for (const n of [0, 1, 63, 64, 65, 107]) {
      await db.query("begin");
      await db.query(
        `insert into recording(subject_type,subject_tag,origin,requested_by)
 select 'player','#0'||translate(lpad(i::text,3,'0'),'0123456789','0289PYLQGR'),'claim',account_id
 from account cross join generate_series(1,$1::int) i`,
        [n],
      );
      await db.query(
        `insert into clan(clan_tag) select '#0V'||translate(lpad(i::text,3,'0'),'0123456789','0289PYLQGR') from generate_series(1,13) i`,
      );
      await db.query(
        "insert into account_clan(account_id,clan_tag,scope,notify) select account_id,clan_tag,'activity',true from account cross join clan",
      );
      await db.query(
        `insert into timeline_story_subject(subject_kind,subject_tag,written_at,stories,build_ms)
 select kind,tag,$1::timestamptz-interval '3 minutes'-row_number() over(order by tag)*interval '1 second',0,1 from
 (select 'player' as kind,subject_tag tag from recording union all select 'clan',clan_tag from clan) t`,
        [new Date(now)],
      );
      const queries = [];
      const seen = {
        query: (...args) => {
          queries.push(args);
          return db.query(...args);
        },
      };
      const r = await storiesToWake(seen, { now });
      assert.deepEqual([r.tags, r.clans.tags], [[], []]);
      assert.deepEqual([r.counts.probed, r.clans.counts.probed], [n, 13]);
      assert.equal(queries.length, 3 + Math.ceil(n / 64));
      assert.equal(
        r.counts.batches + r.clans.counts.batches,
        queries.length - 2,
      );
      const exhausted = await storiesToWake(db, { now, budgetMs: 0 });
      assert.equal(exhausted.counts.probed + exhausted.clans.counts.probed, 0);
      await db.query("rollback");
    }
  } finally {
    await s.drop();
  }
});
