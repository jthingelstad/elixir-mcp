import { Children, useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "@tanstack/react-router";
import {
  CardArt,
  DeckGrid,
  Disclaimer,
  Empty,
  ErrorState,
  Link,
  Skeleton,
  TagText,
  useClock,
} from "@elixir-mcp/ui";
import { badgeLabel, UNTOLD_BADGES } from "@elixir-mcp/record/badge-names";
import { recapHeadlines } from "@elixir-mcp/ui/year-recap";
import { useMe } from "../App.jsx";
import { playerHref } from "../lib/player.js";
import { useYearRecap } from "../lib/queries.js";
import { tagFromPath } from "../lib/tag-url.js";
import { RecapShare } from "./ItemShare.jsx";

/**
 * A player's year in Elixir (2026-12-06): the stored recap
 * (`GET /api/player/year`) as a run of cards. On a phone one card at a
 * time: swipe, tap Next or Back, or the arrow keys, with a progress strip.
 * On a wide screen the same cards in the same order, one long page.
 *
 * Every card is a fact the record holds and shows only when the recap
 * holds it, each with the date the record holds it from. Never a rating,
 * a rank, a comparison, an opponent or a recommendation: the ranking
 * badges and a Path of Legends rank are left out for that reason.
 */
export function YearRecapPage() {
  const { pathname } = useLocation();
  const parts = pathname.replace(/\/$/, "").split("/");
  const tag = tagFromPath(parts[3] ?? "");
  const year = /^\d{4}$/.test(parts[4] ?? "") ? Number(parts[4]) : null;
  const { me } = useMe();
  const query = useYearRecap(tag, year);
  useEffect(() => {
    document.title = year ? `${year} in Elixir - Elixir` : "Elixir";
  }, [year]);
  if (!tag || !year) return <Empty title="That is not a year’s address" />;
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
      <Empty
        title={`No ${year} recap for this player`}
        action={
          <Link to={playerHref(tag)} className="btn btn--sm">
            Open the player’s page
          </Link>
        }
      >
        A recap needs a month of battles that Elixir recorded.
      </Empty>
    );
  const own = (me?.claims ?? []).some((c) => c.player_tag === tag);
  return (
    <YearRecapView
      recap={{ ...env.data, tag: env.data.player_tag }}
      own={own}
      share
    />
  );
}

/** The public projection (publicRecap) in the page's shape. */
export function recapFromShared(item) {
  const who = item.subjects?.find((s) => s.kind === "player");
  return {
    tag: item.subject_tag,
    name: who?.name ?? null,
    year: item.year,
    facts: item.recap ?? {},
    cards: item.cards ?? [],
    badge_art: item.badge_art ?? [],
    mastery_cards: item.mastery_cards ?? [],
    final: item.final === true,
  };
}

/** Whether a recap is final: frozen by the year's freeze (the app's view
 *  carries `frozen_at`, a shared link `final`). */
export const recapFinal = (recap) =>
  Boolean(recap?.frozen_at) || recap?.final === true;

/** One small line on the opener: "Final" once the year's freeze stamped
 *  the recap, else that it still moves (2026-12-06). */
export function RecapStatus({ recap }) {
  return (
    <p className="kit-tiny kit-recap__status" data-final={recapFinal(recap)}>
      {recapFinal(recap) ? "Final" : "Updates nightly until January 1"}
    </p>
  );
}

export const n = (v) => Number(v).toLocaleString("en-US");
export const plural = (v, one, many) => `${n(v)} ${v === 1 ? one : many}`;

/** Whether the screen is narrow enough for one card at a time. */
export function useNarrow() {
  const query = "(max-width: 719px)";
  const [narrow, setNarrow] = useState(
    () => typeof window !== "undefined" && window.matchMedia?.(query).matches,
  );
  useEffect(() => {
    const m = window.matchMedia?.(query);
    if (!m) return;
    const on = () => setNarrow(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return narrow === true;
}

/**
 * The recap's cards for `recap` ({tag, name, year, facts, cards,
 * badge_art, mastery_cards}). `own` speaks to the reader ("You showed
 * up."); otherwise the player is named. `share` offers Share on the
 * summary; `publicView` (the shared link) links nowhere in the app.
 */
export function YearRecapView({
  recap,
  own = false,
  share = false,
  publicView = false,
}) {
  const { whenDay, calendar } = useClock();
  const cards = recapCards(recap, {
    own,
    day: shortDay(whenDay, calendar, recap.year),
    share,
    publicView,
  });
  const title = own
    ? `Your ${recap.year} in Elixir`
    : `${recap.name ?? recap.tag}’s ${recap.year} in Elixir`;
  return <RecapStory title={title} cards={cards} contained={!publicView} />;
}

/**
 * The recap's shell, a player's year or a clan's (2026-12-06): `cards`
 * (`{key, tone?, scroll?, body}`) one at a time on a phone (swipe, tap
 * Next or Back, the arrow keys, a progress strip), one long page on a
 * wide screen. A card marked `scroll` is taller than a phone: it scrolls
 * inside itself, so Back and Next stay in reach, and a tap on its list
 * (`[data-no-tap]`) is a tap to read, not to move on.
 *
 * `contained` (an app page, never the shared link) holds the phone's story
 * between the top bar and the tab bar: the page does not scroll while it
 * is open, Back and Next stay at the foot of that space, every card
 * scrolls inside itself, and the unofficiality notice closes the last
 * card in place of the footer the story covers.
 */
export function RecapStory({ title, cards, contained = false }) {
  const narrow = useNarrow();
  const [at, setAt] = useState(0);
  // The slide-in plays only once the reader moves: the first card is
  // never caught half-faded.
  const [moved, setMoved] = useState(false);
  const index = Math.min(at, cards.length - 1);
  const go = useCallback(
    (step) => {
      setMoved(true);
      setAt((i) => Math.max(0, Math.min(cards.length - 1, i + step)));
    },
    [cards.length],
  );
  useEffect(() => {
    if (!narrow) return;
    const onKey = (e) => {
      if (e.target?.closest?.("input, textarea, select")) return;
      if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [narrow, go]);
  const held = narrow && contained;
  // The page under a contained story stays put: Next never moves it.
  useEffect(() => {
    if (!held) return;
    const root = document.documentElement;
    root.classList.add("kit-recap-open");
    if (window.scrollY) window.scrollTo(0, 0);
    return () => root.classList.remove("kit-recap-open");
  }, [held]);
  const touch = useRef(null);
  const swiped = useRef(0);
  const onTouchStart = (e) => {
    const t = e.touches?.[0];
    touch.current = t ? { x: t.clientX, y: t.clientY } : null;
  };
  const onTouchEnd = (e) => {
    const from = touch.current;
    const t = e.changedTouches?.[0];
    touch.current = null;
    if (!from || !t) return;
    const dx = t.clientX - from.x;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(t.clientY - from.y)) {
      swiped.current = Date.now();
      go(dx < 0 ? 1 : -1);
    }
  };
  // A tap on the card's right half goes on, on its left half back, as a
  // story does; a tap on a link or a button is that control's alone, and
  // one on a scrolling list is the reader's.
  const onTap = (e) => {
    // The click a browser may send after a swipe is the swipe's.
    if (Date.now() - swiped.current < 500) return;
    if (
      e.target?.closest?.(
        "a, button, input, label, select, textarea, [data-no-tap]",
      )
    )
      return;
    const now = e.target?.closest?.(".kit-recap__card");
    if (!now) return;
    const box = now.getBoundingClientRect();
    if (!box.width) return;
    go(e.clientX - box.left < box.width / 2 ? -1 : 1);
  };
  if (!narrow)
    return (
      <article className="kit-recap kit-recap--long" aria-label={title}>
        {cards.map((c) => (
          <section
            key={c.key}
            className="kit-recap__card"
            data-card={c.key}
            data-tone={c.tone ?? null}
          >
            {c.body}
          </section>
        ))}
      </article>
    );
  const card = cards[index];
  const cardClass = [
    "kit-recap__card",
    moved ? "kit-recap__card--now" : null,
    card.scroll || held ? "kit-recap__card--scroll" : null,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- a tap on the card is a shortcut: Back, Next and the arrow keys do the same
    <article
      className={
        held
          ? "kit-recap kit-recap--story kit-recap--held"
          : "kit-recap kit-recap--story"
      }
      aria-label={title}
      aria-roledescription="story"
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      onClick={onTap}
    >
      <ol className="kit-recap__progress" aria-hidden="true">
        {cards.map((c, i) => (
          <li
            key={c.key}
            className={i <= index ? "kit-recap__tick is-on" : "kit-recap__tick"}
          />
        ))}
      </ol>
      <p className="sr-only" aria-live="polite">
        Card {index + 1} of {cards.length}
      </p>
      <section
        key={card.key}
        className={cardClass}
        data-card={card.key}
        data-tone={card.tone ?? null}
        // A card taller than the screen scrolls, and a keyboard reaches it.
        tabIndex={card.scroll || held ? 0 : undefined}
      >
        {card.body}
        {held && index === cards.length - 1 ? <Disclaimer as="div" /> : null}
      </section>
      <nav className="kit-recap__nav" aria-label="Cards">
        <button
          type="button"
          className="btn btn--sm"
          onClick={() => go(-1)}
          disabled={index === 0}
        >
          Back
        </button>
        <span className="kit-recap__count">
          {index + 1} / {cards.length}
        </span>
        <button
          type="button"
          className="btn btn--sm btn--primary"
          onClick={() => go(1)}
          disabled={index === cards.length - 1}
        >
          Next
        </button>
      </nav>
    </article>
  );
}

/** A day with no weekday, "Mar 3": a date-only fact ("2026-03-03") is
 *  read as the calendar date it names, an instant on the reader's clock.
 *  The page is headed by its `year`, so a day in it never repeats it: a
 *  2026 recap read in 2027 still says "Mar 3". A day in any other year
 *  keeps its own. */
export function shortDay(whenDay, calendar, year) {
  return (at) => {
    if (!at) return "";
    const s = /^\d{4}-\d{2}-\d{2}$/.test(String(at))
      ? calendar(at)
      : whenDay(at);
    const d = s.replace(/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) /, "");
    return d.endsWith(` ${year}`) ? d.slice(0, -` ${year}`.length) : d;
  };
}

/** A card's eyebrow and its title, in the game's display face. */
export function Head({ kicker, children, big = false }) {
  return (
    <header className="kit-recap__head">
      {kicker ? <p className="kit-recap__kicker">{kicker}</p> : null}
      <h2
        className={
          big ? "kit-recap__title kit-recap__title--big" : "kit-recap__title"
        }
      >
        {children}
      </h2>
    </header>
  );
}
/** The card's one big number or phrase, its label under it. */
export function Hero({ value, label, phrase = false }) {
  return (
    <div className="kit-recap__hero">
      <p
        className={
          phrase ? "kit-recap__big kit-recap__big--phrase" : "kit-recap__big"
        }
      >
        {value}
      </p>
      {label ? <p className="kit-recap__hero-label">{label}</p> : null}
    </div>
  );
}
/** The card's date, said once at its foot. */
export function Foot({ at, day }) {
  return at ? <p className="kit-recap__since">Since {day(at)}</p> : null;
}
/** Supporting facts as tiles; the count sets the grid, so no tile is
 *  left alone on a row of its own. */
export function Figures({ children, big = false }) {
  const items = Children.toArray(children);
  if (!items.length) return null;
  return (
    <dl
      className={
        big
          ? "kit-recap__figures kit-recap__figures--big"
          : "kit-recap__figures"
      }
      data-count={items.length}
    >
      {items}
    </dl>
  );
}
/** One tile. `since` only when its date is not the card's. */
export function Figure({ value, label, since = null, day }) {
  return (
    <div className="kit-recap__figure">
      <dt>{label}</dt>
      <dd>
        <span className="kit-recap__value">{value}</span>
        {since ? (
          <span className="kit-recap__fsince">since {day(since)}</span>
        ) : null}
      </dd>
    </div>
  );
}

/** A mode group's colour, the mode chips' own (tokens --mode-*). */
function modeTone(mode) {
  if (mode === "ladder" || mode === "ranked" || mode === "war") return mode;
  if (mode === "event" || mode === "challenge" || mode === "tournament")
    return "tournament";
  return "other";
}

/** Every card the recap holds a fact for, in the page's order. Each is
 *  `{key, tone?, body}`; `tone` colours a mode's card. */
export function recapCards(recap, { own, day, share, publicView }) {
  const f = recap.facts ?? {};
  const who = recap.name ?? recap.tag;
  const say = (you, them) => (own ? you : them);
  const out = [];
  const names = new Map((recap.cards ?? []).map((c) => [c.id, c.name]));
  const card = (id, name = null) => ({
    id,
    name: names.get(id) ?? name ?? "Card",
  });
  // A tile's own date, only where it is not the card's.
  const other = (at, base) => (at && day(at) !== day(base) ? at : null);

  // The opener.
  out.push({
    key: "opener",
    body: (
      <>
        <Head kicker={String(recap.year)} big>
          {own ? (
            `Your ${recap.year} in Elixir`
          ) : (
            <>
              <TagText>{who}</TagText>’s {recap.year} in Elixir
            </>
          )}
        </Head>
        {f.since?.battles ? (
          <p className="kit-recap__lede">
            Since {day(f.since.battles)}:{" "}
            {say(
              "That’s when Elixir started recording your battles.",
              "That’s when Elixir started recording their battles.",
            )}
          </p>
        ) : null}
        {f.recorded_days > 0 ? (
          <Hero value={n(f.recorded_days)} label="days in the record" />
        ) : null}
        <RecapStatus recap={recap} />
      </>
    ),
  });

  // Activity.
  const a = f.activity;
  if (a?.battles)
    out.push({
      key: "activity",
      body: (
        <>
          <Head kicker="Activity">
            {say("You showed up.", `${who} showed up.`)}
          </Head>
          <Hero value={n(a.battles)} label="battles" />
          <Figures>
            {a.days_played ? (
              <Figure value={n(a.days_played)} label="Days played" day={day} />
            ) : null}
            {a.sessions ? (
              <Figure value={n(a.sessions)} label="Sessions" day={day} />
            ) : null}
            {a.wins?.count ? (
              <Figure
                value={n(a.wins.count)}
                label="Wins"
                since={other(a.wins.since, a.since)}
                day={day}
              />
            ) : null}
            {a.three_crown_wins?.count ? (
              <Figure
                value={n(a.three_crown_wins.count)}
                label="Three-crown wins"
                since={other(a.three_crown_wins.since, a.since)}
                day={day}
              />
            ) : null}
          </Figures>
          {a.biggest_session ? (
            <p className="kit-recap__note">
              Biggest session:{" "}
              {plural(a.biggest_session.battles, "battle", "battles")} on{" "}
              {day(a.biggest_session.started_at)}.
            </p>
          ) : null}
          {a.busiest_week ? (
            <p className="kit-recap__note">
              Busiest week:{" "}
              {plural(a.busiest_week.battles, "battle", "battles")}, the week of{" "}
              {day(a.busiest_week.week_start)}.
            </p>
          ) : null}
          <Foot at={a.since} day={day} />
        </>
      ),
    });

  // The modes: an overview, then one card per mode the recap holds.
  const m = f.modes ?? {};
  if (m.played?.length) {
    const most = Math.max(1, ...m.played.map((p) => p.battles ?? 0));
    out.push({
      key: "modes",
      body: (
        <>
          <Head kicker="Game modes">
            {say(
              "You played all over the game.",
              `${who} played all over the game.`,
            )}
          </Head>
          <Hero
            value={n(m.played.length)}
            label={m.played.length === 1 ? "game mode" : "game modes"}
          />
          <ul className="kit-recap__bars">
            {m.played.map((p) => (
              <li key={`${p.mode}:${p.name}`} data-tone={modeTone(p.mode)}>
                <span className="kit-recap__bar-name">{p.name}</span>
                <span className="kit-recap__count">
                  {p.battles
                    ? plural(p.battles, "battle", "battles")
                    : "played"}
                </span>
                {p.battles ? (
                  <svg
                    className="kit-recap__bar"
                    viewBox="0 0 100 6"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    <rect
                      width={Math.max(2, (100 * p.battles) / most)}
                      height="6"
                      rx="3"
                    />
                  </svg>
                ) : null}
              </li>
            ))}
          </ul>
          <Foot at={f.since?.battles} day={day} />
        </>
      ),
    });
  }
  const tr = m.trophy_road;
  if (tr && (tr.best_trophies > 0 || tr.battles > 0)) {
    const climbed =
      Number.isInteger(tr.start_trophies) && Number.isInteger(tr.end_trophies)
        ? tr.end_trophies - tr.start_trophies
        : null;
    out.push({
      key: "trophy_road",
      tone: "ladder",
      body: (
        <>
          <Head kicker="Trophy Road">
            {climbed > 0
              ? say(
                  `You climbed ${n(climbed)} trophies.`,
                  `${who} climbed ${n(climbed)} trophies.`,
                )
              : say("You played Trophy Road.", `${who} played Trophy Road.`)}
          </Head>
          {tr.best_trophies ? (
            <Hero value={n(tr.best_trophies)} label="best trophies" />
          ) : tr.battles > 0 ? (
            <Hero value={n(tr.battles)} label="Trophy Road battles" />
          ) : null}
          <Figures>
            {tr.best_trophies && tr.battles > 0 ? (
              <Figure value={n(tr.battles)} label="Battles" day={day} />
            ) : null}
            {climbed > 0 ? (
              <Figure
                value={`${n(tr.start_trophies)} to ${n(tr.end_trophies)}`}
                label="Trophies"
                since={other(tr.trophies_since, tr.since)}
                day={day}
              />
            ) : null}
          </Figures>
          {tr.arenas?.length ? (
            <p className="kit-recap__note">
              Reached {tr.arenas.map((x) => x.name ?? "a new Arena").join(", ")}
              .
            </p>
          ) : null}
          <Foot at={tr.since} day={day} />
        </>
      ),
    });
  }
  const cw = m.clan_wars;
  if (cw?.battles > 0)
    out.push({
      key: "clan_wars",
      tone: "war",
      body: (
        <>
          <Head kicker="Clan Wars">
            {say("You went to war.", `${who} went to war.`)}
          </Head>
          <Hero value={n(cw.battles)} label="war battles" />
          <Figures>
            {cw.duels ? (
              <Figure value={n(cw.duels)} label="Duels" day={day} />
            ) : null}
            {cw.colosseum_duels ? (
              <Figure
                value={n(cw.colosseum_duels)}
                label="Colosseum duels"
                day={day}
              />
            ) : null}
            {cw.weeks?.played > 0 ? (
              <Figure
                value={n(cw.weeks.played)}
                label="War weeks"
                since={other(cw.weeks.since, cw.since)}
                day={day}
              />
            ) : null}
            {cw.weeks?.decks_used ? (
              <Figure
                value={n(cw.weeks.decks_used)}
                label="Decks used"
                day={day}
              />
            ) : null}
          </Figures>
          <Foot at={cw.since} day={day} />
        </>
      ),
    });
  const pol = m.path_of_legends;
  if (pol?.seasons?.length)
    out.push({
      key: "path_of_legends",
      tone: "ranked",
      body: (
        <>
          <Head kicker="Path of Legends">
            {say(
              "You took on Path of Legends.",
              `${who} took on Path of Legends.`,
            )}
          </Head>
          {pol.best_league_name ? (
            <Hero
              value={pol.best_league_name}
              label="best league reached"
              phrase
            />
          ) : null}
          <ul className="kit-recap__list">
            {pol.seasons.map((s) => (
              <li key={s.season_month}>
                <span>{monthName(s.season_month)}</span>
                <span className="kit-recap__count">{s.league_name}</span>
              </li>
            ))}
          </ul>
        </>
      ),
    });
  for (const side of m.side_modes ?? [])
    out.push({
      key: `side:${side.mode}`,
      tone: "tournament",
      body: (
        <>
          <Head kicker={side.name}>
            {say(`You played ${side.name}.`, `${who} played ${side.name}.`)}
          </Head>
          <Hero value={n(side.best_trophies)} label="best trophies" />
          <Foot at={side.since} day={day} />
        </>
      ),
    });

  // Badges: the case (no ranking badge), the new ones, Mastery.
  const b = f.badges;
  const art = new Map(
    (recap.badge_art ?? []).map((x) => [`${x.name}|${x.level}`, x.art]),
  );
  const shownCase = (b?.case ?? []).filter((x) => !UNTOLD_BADGES.has(x.name));
  const topMastery = b?.mastery?.top?.[0] ?? null;
  const masteryCard = topMastery
    ? (recap.mastery_cards ?? []).find((x) => x.badge === topMastery.name)
    : null;
  const masteryName = topMastery ? badgeLabel(topMastery.name) : null;
  if (shownCase.length || b?.new?.badges?.length || b?.mastery)
    out.push({
      key: "badges",
      body: (
        <>
          <Head kicker="Badges">
            {say("Your badge case.", `${who}’s badge case.`)}
          </Head>
          {b?.new?.badges?.length ? (
            <Hero
              value={n(b.new.badges.length)}
              label={b.new.badges.length === 1 ? "new badge" : "new badges"}
            />
          ) : b?.mastery?.count > 0 ? (
            <Hero value={n(b.mastery.count)} label="Mastery badges" />
          ) : null}
          {shownCase.length ? (
            <ul className="kit-recap__badges">
              {shownCase.map((x) => (
                <li key={x.name}>
                  <Badge
                    src={art.get(`${x.name}|${x.level}`)}
                    label={badgeLabel(x.name)}
                  />
                </li>
              ))}
            </ul>
          ) : null}
          {masteryName ? (
            <div className="kit-recap__mastery">
              {masteryCard ? (
                <CardArt
                  card={card(
                    masteryCard.card_id,
                    masteryName.replace(/ Mastery$/, ""),
                  )}
                  size={56}
                  showLevel={false}
                  showForm={false}
                />
              ) : null}
              <p className="kit-recap__note">
                {b.mastery?.count > 0 && b?.new?.badges?.length
                  ? `${plural(b.mastery.count, "Mastery badge", "Mastery badges")}. `
                  : ""}
                Top: {masteryName}
                {topMastery.level ? `, level ${n(topMastery.level)}` : ""}.
              </p>
            </div>
          ) : null}
          <Foot at={b?.new?.since} day={day} />
        </>
      ),
    });

  // Cards.
  const c = f.cards;
  const cardsBase =
    c?.leveled?.since ??
    c?.unlocked?.since ??
    c?.maxed?.since ??
    c?.collection_level?.since ??
    null;
  if (c)
    out.push({
      key: "cards",
      body: (
        <>
          <Head kicker="Cards">
            {c.deck
              ? say(
                  "The deck you kept coming back to.",
                  `The deck ${who} kept coming back to.`,
                )
              : say("Your cards.", `${who}’s cards.`)}
          </Head>
          {c.deck ? (
            <>
              <Hero
                value={c.deck.archetype_label ?? n(c.deck.battles)}
                label={`${plural(c.deck.battles, "battle", "battles")} of ${n(
                  c.deck.mode_battles,
                )} in ${c.deck.mode_name}`}
                phrase={Boolean(c.deck.archetype_label)}
              />
              <DeckGrid
                cards={c.deck.card_ids.map((id) => card(id))}
                size={64}
                showLevel={false}
                showForm={false}
                label="Most-played deck"
              />
            </>
          ) : c.most_played?.length ? (
            <ul className="kit-recap__cards" aria-label="Most-played cards">
              {c.most_played.map((x) => (
                <li key={x.card_id}>
                  <CardArt
                    card={card(x.card_id)}
                    size={56}
                    showLevel={false}
                    showForm={false}
                  />
                  <span className="kit-recap__count">
                    {plural(x.games, "game", "games")}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <Figures>
            {c.leveled?.count > 0 ? (
              <Figure
                value={n(c.leveled.count)}
                label="Cards levelled"
                since={other(c.leveled.since, cardsBase)}
                day={day}
              />
            ) : null}
            {c.unlocked?.count > 0 ? (
              <Figure
                value={n(c.unlocked.count)}
                label="Cards unlocked"
                since={other(c.unlocked.since, cardsBase)}
                day={day}
              />
            ) : null}
            {c.maxed?.count > 0 ? (
              <Figure
                value={n(c.maxed.count)}
                label="Cards maxed"
                since={other(c.maxed.since, cardsBase)}
                day={day}
              />
            ) : null}
            {c.collection_level?.to > c.collection_level?.from ? (
              <Figure
                value={`${n(c.collection_level.from)} to ${n(c.collection_level.to)}`}
                label="Collection Level"
                since={other(c.collection_level.since, cardsBase)}
                day={day}
              />
            ) : null}
          </Figures>
          <Foot at={cardsBase} day={day} />
        </>
      ),
    });

  // Giving.
  const g = f.giving;
  if (g?.donated)
    out.push({
      key: "giving",
      body: (
        <>
          <Head kicker="Giving">
            {say("You gave a lot away.", `${who} gave a lot away.`)}
          </Head>
          <Hero value={n(g.donated)} label="cards donated to clanmates" />
          {Number.isInteger(g.from) && Number.isInteger(g.to) ? (
            <p className="kit-recap__note">
              Lifetime donations went from {n(g.from)} to {n(g.to)}.
            </p>
          ) : null}
          <Foot at={g.since} day={day} />
        </>
      ),
    });

  // The summary, with Share.
  const heads = recapHeadlines(f);
  const deckIds = (
    c?.deck?.card_ids ?? (c?.most_played ?? []).map((x) => x.card_id)
  ).slice(0, 8);
  out.push({
    key: "summary",
    body: (
      <>
        <Head kicker={String(recap.year)} big>
          {say(`That’s your ${recap.year}`, `That’s ${who}’s ${recap.year}`)}
        </Head>
        <Figures big>
          {heads.map((h) => (
            <Figure key={h.key} value={h.value} label={h.label} day={day} />
          ))}
        </Figures>
        {deckIds.length ? (
          <ul className="kit-recap__deck8" aria-label="Top deck">
            {deckIds.map((id) => (
              <li key={id}>
                <CardArt
                  card={card(id)}
                  size="fill"
                  showLevel={false}
                  showForm={false}
                />
              </li>
            ))}
          </ul>
        ) : null}
        <Foot at={f.since?.battles} day={day} />
        {share ? (
          <div className="kit-recap__share">
            <RecapShare tag={recap.tag} year={recap.year} />
            <p className="kit-tiny">
              The link shows this year with {say("your", "the player’s")} game
              name. Nothing else about {say("you", "them")}. It carries no
              invite code.
            </p>
          </div>
        ) : null}
        {!publicView ? (
          <Link to={playerHref(recap.tag)} className="btn btn--sm btn--quiet">
            Back to the player’s page
          </Link>
        ) : null}
      </>
    ),
  });
  return out;
}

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
export const monthName = (ym) => {
  const [y, mo] = String(ym).split("-");
  return MONTHS[Number(mo) - 1] ? `${MONTHS[Number(mo) - 1]} ${y}` : ym;
};

/** A badge's own art, unaltered, named for a screen reader; its name in
 *  words only when the mirror has no file for it. */
function Badge({ src, label }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="kit-recap__badge">
      {src && !failed ? (
        <img
          src={src}
          alt={label}
          title={label}
          loading="lazy"
          onError={() => setFailed(true)}
        />
      ) : (
        <span>{label}</span>
      )}
    </span>
  );
}
