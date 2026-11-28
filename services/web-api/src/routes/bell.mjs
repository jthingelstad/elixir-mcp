/** The bell (2026-11-12): `GET /api/me/bell` reads its reactions, followers
 *  and feedback answers with how many are new; `PUT /api/me/bell/seen` moves
 *  the account's seen marker when the bell is opened (the contract header
 *  required); `PUT /api/me/bell/read-all` is Mark all read (2026-11-26).
 *  Actions waiting stay Clan's own read,
 *  `/api/me/home/needs`. */
import { checkRateLimit } from "@elixir-mcp/auth";
import { json } from "../http.mjs";
import {
  BELL_READS_PER_HOUR,
  markBellAllRead,
  markBellSeen,
  readBell,
} from "../bell.mjs";

export function bellRoutes({
  resolveAccount,
  wake = null,
  comments = false,
  posts = false,
  // `{ on, wakeStory, wakeClan }`: the bell's week from the stored
  // stories (home-feed.mjs readBellStories) when `on`. Null = today's.
  story = null,
}) {
  const person = async (db, event, write) => {
    const account = await resolveAccount(db, event, {
      requireContractHeader: write,
    });
    if (!account) return { refused: json(401, { error: "unauthenticated" }) };
    return { account };
  };

  return {
    "GET /api/me/bell": async (db, event) => {
      const { account, refused } = await person(db, event, false);
      if (refused) return refused;
      if (
        !(await checkRateLimit(db, {
          bucket: `bell#${account.accountId}`,
          max: BELL_READS_PER_HOUR,
        }))
      )
        return json(429, { error: "rate_limited" }, { "retry-after": "600" });
      const started = Date.now();
      const perf = {};
      const bell = await readBell(db, account.accountId, {
        wake,
        perf,
        story,
        comments,
        posts,
      });
      // Like Home's panels: how long, and whether the week was stored.
      console.info(
        JSON.stringify({
          at: "home_panel",
          panel: "bell",
          ms: Date.now() - started,
          stored: perf.stored ?? null,
          age_ms: perf.age_ms ?? null,
        }),
      );
      return json(200, bell);
    },

    "PUT /api/me/bell/seen": async (db, event) => {
      const { account, refused } = await person(db, event, true);
      if (refused) return refused;
      return json(200, { seen_at: await markBellSeen(db, account.accountId) });
    },

    // Mark all read (2026-11-26): the seen marker, your answers and your
    // conversations, up to now. Yours alone; the contract header required.
    "PUT /api/me/bell/read-all": async (db, event) => {
      const { account, refused } = await person(db, event, true);
      if (refused) return refused;
      return json(
        200,
        await markBellAllRead(db, account.accountId, { comments }),
      );
    },
  };
}
