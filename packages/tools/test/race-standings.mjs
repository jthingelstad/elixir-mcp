import { normalizeTag } from "@elixir-mcp/contracts";
import { projectRaceStandings } from "../../ingest/src/war.mjs";

// Seed a historical week without changing live participation or emitting events.
export async function seedRaceStandings(
  db,
  { payload, fetchedAt, seasonId, sectionIndex },
) {
  const tag = normalizeTag(payload.clan.tag);
  await db.query(
    `insert into clan (clan_tag) values ($1) on conflict do nothing`,
    [tag],
  );
  await db.query(
    `insert into war_week (clan_tag, season_id, section_index, is_colosseum, started_observed_at)
     values ($1, $2, $3, $4, $5)
     on conflict (clan_tag, season_id, section_index) do update set
       is_colosseum = war_week.is_colosseum or excluded.is_colosseum,
       started_observed_at = least(war_week.started_observed_at, excluded.started_observed_at)
     where (not war_week.is_colosseum and excluded.is_colosseum)
        or war_week.started_observed_at is null
        or war_week.started_observed_at > excluded.started_observed_at`,
    [
      tag,
      seasonId,
      sectionIndex,
      payload.periodType === "colosseum",
      fetchedAt,
    ],
  );
  await projectRaceStandings(db, {
    tag,
    seasonId,
    sectionIndex,
    payload,
    fetchedAt,
  });
}
