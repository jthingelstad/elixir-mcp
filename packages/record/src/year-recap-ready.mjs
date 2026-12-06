/**
 * "Your 2026 is ready" (2026-12-06, docs/notes/2026-12-06-year-recap-mail.md):
 * what an account is told once the year's recaps are made, read from the
 * stored rows by key only (year_recap, 0323). One read for every door the
 * news goes through: Home's card (GET /api/me/home), the one mail and the
 * bell line the by-hand `year_recap_mail` op writes (services/jobs).
 *
 * The shapes, in order:
 *  - leader: the account's own player has a recap, its clan has one, and
 *    that player leads it or co-leads it (a verified claim): the member's
 *    mail with one line pointing at sharing the clan's year.
 *  - member: own player and its clan both have a recap.
 *  - player: own player has a recap, its clan none (or no clan).
 *  - following: no own player has a recap, and players the account follows
 *    do: up to a few of them by game name (a parent's account).
 *  - none: nothing to show; no card, no mail, no bell line.
 *
 * The block's player is the primary when it has a recap, else the first
 * alt that does; every other own player with a recap is one line (`alts`).
 * Facts only, each headline from the stored row: never a comparison, never
 * anything the row does not say.
 */
import { RECAP_VERSION, RECAP_YEAR } from "./year-recap.mjs";

/** The mail day (Jamie, once, on 2026-12-27): Home's card shows from it,
 *  never before, through RECAP_CARD_UNTIL. */
export const RECAP_MAIL_DAY = "2026-12-27";
/** The card's last day (inclusive, UTC). */
export const RECAP_CARD_UNTIL = "2027-01-31";
/** How many followed players a card names, and a mail lists. */
export const FOLLOWED_ON_CARD = 3;
export const FOLLOWED_IN_MAIL = 5;

const DAY = (now) => new Date(now).toISOString().slice(0, 10);

/** Whether Home's card is in its window on `now`. */
export function yearCardOpen(now = new Date()) {
  const d = DAY(now);
  return d >= RECAP_MAIL_DAY && d <= RECAP_CARD_UNTIL;
}

const n = (v) => Number(v).toLocaleString("en-US");
const plural = (k, one, many = `${one}s`) => `${n(k)} ${k === 1 ? one : many}`;
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const monthDay = (iso) => {
  const d = new Date(iso);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
};

/** A player's year in up to three short facts, from its stored row:
 *  battles (since the first one, when that was after January), the game
 *  modes played, and the best trophies or the climb. */
export function playerHeadlines(facts) {
  const out = [];
  const battles = Number(facts?.activity?.battles ?? 0);
  if (battles > 0) {
    const since = facts?.since?.battles;
    const late = since && new Date(since).getUTCMonth() > 0;
    out.push(
      `${plural(battles, "battle")}${late ? ` since ${monthDay(since)}` : ""}`,
    );
  }
  const modes = Array.isArray(facts?.modes?.played)
    ? facts.modes.played.length
    : 0;
  if (modes >= 2) out.push(`${n(modes)} game modes`);
  const road = facts?.modes?.trophy_road;
  const climb =
    road?.end_trophies != null && road?.start_trophies != null
      ? Number(road.end_trophies) - Number(road.start_trophies)
      : 0;
  if (road?.best_trophies != null)
    out.push(`a best of ${n(road.best_trophies)} trophies`);
  else if (climb > 0) out.push(`${n(climb)} trophies climbed`);
  return out.slice(0, 3);
}

/** The facts as one sentence: "1,057 battles, 12 game modes and a best of
 *  12,830 trophies." */
export function headlineSentence(parts) {
  if (!parts.length) return "";
  const text =
    parts.length === 1
      ? parts[0]
      : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** A clan's year in one sentence, from its stored row. */
export function clanHeadline(facts) {
  const war = facts?.war;
  if (!war) return "";
  const parts = [`${plural(Number(war.weeks), "war week")} raced`];
  if (Number(war.first_places) > 0)
    parts.push(plural(Number(war.first_places), "first place"));
  const lines = Array.isArray(facts.lines) && facts.lines.length > 0;
  return `${headlineSentence(parts)}${lines ? " And a line for every member." : ""}`;
}

/** The account's own players (primary first, then alts by tag), their
 *  open clan and role, and whether each has a recap; the followed players
 *  with a recap (an account's follows are one shared player-slot pool, a
 *  few dozen at most); the clans' recaps. Key reads only: the account's claims,
 *  each player's open membership (its unique index) and year_recap by
 *  primary key. */
const READY_SQL = `
  with own as (
    select c.player_tag, c.status = 'verified' as verified,
           (c.is_primary or c.relationship = 'primary') as is_primary
      from claim c
     where c.account_id = $1
       and (c.is_primary or c.relationship in ('primary', 'alt'))
  ), followed as (
    select c.player_tag from claim c
     where c.account_id = $1 and not c.is_primary and c.relationship = 'friend'
  )
  select 'own' as kind, o.player_tag as tag, p.name, o.verified, o.is_primary,
         m.clan_tag, m.role, r.facts,
         (select k.name from clan k where k.clan_tag = m.clan_tag) as clan_name,
         (select cr.facts from year_recap cr
           where cr.subject_kind = 'clan' and cr.subject_tag = m.clan_tag
             and cr.year = $2 and cr.version = $3) as clan_facts
    from own o
    join player p on p.player_tag = o.player_tag
    left join clan_membership m
      on m.player_tag = o.player_tag and m.left_observed_at is null
    left join year_recap r
      on r.subject_kind = 'player' and r.subject_tag = o.player_tag
     and r.year = $2 and r.version = $3
  union all
  select 'followed', f.player_tag, p.name, false, false, null, null, r.facts,
         null, null
    from followed f
    join player p on p.player_tag = f.player_tag
    join year_recap r
      on r.subject_kind = 'player' and r.subject_tag = f.player_tag
     and r.year = $2 and r.version = $3`;

/**
 * What `accountId` is told about `year`: `{year, shape, player, clan,
 * alts, followed}`. `player` is {tag, name, headlines}; `clan` {tag,
 * name, headline, leads}; `alts` [{tag, name}]; `followed` up to
 * `followedCap` [{tag, name, headline}], most battles first. Pure over the
 * rows (`readyFromRows`) for the tests.
 */
export async function readYearReady(
  db,
  accountId,
  { year = RECAP_YEAR, followedCap = FOLLOWED_IN_MAIL } = {},
) {
  const { rows } = await db.query(READY_SQL, [accountId, year, RECAP_VERSION]);
  return readyFromRows(rows, { year, followedCap });
}

export function readyFromRows(rows, { year = RECAP_YEAR, followedCap }) {
  const out = {
    year,
    shape: "none",
    player: null,
    clan: null,
    alts: [],
    followed: [],
  };
  const own = rows
    .filter((r) => r.kind === "own" && r.facts)
    .sort(
      (a, b) =>
        Number(b.is_primary) - Number(a.is_primary) ||
        a.tag.localeCompare(b.tag),
    );
  const ownTags = new Set(
    rows.filter((r) => r.kind === "own").map((r) => r.tag),
  );
  if (own.length) {
    const [main, ...rest] = own;
    out.player = {
      tag: main.tag,
      name: main.name ?? main.tag,
      headlines: playerHeadlines(main.facts),
    };
    out.alts = rest.map((r) => ({ tag: r.tag, name: r.name ?? r.tag }));
    if (main.clan_tag && main.clan_facts) {
      out.clan = {
        tag: main.clan_tag,
        name: main.clan_name ?? main.clan_tag,
        headline: clanHeadline(main.clan_facts),
        leads:
          main.verified === true &&
          (main.role === "leader" || main.role === "coLeader"),
      };
      out.shape = out.clan.leads ? "leader" : "member";
    } else out.shape = "player";
    return out;
  }
  const followed = rows
    .filter((r) => r.kind === "followed" && r.facts && !ownTags.has(r.tag))
    .map((r) => ({
      tag: r.tag,
      name: r.name ?? r.tag,
      headline: playerHeadlines(r.facts)[0] ?? "",
      battles: Number(r.facts?.activity?.battles ?? 0),
    }))
    .sort((a, b) => b.battles - a.battles || a.tag.localeCompare(b.tag))
    .slice(0, followedCap)
    .map((f) => ({ tag: f.tag, name: f.name, headline: f.headline }));
  if (followed.length) {
    out.followed = followed;
    out.shape = "following";
  }
  return out;
}
