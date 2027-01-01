import {
  DeckGrid,
  DeckGridWait,
  Disclosure,
  Empty,
  FeedbackSheet,
  Icon,
  Link,
  Panel,
  useClock,
  useInitialTime,
} from "@elixir-mcp/ui";
import { FEEDBACK_CATEGORIES } from "@elixir-mcp/contracts";
import { useState } from "react";
import {
  OTHER,
  clockTime,
  floorNote,
  fmt,
  fourthTile,
  modeLabel,
  modeWords,
  pct,
  playerName,
  readModes,
  seasonHead,
  signed,
  weekRows,
} from "./stats.js";
import {
  chipCalendar,
  seasonCalendar,
  spanLabel,
  weekdayOf,
} from "./stats-days.js";
import { gapLine, formNames } from "./stats-decks.js";
import { api } from "../api.js";
import { SETTINGS } from "../lib/settings.js";
import { useBattleSweep, useToolRead, useToolReads } from "../lib/queries.js";
import { DeckForm, SeasonForm, WeekForm } from "./Form.jsx";
import { YoungRecord } from "./YoungRecord.jsx";
import {
  Loading,
  PanelNote,
  ReadError,
  Record,
  Tile,
  useSeasonEdge,
} from "./common.jsx";
import { useWhose } from "./whose.js";

/** The season tab: one chip's season so far, as battles_performance reads it,
 *  its days on the account's calendar, week by week, and its deck played most.
 *  Every number is one the tools returned; the page adds no rate, pace or
 *  verdict. Other holds two games, so it is two panels and nothing else. */
export function Season(ctx) {
  const { player, mode, modeReady, season, summary, search } = ctx;
  const whose = useWhose();
  const args = { player_tag: player.player_tag, season: season.arg };
  const reads = useToolReads(
    "battles_performance",
    readModes(mode).map((m) => ({ ...args, mode: m })),
    { enabled: modeReady },
  );
  return (
    <>
      {!modeReady || reads.some((r) => r.isPending) ? (
        <Loading what="the season" />
      ) : reads.some((r) => r.isError) ? (
        <ReadError query={reads.find((r) => r.isError)} what="this season" />
      ) : mode === OTHER.key ? (
        <OtherSeason season={season} reads={reads} />
      ) : (
        <OneMode {...ctx} body={reads[0].data} args={args} />
      )}
      {whose.own ? <YoungRecord player={player} summary={summary} /> : null}
      <SeasonExtras player={player} search={search} />
    </>
  );
}

const inSeason = (season, name) =>
  season.current ? "this season" : `in ${name ?? season.name}`;

function OneMode({
  player,
  mode,
  modeReady,
  season,
  seasons,
  summary,
  body,
  args,
  hrefFor,
}) {
  const w = body.window ?? {};
  const played = Number(w.battles ?? 0) > 0;
  const head = seasonHead(body.applied);
  const { when } = useClock();
  return (
    <>
      {played ? (
        <Summary mode={mode} season={season} body={body} head={head} />
      ) : (
        <Empty
          title={`No ${modeLabel(mode)} battles ${inSeason(season, head.name)}`}
          titleAs="h2"
        >
          {season.current
            ? `Elixir has recorded none in this mode since the season began${head.startsAt ? ` on ${when(head.startsAt)}` : ""}. Each mode is counted separately, so try another one.`
            : `Elixir recorded none in this mode in ${head.name}.`}
        </Empty>
      )}
      <Calendar
        player={player}
        mode={mode}
        season={season}
        modeReady={modeReady}
      />
      {played ? (
        <>
          <WeekByWeek mode={mode} args={args} running={season.current} />
          {season.current ? <WeekForm player={player} mode={mode} /> : null}
          <SeasonForm
            player={player}
            mode={mode}
            season={season}
            seasons={seasons}
            body={body}
            summary={summary}
          />
          <DeckForm player={player} mode={mode} season={season} />
          <TopDeck mode={mode} args={args} hrefFor={hrefFor} />
        </>
      ) : null}
    </>
  );
}

/** The chip's season in four tiles. The first says what it counts from, and
 *  from when the record begins when that is later than the season. */
function Summary({ mode, season, body, head }) {
  const { when } = useClock();
  const whose = useWhose();
  const w = body.window ?? {};
  const fourth = fourthTile(mode, w, body.trophy_floor);
  const observed = body.meta?.source_polls?.player_battlelog?.observed_at;
  const from = w.from ?? head.startsAt;
  const begins =
    body.meta?.recorded_since &&
    head.startsAt &&
    Date.parse(body.meta.recorded_since) > Date.parse(head.startsAt);
  const note = floorNote(
    mode === "ladder" ? body.trophy_floor : null,
    inSeason(season, head.name),
  );
  const { zone } = useClock();
  return (
    <Panel
      title={
        season.current
          ? `${modeLabel(mode)} this season`
          : `${modeLabel(mode)} in ${head.name}`
      }
      action={
        mode === "casual" ? (
          <span className="stats-aside">
            2v2, friendly and clanmate battles
          </span>
        ) : observed && season.current ? (
          <span className="stats-aside">As of {clockTime(observed, zone)}</span>
        ) : null
      }
    >
      <div className="stats-tiles">
        <Tile
          label="Battles"
          sub={
            !season.current ? (
              `in ${head.name}`
            ) : from ? (
              // On a phone's narrow tile the line parts only at the
              // comma, never leaving "since" or a lone "am" behind.
              <>
                <SinceWhen
                  text={when(begins ? body.meta.recorded_since : from)}
                />
                {begins ? `, when ${whose.your} record begins` : ""}
              </>
            ) : null
          }
        >
          {fmt(w.battles)}
        </Tile>
        <Tile label="Record">
          <Record wins={w.wins} losses={w.losses} draws={w.draws} />
        </Tile>
        <Tile label="Won">{pct(w.win_rate)}</Tile>
        {fourth ? (
          <Tile
            label={fourth.label}
            small
            sub={
              fourth.label === "Trophy range" && w.net_trophies != null
                ? `net ${signed(w.net_trophies)}`
                : null
            }
          >
            {fourth.value}
          </Tile>
        ) : null}
      </div>
      <PanelNote>{note}</PanelNote>
    </Panel>
  );
}

/** Other: Challenge and Tournament, a panel each, and never one number. */
function OtherSeason({ season, reads }) {
  const name = seasonHead(reads[0].data?.applied).name;
  const groups = readModes(OTHER.key)
    .map((key, i) => ({ key, read: reads[i] }))
    .filter(({ read }) => Number(read.data?.window?.battles ?? 0) > 0);
  if (!groups.length)
    return (
      <Empty
        title={`No Challenge or Tournament battles ${inSeason(season, name)}`}
        titleAs="h2"
      >
        {season.current
          ? "Elixir has recorded none in this mode since the season began."
          : `Elixir recorded none in this mode in ${name}.`}
      </Empty>
    );
  return groups.map(({ key, read }, i) => {
    const w = read.data.window;
    const crowns = fourthTile(key, w, null);
    return (
      <Panel
        key={key}
        title={`${modeLabel(key)} ${inSeason(season, name)}`}
        action={
          i === 0 ? (
            <span className="stats-aside">
              Other holds Challenge and Tournament, never pooled
            </span>
          ) : null
        }
      >
        <div className="stats-tiles">
          <Tile label="Battles">{fmt(w.battles)}</Tile>
          <Tile label="Record">
            <Record wins={w.wins} losses={w.losses} draws={w.draws} />
          </Tile>
          {crowns ? <Tile label="Crowns">{crowns.value}</Tile> : null}
        </div>
        {i > 0 ? (
          <PanelNote>
            A Tournament is not a Challenge, so the two are never added up. A
            second read, its own panel.
          </PanelNote>
        ) : null}
      </Panel>
    );
  });
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** The key lists only what this calendar draws, so nothing stands unexplained. */
const KEY = [
  ["l2", "Battles in this mode. Darker is more."],
  ["other", "None recorded in this mode, some in others."],
  ["quiet", "No battles: the whole day was read."],
  ["part", "Partly read. Unknown."],
  ["unk", "Unknown. No read covers this day."],
  ["unread", "Not read: past the newest 480 battles."],
  ["fut", "To come."],
];

/**
 * Days played: the season on the account's calendar, in this chip's mode. One
 * no-mode sweep draws every chip's calendar, and each mode keeps its own count:
 * another mode's battles show as a count on their day, never pooled into this
 * one. A day is "No battles" only when a whole-day read proves it.
 */
const PHONE_DAYS = 7;

function Calendar({ player, mode, season, modeReady }) {
  const [everyDay, setEveryDay] = useState(false);
  const { zone } = useClock();
  const edge = useSeasonEdge();
  const [now] = useInitialTime();
  const coverage = useToolRead("elixir_coverage", {
    player_tag: player.player_tag,
  });
  const sweep = useBattleSweep(
    {
      player_tag: player.player_tag,
      season: season.arg,
      verbosity: "compact",
      limit: 40,
    },
    { enabled: modeReady },
  );
  const applied = sweep.data?.first?.applied?.window?.season ?? null;
  if (sweep.isPending)
    return (
      <Panel title="Days played">
        <div className="panel__body">
          <Loading what="the season's days" />
        </div>
      </Panel>
    );
  if (sweep.isError)
    return (
      <Panel title="Days played">
        <div className="panel__body">
          <ReadError query={sweep} what="the season's days" />
        </div>
      </Panel>
    );
  if (!applied?.starts_at) return null;
  const battles = sweep.data?.battles ?? [];
  const capped = Boolean(sweep.data?.capped);
  const cal = chipCalendar(
    seasonCalendar({
      battles,
      startsAt: applied.starts_at,
      endsAt: applied.ends_at,
      now,
      zone,
      readFrom: capped ? (battles.at(-1)?.battle_time ?? null) : null,
      observationIntervals: coverage.data?.observation_intervals ?? [],
    }),
    readModes(mode),
    { coverageFailed: coverage.isError },
  );
  const name = applied.war != null ? `Season ${applied.war}` : season.name;
  const shown = new Set(cal.days.map((d) => d.cls));
  const firstRead = cal.days.find((d) => d.state !== "unread");
  const toCome = cal.days.filter((d) => d.cls === "fut" && !d.today).length;
  // A phone lists the newest week and opens the rest on a tap
  // (2026-11-16): the whole season is a long scroll on a small screen.
  const past = cal.days.filter((d) => d.cls !== "fut" || d.today);
  const older = new Set(
    everyDay ? [] : past.slice(0, -PHONE_DAYS).map((d) => d.ymd),
  );
  const hidden = past.length - PHONE_DAYS;
  return (
    <>
      {capped ? (
        <div className="callout callout--info" role="status">
          <Icon name="info" size={17} />
          <span>
            This page reads the newest {fmt(battles.length)} of{" "}
            {fmt(sweep.data.total)} battles in {name}, so the days before{" "}
            {firstRead?.label} are marked not read rather than drawn empty. Any
            battles already read stay visible.
          </span>
        </div>
      ) : null}
      {coverage.isError ? (
        <div className="callout callout--info" role="status">
          <Icon name="info" size={17} />
          <span>
            Coverage could not be checked, so a day without a recorded battle
            shows as unknown.
          </span>
        </div>
      ) : null}
      <Panel
        title="Days played"
        action={
          <span className="stats-aside">
            {fmt(cal.played)} {cal.played === 1 ? "day" : "days"} with recorded
            battles, of {fmt(cal.of)}
            {season.current ? " so far" : ""}
          </span>
        }
      >
        <ol className="stats-cal" aria-label={`${modeWords(mode)} by day`}>
          {WEEKDAYS.map((w) => (
            <li key={w} className="stats-cal__wd" aria-hidden="true">
              {w}
            </li>
          ))}
          {Array.from({ length: cal.lead }, (_, i) => (
            <li
              key={`lead${i}`}
              className="stats-cal__lead"
              aria-hidden="true"
            />
          ))}
          {cal.days.map((d) => (
            <li
              key={d.ymd}
              className={`stats-day stats-day--${d.cls}${d.today ? " stats-day--today" : ""}${older.has(d.ymd) ? " stats-day--older" : ""}`}
              aria-current={d.today ? "date" : undefined}
            >
              <span className="stats-day__n">
                <span className="stats-day__wd">{weekdayOf(d.ymd)} </span>
                {d.label}
              </span>
              {d.text ? <span>{d.text}</span> : null}
            </li>
          ))}
        </ol>
        {hidden > 0 ? (
          <div className="stats-cal__more">
            <button
              type="button"
              className="btn btn--sm btn--quiet"
              aria-expanded={everyDay}
              onClick={() => setEveryDay((v) => !v)}
            >
              {everyDay
                ? `Show the last ${PHONE_DAYS} days`
                : `Show all ${fmt(past.length)} days`}
            </button>
          </div>
        ) : null}
        {toCome ? (
          <p className="stats-cal__ahead">
            {fmt(toCome)} {toCome === 1 ? "day" : "days"} to come. The season
            ends {edge(applied.ends_at)}.
          </p>
        ) : null}
        <ul className="stats-legend">
          {KEY.filter(([cls]) =>
            cls === "l2" ? cal.played > 0 : shown.has(cls),
          ).map(([cls, words]) => (
            <li key={cls} className={`stats-legend__${cls}`}>
              <span
                className={`stats-swatch stats-day--${cls}`}
                aria-hidden="true"
              />
              {words}
            </li>
          ))}
        </ul>
        <PanelNote
          more={
            cal.gap
              ? `Longest stretch with no battles in this mode, all days fully read: ${fmt(cal.gap.length)} ${cal.gap.length === 1 ? "day" : "days"}, ${spanLabel(cal.gap)}.`
              : ""
          }
        >
          {mode === "ladder"
            ? `${name} ${season.current ? "runs" : "ran"} ${edge(applied.starts_at)} to ${edge(applied.ends_at)}. Battles after midnight count on the next day.`
            : "The key is the same in every mode. Battles in other modes show as a count and aren't added to this one."}
        </PanelNote>
      </Panel>
    </>
  );
}

/** Newest week first, each a record and a bar of its wins and losses. */
function WeekByWeek({ mode, args, running }) {
  const trophies = mode === "ladder" || mode === "ranked";
  const weeks = useToolRead("battles_performance", {
    ...args,
    mode,
    group_by: "week",
  });
  const rows = weeks.data
    ? weekRows(weeks.data.weekly, { net: trophies, running })
    : [];
  return (
    <Panel title="Week by week">
      {weeks.isPending ? (
        <div className="panel__body">
          <Loading what="the weeks" />
        </div>
      ) : weeks.isError ? (
        <div className="panel__body">
          <ReadError query={weeks} what="the weeks" />
        </div>
      ) : (
        <ol className="stats-wks">
          {rows.map((r) => (
            <li key={r.key} className="stats-wk">
              <span className="stats-wk__label">{r.label}</span>
              <svg
                className="stats-bar"
                width="100%"
                height="8"
                aria-hidden="true"
              >
                <rect
                  className="stats-bar__w"
                  width={`${r.winShare}%`}
                  height="8"
                />
                <rect
                  className="stats-bar__l"
                  x={`${r.winShare}%`}
                  width={`${100 - r.winShare}%`}
                  height="8"
                />
              </svg>
              <span className="stats-wk__note">{r.note}</span>
            </li>
          ))}
        </ol>
      )}
      <PanelNote>
        {`${trophies ? "Signed numbers are net trophies. " : ""}Partial weeks compare by win rate, never by count.${
          mode === "war"
            ? " Calendar weeks do not line up with race weeks."
            : ""
        }`}
      </PanelNote>
    </Panel>
  );
}

/** The most battles in this chip's mode and this season: the Decks tab's own
 *  read, so moving between the two reads it once. */
function TopDeck({ mode, args, hrefFor }) {
  const { when } = useClock();
  const whose = useWhose();
  const base = { ...args, mode };
  const list = useToolRead("battles_decks", { ...base, limit: 100 });
  const top = list.data?.decks?.[0] ?? null;
  const detail = useToolRead(
    "battles_decks",
    { ...base, deck_hash: top?.deck_hash },
    { enabled: Boolean(top) },
  );
  if (list.isPending || list.isError || !top) return null;
  const full =
    detail.data?.decks?.find((r) => r.deck_hash === top.deck_hash) ?? null;
  const name = top.archetype_label ?? "Unnamed deck";
  const forms = formNames(full ?? top);
  const line = [
    full?.archetype?.average_elixir != null
      ? `${Number(full.archetype.average_elixir).toFixed(2)} average elixir.`
      : null,
    top.tower_troop_name ? `${top.tower_troop_name}.` : null,
    `${fmt(top.wins)}–${fmt(top.losses)}${top.win_rate != null ? `, ${pct(top.win_rate)} won` : ""}.`,
    (() => {
      const gap = gapLine(top.mean_level_gap, whose.own);
      return gap ? `${gap[0].toUpperCase()}${gap.slice(1)}.` : null;
    })(),
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <Panel
      title="Most played deck"
      action={
        <Link to={hrefFor({ slug: "decks" })}>
          Every deck {whose.you} played <Icon name="chevron-right" size={14} />
        </Link>
      }
    >
      <div className="panel__body stats-top">
        <p className="stats-top__name">{name}</p>
        <p className="stats-top__sub">
          {fmt(top.battles)} {top.battles === 1 ? "battle" : "battles"}
          {top.last_used ? `, last played ${when(top.last_used)}` : ""}
          {forms ? ` · ${forms}` : ""}
        </p>
        {full?.cards?.length ? (
          <DeckGrid
            cards={full.cards}
            size={52}
            columns={8}
            showLevel={false}
            label={`Cards in ${name}`}
          />
        ) : detail.isPending ? (
          <DeckGridWait columns={8} label={`the cards in ${name}`} />
        ) : (
          <p className="stats-top__sub">{top.card_names}</p>
        )}
        <p className="stats-top__line">{line}</p>
      </div>
    </Panel>
  );
}

/** What the record is, and feedback about Stats, at the foot of Season. */
function SeasonExtras({ player, search }) {
  const [feedback, setFeedback] = useState(false);
  return (
    <>
      <Disclosure title="About this record">
        <p className="m-0 text-body-sm text-ink-body">
          Each mode is counted separately, and Stats doesn&rsquo;t rate players.
          It uses the battles Elixir has recorded. If some are missing, it says
          so next to the numbers they affect.
        </p>
      </Disclosure>
      <div>
        <button
          type="button"
          className="btn btn--sm btn--quiet"
          onClick={() => setFeedback(true)}
        >
          Send feedback about Stats
        </button>
      </div>
      {feedback ? (
        <FeedbackSheet
          area="ladder"
          categories={FEEDBACK_CATEGORIES}
          about={`About Stats, ${playerName(player)}'s season. Your note includes the page you're on.`}
          refs={[{ kind: "player", ref: player.player_tag }]}
          context={{
            page: "season",
            ...(search.mode ? { mode: search.mode } : {}),
            ...(search.season != null ? { season: String(search.season) } : {}),
          }}
          send={api.sendFeedback}
          onClose={() => setFeedback(false)}
          itemHref={(id) => `${SETTINGS}/feedback/${id}`}
          historyHref={`${SETTINGS}/feedback`}
        />
      ) : null}
    </>
  );
}

export function SinceWhen({ text }) {
  const cut = text.lastIndexOf(", ");
  if (cut < 0) return <span className="stats-when">since {text}</span>;
  return (
    <>
      <span className="stats-when">since {text.slice(0, cut + 1)}</span>{" "}
      <span className="stats-when">{text.slice(cut + 2)}</span>
    </>
  );
}
