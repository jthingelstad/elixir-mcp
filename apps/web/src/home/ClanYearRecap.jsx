import { useState } from "react";
import {
  CardArt,
  Chips,
  Empty,
  ErrorState,
  Link,
  Skeleton,
  TagText,
  useClock,
} from "@elixir-mcp/ui";
import { clanRecapHeadlines, clanWeeksLegend } from "@elixir-mcp/ui/year-recap";
import { useClanYearRecap } from "../lib/queries.js";
import { RecapShare } from "./ItemShare.jsx";
import {
  Figure,
  Figures,
  Foot,
  Head,
  Hero,
  RecapStory,
  monthName,
  n,
  plural,
  shortDay,
} from "./YearRecap.jsx";

/**
 * A clan's year in Elixir (2026-12-06): the stored recap
 * (`GET /api/clan/year`) as the same run of cards as a player's year
 * (RecapStory): the clan's wars, its growth, the year month by month, a
 * line for every member now, the roster, the war cards, the awards, the
 * reader's own part (theirs only, never shared) and a summary with Share.
 *
 * Facts only, in plain words. No member is ranked or compared: the lines
 * are grouped by what they celebrate and listed A to Z inside a group.
 * Who has left is a count, never a name.
 */
export function ClanYearPage({ clanTag, year }) {
  const query = useClanYearRecap(clanTag, year);
  if (query.isPending) return <Skeleton rows={4} label="Reading the year" />;
  if (query.isError || (query.data && query.data.status >= 500))
    return (
      <ErrorState
        title="This year could not be read just now"
        onRetry={() => query.refetch()}
        busy={query.isFetching}
      >
        Try again in a moment.
      </ErrorState>
    );
  const env = query.data;
  if (env.status === 429)
    return (
      <Empty title="Elixir is busy for you just now">
        Try again in a little while.
      </Empty>
    );
  if (env.status !== 200)
    return (
      <Empty title={`No ${year} recap for this clan`}>
        A clan’s recap needs four war weeks that Elixir recorded.
      </Empty>
    );
  return <ClanYearView recap={env.data} share />;
}

/** The public projection (publicClanRecap) in the page's shape. */
export function clanRecapFromShared(item) {
  const clan = item.subjects?.find((s) => s.kind === "clan");
  return {
    clan_tag: item.subject_tag,
    name: clan?.name ?? null,
    year: item.year,
    facts: item.recap ?? {},
    players: item.players ?? [],
    cards: item.cards ?? [],
  };
}

/** The groups the lines are filed in, in the page's order (the ladder,
 *  2026-12-06). */
export const LINE_GROUPS = [
  ["climbs", "Big climbs"],
  ["war", "War regulars"],
  ["giving", "Big givers"],
  ["promoted", "Moved up"],
  ["all_year", "Here all year"],
  ["new", "New this year"],
  ["since", "With the clan"],
];

const ROLE_WORDS = {
  member: "Member",
  elder: "Elder",
  coLeader: "Co-Leader",
  leader: "Leader",
};
const monthOnly = (ym) => monthName(ym).replace(/ \d{4}$/, "");

/** A member's line, in plain words, from the rung the ladder gave them. */
export function lineWords(line, clanName, day) {
  switch (line.rung) {
    case "trophy_milestone":
      return `Reached ${n(line.value)} trophies in ${monthOnly(line.month)}`;
    case "climb":
      return `Climbed ${n(line.value)} trophies, ${n(line.from)} to ${n(line.to)}`;
    case "every_war_week":
      return `Played every war week since joining, all ${n(line.value)}`;
    case "war_decks":
      return `Played ${n(line.value)} war decks`;
    case "donated":
      return `Donated ${n(line.value)} cards`;
    case "promoted":
      return `Made ${ROLE_WORDS[line.role] ?? "Elder"} in ${monthOnly(line.month)}`;
    case "all_year":
      return "Here all year";
    case "joined":
      return `Joined in ${monthOnly(line.month)} and stayed`;
    case "welcome":
      return "New this month. Welcome!";
    default:
      return `With ${clanName} since ${day(line.day)} or before`;
  }
}

const MILESTONE_WORDS = {
  first_war_week: () => "First war week in the record",
  colosseum_won: () => "Won the Colosseum",
  full: (v) => `Full at ${n(v)} members`,
  score_passed: (v) => `Clan score passed ${n(v)}`,
  trophies_to_join: (v) => `Trophies to join raised to ${n(v)}`,
};

/** Who a tag is, by game name. */
const nameOf = (names, tag) => names.get(tag) ?? tag;

/** One member's line: an initial, their game name and what they did. */
function LineRow({ line, names, clanName, day, you = false }) {
  const name = nameOf(names, line.player_tag);
  return (
    <li className={you ? "kit-recap__line is-you" : "kit-recap__line"}>
      <span className="kit-recap__initial" aria-hidden="true">
        {String(name).trim().charAt(0).toUpperCase() || "?"}
      </span>
      <span className="kit-recap__who">
        <b>
          <TagText>{name}</TagText>
          {you ? <span className="kit-recap__you"> · you</span> : null}
        </b>
        <span>{lineWords(line, clanName, day)}</span>
      </span>
    </li>
  );
}

/** The everyone card's list: the reader's own line on top, then the
 *  chosen group (or every group), A to Z by game name inside a group. */
function EveryoneList({ lines, names, clanName, day, mine }) {
  const [group, setGroup] = useState("all");
  const az = (a, b) =>
    nameOf(names, a.player_tag).localeCompare(
      nameOf(names, b.player_tag),
      "en",
      { sensitivity: "base" },
    ) || a.player_tag.localeCompare(b.player_tag);
  const own = mine ? lines.find((l) => l.player_tag === mine) : null;
  const present = LINE_GROUPS.filter(([k]) => lines.some((l) => l.group === k));
  const options = [
    { key: "all", label: `All ${n(lines.length)}` },
    ...present.map(([k, label]) => ({
      key: k,
      label,
      count: lines.filter((l) => l.group === k).length,
    })),
  ];
  const shown = present.filter(([k]) => group === "all" || group === k);
  return (
    <>
      {own ? (
        <ul className="kit-recap__lines" aria-label="Your line">
          <LineRow line={own} names={names} clanName={clanName} day={day} you />
        </ul>
      ) : null}
      <Chips
        label="Show a group"
        className={
          options.length > 3
            ? "kit-recap__chips kit-recap__chips--two"
            : "kit-recap__chips"
        }
        options={options}
        value={group}
        onChange={setGroup}
      />
      <div className="kit-recap__groups" data-no-tap>
        {shown.map(([k, label]) => (
          <section key={k} aria-label={label}>
            <h3 className="kit-recap__group">{label}</h3>
            <ul className="kit-recap__lines">
              {lines
                .filter((l) => l.group === k)
                .sort(az)
                .map((l) => (
                  <LineRow
                    key={l.player_tag}
                    line={l}
                    names={names}
                    clanName={clanName}
                    day={day}
                  />
                ))}
            </ul>
          </section>
        ))}
      </div>
      <p className="kit-recap__note">
        A to Z in every group. Nobody is first and nobody is last.
      </p>
    </>
  );
}

/**
 * The clan recap's cards for `recap` ({clan_tag, name, year, facts,
 * players, cards, your_part?}). `share` offers Share on the summary;
 * `publicView` (the shared link) links nowhere in the app and never has
 * a part of the reader's own.
 */
export function ClanYearView({ recap, share = false, publicView = false }) {
  const { whenDay, calendar } = useClock();
  const day = shortDay(whenDay, calendar);
  const cards = clanRecapCards(recap, { day, share, publicView });
  const clan = recap.name ?? recap.clan_tag;
  return (
    <RecapStory
      title={`${clan}’s ${recap.year}`}
      cards={cards}
      contained={!publicView}
    />
  );
}

/** Every card the clan's recap holds a fact for, in the page's order. */
export function clanRecapCards(recap, { day, share, publicView }) {
  const f = recap.facts ?? {};
  const clan = recap.name ?? recap.clan_tag;
  const names = new Map((recap.players ?? []).map((p) => [p.tag, p.name]));
  const cardNames = new Map((recap.cards ?? []).map((c) => [c.id, c.name]));
  const mine = publicView ? null : (recap.your_part ?? null);
  const members = f.members_now ?? f.growth?.members?.to ?? null;
  const out = [];

  out.push({
    key: "opener",
    body: (
      <>
        <Head kicker="A clan’s year in Elixir" big>
          <TagText>{clan}</TagText>’s {recap.year}
        </Head>
        <p className="kit-recap__lede">
          {recap.clan_tag}
          {Number.isInteger(members)
            ? ` · ${plural(members, "member", "members")}`
            : ""}
        </p>
        {f.lines?.length ? (
          <p className="kit-recap__lede">
            One clan, one year, and a line for every one of you.
          </p>
        ) : null}
        {f.war?.since ? (
          <p className="kit-recap__note">
            Since {day(f.war.since)}: That’s the first war week in Elixir’s
            record of the clan.
          </p>
        ) : null}
      </>
    ),
  });

  const w = f.war;
  if (w?.weeks) {
    const all = w.first_places === w.weeks;
    out.push({
      key: "war",
      tone: "war",
      body: (
        <>
          <Head kicker="Clan Wars">
            {all
              ? "First place. Every single week."
              : w.first_places
                ? `First place in ${n(w.first_places)} of ${n(w.weeks)} war weeks.`
                : `${plural(w.weeks, "war week", "war weeks")} raced.`}
          </Head>
          {w.first_places > 0 ? (
            <Hero
              value={`${n(w.first_places)} of ${n(w.weeks)}`}
              label="war weeks in first place"
            />
          ) : (
            <Hero
              value={n(w.weeks)}
              label={w.weeks === 1 ? "war week" : "war weeks"}
            />
          )}
          {w.strip?.length ? (
            <>
              <ol className="kit-recap__weeks" aria-hidden="true">
                {w.strip.map((s) => (
                  <li
                    key={s.day}
                    className={
                      [
                        s.colosseum ? "is-colosseum" : null,
                        s.place === 1 ? "is-first" : null,
                      ]
                        .filter(Boolean)
                        .join(" ") || undefined
                    }
                  />
                ))}
              </ol>
              <p className="kit-tiny">{clanWeeksLegend(recap.year)}</p>
            </>
          ) : null}
          <Figures>
            {w.colosseum_weeks > 0 ? (
              <Figure
                value={
                  w.colosseum_first_places === w.colosseum_weeks
                    ? `${n(w.colosseum_weeks)}, all won`
                    : w.colosseum_first_places > 0
                      ? `${n(w.colosseum_first_places)} of ${n(w.colosseum_weeks)} won`
                      : n(w.colosseum_weeks)
                }
                label="Colosseum weeks"
                day={day}
              />
            ) : null}
            {w.trophies?.to > w.trophies?.from ? (
              <Figure
                value={`${n(w.trophies.from)} to ${n(w.trophies.to)}`}
                label="war trophies"
                day={day}
              />
            ) : null}
          </Figures>
          <Foot at={w.since} day={day} />
        </>
      ),
    });
  }

  const g = f.growth;
  if (g) {
    const filled = g.members && g.members.from < 50 && g.members.to >= 50;
    out.push({
      key: "growth",
      body: (
        <>
          <Head kicker="Growth">
            {filled ? "The clan filled up." : "How the clan grew."}
          </Head>
          {g.members?.to > 0 ? (
            <Hero
              value={
                g.members.to > g.members.from
                  ? `${n(g.members.from)} to ${n(g.members.to)}`
                  : n(g.members.to)
              }
              label="members"
            />
          ) : null}
          <Figures>
            {g.members?.full_from ? (
              <Figure
                value={monthOnly(g.members.full_from.slice(0, 7))}
                label="first full at 50"
                day={day}
              />
            ) : null}
            {g.score?.to > 0 ? (
              <Figure
                value={n(g.score.to)}
                label={
                  g.score.to > g.score.from
                    ? `clan score, up from ${n(g.score.from)}`
                    : "clan score"
                }
                day={day}
              />
            ) : null}
            {g.score && g.score.best > g.score.to ? (
              <Figure
                value={n(g.score.best)}
                label="highest clan score"
                since={g.score.best_day}
                day={day}
              />
            ) : null}
            {g.required_trophies?.changes?.length ? (
              <Figure
                value={`${n(g.required_trophies.from)} to ${n(g.required_trophies.to)}`}
                label="trophies to join"
                day={day}
              />
            ) : null}
            {g.donations_per_week?.to > 0 ? (
              <Figure
                value={n(g.donations_per_week.to)}
                label={
                  g.donations_per_week.to > g.donations_per_week.from
                    ? `cards donated a week, up from ${n(g.donations_per_week.from)}`
                    : "cards donated a week"
                }
                day={day}
              />
            ) : null}
          </Figures>
          <Foot at={g.since} day={day} />
        </>
      ),
    });
  }

  if (f.months?.length)
    out.push({
      key: "months",
      scroll: true,
      body: (
        <>
          <Head kicker="The year">How {recap.year} went.</Head>
          <ul className="kit-recap__months" data-no-tap>
            {f.months.map((m) => (
              <li key={m.month}>
                <b>{monthOnly(m.month)}</b>
                <span>
                  {m.war_weeks
                    ? `${plural(m.war_weeks, "war week", "war weeks")}${m.first_places > 0 ? `, ${n(m.first_places)} in first place` : ""}`
                    : "No war weeks recorded"}
                  {Number.isInteger(m.members)
                    ? ` · ${plural(m.members, "member", "members")}`
                    : ""}
                </span>
                {m.milestones?.length ? (
                  <span className="kit-recap__milestones">
                    {m.milestones
                      .map((x) => MILESTONE_WORDS[x.kind]?.(x.value))
                      .filter(Boolean)
                      .join(". ")}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ),
    });

  if (f.lines?.length)
    out.push({
      key: "everyone",
      scroll: true,
      body: (
        <>
          <Head kicker="Everyone">
            {`A line for all ${n(f.lines.length)} of you.`}
          </Head>
          <EveryoneList
            lines={f.lines}
            names={names}
            clanName={clan}
            day={day}
            mine={mine?.player_tag ?? null}
          />
        </>
      ),
    });

  const r = f.roster;
  const joinedCount = r?.joined?.count ?? 0;
  const movedUp = r?.promotions?.length ?? 0;
  if (joinedCount > 0 || movedUp > 0)
    out.push({
      key: "roster",
      scroll: joinedCount + movedUp > 8,
      body: (
        <>
          <Head kicker="Roster">New faces, and old ones.</Head>
          <Figures>
            {joinedCount > 0 ? (
              <Figure
                value={n(joinedCount)}
                label="joined and stayed"
                since={r.joins_since}
                day={day}
              />
            ) : null}
            {movedUp > 0 ? (
              <Figure value={n(movedUp)} label="moved up" day={day} />
            ) : null}
          </Figures>
          {r.joined?.players?.length ? (
            <ul
              className="kit-recap__list"
              aria-label="Joined and stayed"
              data-no-tap
            >
              {[...r.joined.players]
                .sort((a, b) =>
                  nameOf(names, a).localeCompare(nameOf(names, b)),
                )
                .map((t) => (
                  <li key={t}>
                    <TagText>{nameOf(names, t)}</TagText>
                    <span>joined</span>
                  </li>
                ))}
            </ul>
          ) : null}
          {r.promotions?.length ? (
            <ul className="kit-recap__list" aria-label="Moved up" data-no-tap>
              {[...r.promotions]
                .sort((a, b) =>
                  nameOf(names, a.player_tag).localeCompare(
                    nameOf(names, b.player_tag),
                  ),
                )
                .map((p) => (
                  <li key={p.player_tag}>
                    <TagText>{nameOf(names, p.player_tag)}</TagText>
                    <span>
                      {ROLE_WORDS[p.role] ?? p.role}, {monthOnly(p.month)}
                    </span>
                  </li>
                ))}
            </ul>
          ) : null}
          {r.moved_on ? (
            <p className="kit-recap__note">
              {plural(r.moved_on, "player", "players")} moved on this year. Good
              luck out there.
            </p>
          ) : null}
          <Foot at={r.joins_since} day={day} />
        </>
      ),
    });

  const wc = f.war_cards;
  if (wc?.cards?.length)
    out.push({
      key: "war-cards",
      tone: "war",
      body: (
        <>
          <Head kicker="War cards">What {clan} brought to war.</Head>
          <p className="kit-recap__lede">
            The {wc.cards.length} cards in the most war decks
          </p>
          <ul className="kit-recap__deck8" aria-label="Most played war cards">
            {wc.cards.map((c) => (
              <li key={c.card_id}>
                <CardArt
                  card={{
                    id: c.card_id,
                    name: cardNames.get(c.card_id) ?? "Card",
                  }}
                  size="fill"
                  showLevel={false}
                  showForm={false}
                />
              </li>
            ))}
          </ul>
          {wc.archetypes?.length ? (
            <p className="kit-recap__note">
              Most played: {wc.archetypes.map((a) => a.label).join(", ")}
            </p>
          ) : null}
          <p className="kit-tiny">
            From {n(wc.members)} of {n(wc.of)} members, the ones Elixir has war
            battles for.
          </p>
          <Foot at={wc.since} day={day} />
        </>
      ),
    });

  if (f.awards?.length)
    out.push({
      key: "awards",
      scroll: f.awards.length > 8,
      body: (
        <>
          <Head kicker="Awards">The clan’s season awards.</Head>
          <ul className="kit-recap__list" data-no-tap>
            {f.awards.map((a) => (
              <li key={`${a.player_tag}:${a.season_id}:${a.award}`}>
                <TagText>{nameOf(names, a.player_tag)}</TagText>
                <span>
                  {a.award}
                  {Number.isInteger(a.season_id)
                    ? `, season ${a.season_id}`
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        </>
      ),
    });

  if (
    mine &&
    (mine.war_weeks > 0 || mine.weeks_in_clan > 0 || mine.donated > 0)
  )
    out.push({
      key: "your-part",
      body: (
        <>
          <Head kicker="Your part · only you see this">
            What you brought to {clan}.
          </Head>
          <Figures>
            {mine.war_weeks > 0 ? (
              <Figure
                value={n(mine.war_weeks)}
                label="war weeks played"
                day={day}
              />
            ) : null}
            {mine.war_decks > 0 ? (
              <Figure value={n(mine.war_decks)} label="war decks" day={day} />
            ) : null}
            {mine.donated > 0 ? (
              <Figure value={n(mine.donated)} label="cards donated" day={day} />
            ) : null}
            {mine.weeks_in_clan > 0 ? (
              <Figure
                value={n(mine.weeks_in_clan)}
                label="weeks in the clan"
                day={day}
              />
            ) : null}
          </Figures>
          <Foot at={mine.since} day={day} />
        </>
      ),
    });

  const heads = clanRecapHeadlines(f);
  out.push({
    key: "summary",
    body: (
      <>
        <Head kicker={String(recap.year)} big>
          {mine ? `That’s our ${recap.year}` : `That’s ${clan}’s ${recap.year}`}
        </Head>
        <Figures big>
          {heads.map((h) => (
            <Figure key={h.key} value={h.value} label={h.label} day={day} />
          ))}
        </Figures>
        <Foot at={f.war?.since} day={day} />
        {share ? (
          <div className="kit-recap__share">
            <p className="kit-recap__note">
              Share the clan’s year: send it to a clanmate. They see the clan’s
              year, then can join and get their own.
            </p>
            <RecapShare kind="clan" tag={recap.clan_tag} year={recap.year} />
            <p className="kit-tiny">
              The link shows this year with members’ game names. Not your part,
              and nobody who left. It carries no invite code.
            </p>
          </div>
        ) : null}
        {!publicView ? (
          <Link
            to={`/clan/${String(recap.clan_tag).replace(/^#/, "")}/feed`}
            className="btn btn--sm btn--quiet"
          >
            Back to the clan
          </Link>
        ) : null}
      </>
    ),
  });
  return out;
}
