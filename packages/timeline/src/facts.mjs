import { storyId, iso, LIFECYCLE_RECEIPT, STORY, moment } from "./identity.mjs";
import { collapseRepeats, finishedStory } from "./people.mjs";
import {
  ATTESTED_FACT_KINDS,
  ATTESTED_FACT_TYPES,
  ATTESTED_SOURCE_NAMES,
} from "@elixir-mcp/contracts";
import { ts } from "./sources.mjs";

/** Match a classification the Discord reader already received to the exact
 * roster occasion. The one attested fact reader owns the source reference. */
export async function classifiedExitLinks(
  db,
  clanTag,
  classified,
  fromMs,
  toMs,
) {
  if (!classified.length) return new Map();
  const tags = [
    ...new Set(classified.map((it) => it.facts?.player_tag).filter(Boolean)),
  ];
  const { rows } = await db.query(
    `select f.fact_id,l.occasion_id,l.event_id,l.match_until
    from clan_lifecycle l join attested_fact f on f.source='clan.poapkings.com' and f.source_ref='action:'||l.action_id and f.clan_tag=l.clan_tag
    where l.clan_tag=$1 and l.kind='departure' and l.player_tag=any($2::text[]) and f.recorded_at between $3 and $4`,
    [clanTag, tags, new Date(fromMs), new Date(toMs)],
  );
  return new Map(
    rows.map((row) => [storyId("attested_fact", row.fact_id), row]),
  );
}

export async function windowFacts(
  db,
  subjects,
  // `interactive: false` is a reader outside the app (the RSS feed): no
  // leaders-only fact, as buildTimeline's own default.
  { accountId, fromMs, toMs, timezone = "UTC", interactive = true },
) {
  const items = await factItems(db, subjects, {
    accountId,
    fromMs,
    toMs,
    interactive,
  });
  items.sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
  for (const it of items) it.observed_at ??= it.at;
  return collapseRepeats(items).map((it) =>
    finishedStory(it, fromMs, "observed", timezone),
  );
}

const ROLE_RANK_SQL = `max(case cm.role when 'leader' then 3 when 'coLeader' then 2
  when 'elder' then 1 else 0 end)`;

/**
 * Attested facts (9.2.0; Jamie, 2026-09-25): what a person did in a clan
 * through a family app, and what a family app's own game produced for a
 * player, held apart from the game record (attested_fact, 0178). Each is
 * shown only to the reader its type allows, decided here per reader:
 *
 *   - clan: the reader's (an agent's owner's) verified player is in the
 *     clan today;
 *   - leaders: a PERSON whose verified player leads it (leader or
 *     co-leader), reading with an INTERACTIVE credential (a session or
 *     their own OAuth consent, never a service key); never
 *     an agent;
 *   - player: the player is one of the reader's subjects.
 *
 * Who sees a type is read from the registry here, not from the row's
 * stored `visibility` (what the type said when it was written): 9.3.0
 * made a departure's kind `clan`, and the rows written under 9.2.0 follow
 * without a rewrite.
 *
 * Only clan subjects carry clan facts, and nothing without a reader
 * (the clan mail's composition) carries any. The one reader that is no
 * account is the clan's own Discord channel (`clanMember`, 2026-10-10):
 * it reads its clan's facts as any member does, the `clan` kinds only.
 * Selected by when Elixir recorded them, like every ledger item; `at` is
 * when they happened.
 */
const FACT_KINDS_SEEN_BY = (visibility) =>
  ATTESTED_FACT_KINDS.filter(
    (k) =>
      ATTESTED_FACT_TYPES[k].subject === "clan" &&
      ATTESTED_FACT_TYPES[k].visibility === visibility,
  );
export async function factItems(
  db,
  subjects,
  {
    accountId,
    fromMs,
    toMs,
    interactive = false,
    clanMember = false,
    basis = "observed",
  },
) {
  if (!accountId && !clanMember) return [];
  const clanTags = subjects.filter((s) => s.kind === "clan").map((s) => s.tag);
  const playerTags = subjects
    .filter((s) => s.kind === "player")
    .map((s) => s.tag);
  if (!clanTags.length && !playerTags.length) return [];
  if (!accountId)
    return readFactItems(db, subjects, {
      fromMs,
      toMs,
      basis,
      inClan: clanTags,
      leads: [],
      playerTags: [],
    });
  const { rows: who } = await db.query(
    `select kind, account_id as seat_account
       from account where account_id = $1`,
    [accountId],
  );
  if (!who[0]) return [];
  const seats = clanTags.length
    ? (
        await db.query(
          `select cm.clan_tag, ${ROLE_RANK_SQL} as rank
             from claim c
             join clan_membership cm
               on cm.player_tag = c.player_tag and cm.left_observed_at is null
            where c.account_id = $1 and c.status = 'verified'
              and cm.clan_tag = any($2::text[])
            group by cm.clan_tag`,
          [who[0].seat_account, clanTags],
        )
      ).rows
    : [];
  const inClan = seats.map((r) => r.clan_tag);
  const leads =
    who[0].kind === "person" && interactive
      ? seats.filter((r) => r.rank >= 2).map((r) => r.clan_tag)
      : [];
  if (!inClan.length && !playerTags.length) return [];
  return readFactItems(db, subjects, {
    fromMs,
    toMs,
    basis,
    inClan,
    leads,
    playerTags,
    dropReader: who[0].seat_account,
  });
}

export async function readFactItems(
  db,
  subjects,
  {
    fromMs,
    toMs,
    basis = "observed",
    inClan,
    leads,
    playerTags,
    dropReader = null,
    onlyDrop = false,
  },
) {
  const { rows } = await db.query(
    `select f.*, exists(select 1 from clan_lifecycle l where f.fact_type='clan_message' and f.source='clan.poapkings.com' and l.clan_tag=f.clan_tag and l.action_id=split_part(f.source_ref,':',2) and f.source_ref ~ '^action:[^:]+:message:chat:[1-3]$') as lifecycle_receipt, cl.name as clan_name, p.name as player_name,
            ap.name as attester_name, pp.name as previous_name,
            dep.role as role_at_departure
       from attested_fact f
       left join clan cl on cl.clan_tag = f.clan_tag
       left join player p on p.player_tag = f.player_tag
       left join player ap on ap.player_tag = f.attester_tag
       left join player pp on pp.player_tag = f.detail->>'previous_player_tag'
       -- The role held in the stint this departure ended, so a leader's word
       -- reads like the roster's own line (redesign Q9). Never the open
       -- stint of a member who came back: no closed stint, no role.
       left join lateral (
         select cm.role from clan_membership cm
          where f.fact_type = 'departure_classified'
            and cm.clan_tag = f.clan_tag and cm.player_tag = f.player_tag
            and cm.left_observed_at is not null
            and cm.joined_observed_at <= coalesce((f.detail->>'left_at')::timestamptz, f.occurred_at)
          order by cm.joined_observed_at desc limit 1
       ) dep on true
      where f.recorded_at >= ${ts(fromMs + 1)}
        and ${basis === "occurred" ? `f.occurred_at >= ${ts(fromMs + 1)} and f.occurred_at < ${ts(toMs + 1)}` : `f.recorded_at < ${ts(toMs + 1)}`}
        and (f.fact_type <> 'drop_game' or exists (select 1 from claim owner_claim join account a using(account_id)
          where owner_claim.player_tag=f.player_tag and owner_claim.account_id=f.attester_account_id
            and owner_claim.status='verified' and (owner_claim.is_primary or owner_claim.relationship in ('primary','alt'))
            and a.kind='person' and a.status='approved'))
        and (not $7::boolean or f.fact_type = 'drop_game')
        and (f.fact_type <> 'drop_game' or exists (
          select 1 from claim c where c.player_tag = f.player_tag and c.account_id = $6::uuid
          and (c.notify or (c.status='verified' and (c.is_primary or c.relationship in ('primary','alt'))))
        ) or exists (
          select 1 from account_follow af join claim c on c.account_id = af.followed_account_id
          where af.account_id=$6::uuid and c.player_tag=f.player_tag and c.status='verified'
            and (c.is_primary or c.relationship in ('primary','alt'))
        ))
        and ((f.subject_kind = 'clan' and f.fact_type = any($4::text[])
              and f.clan_tag = any($1::text[]))
          or (f.subject_kind = 'clan' and f.fact_type = any($5::text[])
              and f.clan_tag = any($2::text[]))
          or (f.subject_kind = 'player' and f.player_tag = any($3::text[])))
      order by f.recorded_at, f.fact_id`,
    [
      inClan,
      leads,
      playerTags,
      FACT_KINDS_SEEN_BY("clan"),
      FACT_KINDS_SEEN_BY("leaders"),
      dropReader,
      onlyDrop,
    ],
  );
  const nicknames = new Map(
    subjects
      .filter((s) => s.kind === "player" && s.nickname)
      .map((s) => [s.tag, s.nickname]),
  );
  return rows.map((f) => {
    const clan = f.subject_kind === "clan";
    const nickname = clan ? null : nicknames.get(f.player_tag);
    return {
      subject_tag: clan ? f.clan_tag : f.player_tag,
      subject_name: clan ? f.clan_name : f.player_name,
      ...(nickname ? { nickname } : {}),
      subjects: [
        ...(f.player_tag
          ? [{ tag: f.player_tag, kind: "player", name: f.player_name }]
          : []),
        ...(clan ? [{ tag: f.clan_tag, kind: "clan", name: f.clan_name }] : []),
      ],
      at: iso(f.occurred_at),
      observed_at: iso(f.recorded_at),
      ...(f.lifecycle_receipt ? { [LIFECYCLE_RECEIPT]: true } : {}),
      kind: f.fact_type,
      section: "attested",
      facts: {
        ...f.detail,
        ...(f.player_tag
          ? { player_tag: f.player_tag, name: f.player_name }
          : {}),
        // The name beside the tag of who held a place before (9.10.1): a
        // lead changing hands is said with both names.
        ...(f.detail?.previous_player_tag
          ? { previous_name: f.previous_name ?? null }
          : {}),
        ...(f.role_at_departure
          ? { role_at_departure: f.role_at_departure }
          : {}),
        attested_by: {
          app: ATTESTED_SOURCE_NAMES[f.source] ?? f.source,
          player_tag: f.attester_tag,
          name: f.attester_name,
          role: f.attester_role,
        },
        visibility:
          ATTESTED_FACT_TYPES[f.fact_type]?.visibility ?? f.visibility,
      },
      [STORY]: moment("attested_fact", String(f.fact_id)),
    };
  });
}
