/** A player's year recap (0323, 2026-12-06): the stored row the nightly
 *  year_recap run wrote (@elixir-mcp/record/year-recap), read by key.
 *  Signed in, like the player page: game facts are open to every member,
 *  and a recap is a player's game facts only (no account facts in this
 *  version). No row is a 404: the player was below the floor, or nobody
 *  has computed theirs yet. One charge on the website's hourly bucket.
 *  With the facts: the player's game name and the cards' and badges'
 *  names and art the page draws (year-recap-view.mjs).
 *
 *  A clan's year recap is `GET /api/clan/year` (2026-12-06), the same
 *  shape: an exact key, so it wins over Clan's `GET /api/clan/**`
 *  family in the route table, and Clan has no `/api/year` of its own to
 *  shadow. Its facts are the clan's and its current members' game facts,
 *  which a shared link shows anyone, so any signed-in person may read it.
 *  `your_part` is added when the reader's own verified player is in the
 *  clan now: computed when read, never stored or shared. */
import { DISCLAIMER, normalizeTag } from "@elixir-mcp/contracts";
import { RECAP_YEAR } from "@elixir-mcp/record/year-recap";
import { json } from "../http.mjs";
import { verifiedPlayersOf } from "@elixir-mcp/claims";
import { yourPartInClan } from "@elixir-mcp/record/clan-year-recap";
import { readClanRecapView, readRecapView } from "../year-recap-view.mjs";
import { webRate } from "../web-reads.mjs";

const tagOf = (raw) => {
  try {
    return normalizeTag(String(raw ?? ""));
  } catch {
    return null;
  }
};

export function yearRecapRoutes({ resolveAccount }) {
  return {
    "GET /api/player/year": async (db, event) => {
      const account = await resolveAccount(db, event);
      if (!account) return json(401, { error: "unauthenticated" });
      const q = event.queryStringParameters ?? {};
      const tag = tagOf(q.tag);
      if (!tag) return json(400, { error: "invalid_tag" });
      const year = q.year === undefined ? RECAP_YEAR : Number(q.year);
      if (!Number.isInteger(year) || year < RECAP_YEAR)
        return json(400, { error: "invalid_year" });
      if (!(await webRate(db, account)))
        return json(429, { error: "rate_limited" });
      // A row of a shape this build does not know is not served.
      const view = await readRecapView(db, { tag, year });
      if (!view)
        return json(404, {
          error: "not_found",
          message: "Elixir has no recap of that player's year.",
        });
      return json(200, { ...view, disclaimer: DISCLAIMER });
    },
    "GET /api/clan/year": async (db, event) => {
      const account = await resolveAccount(db, event);
      if (!account) return json(401, { error: "unauthenticated" });
      const q = event.queryStringParameters ?? {};
      const tag = tagOf(q.tag);
      if (!tag) return json(400, { error: "invalid_tag" });
      const year = q.year === undefined ? RECAP_YEAR : Number(q.year);
      if (!Number.isInteger(year) || year < RECAP_YEAR)
        return json(400, { error: "invalid_year" });
      if (!(await webRate(db, account)))
        return json(429, { error: "rate_limited" });
      const view = await readClanRecapView(db, { tag, year });
      if (!view)
        return json(404, {
          error: "not_found",
          message: "Elixir has no recap of that clan's year.",
        });
      const own = await verifiedPlayersOf(db, account.accountId);
      const member = own.find((t) =>
        view.facts.lines?.some((l) => l.player_tag === t),
      );
      const yourPart = member
        ? await yourPartInClan(db, { clanTag: tag, playerTag: member, year })
        : null;
      return json(200, {
        ...view,
        ...(yourPart ? { your_part: yourPart } : {}),
        disclaimer: DISCLAIMER,
      });
    },
  };
}
