import { test, expect, vi, afterEach } from "vitest";
import {
  screen,
  cleanup,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import {
  ClanYearView,
  LINE_GROUPS,
  clanRecapFromShared,
  lineWords,
} from "../src/home/ClanYearRecap.jsx";
import { SharedItem } from "../src/views/SharedItem.jsx";
import {
  JoinOffer,
  LeaderShare,
  whichOneHref,
} from "../src/home/ClanYearRecap.jsx";
import { api } from "../src/api.js";
import { manageApi } from "../src/clan/api.js";
import {
  CLAN_RECAP,
  SHARED_CLAN_RECAP,
  YOUNG_CLAN_RECAP,
} from "../e2e/clan-year-recap-fixture.ts";
import { renderWithProviders } from "./helpers.jsx";

const cardsShown = (container) =>
  [...container.querySelectorAll("[data-card]")].map((n) => n.dataset.card);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("a clan's full year draws every card, in order, as one long page", () => {
  const { container } = renderWithProviders(
    <ClanYearView recap={CLAN_RECAP} share />,
  );
  expect(cardsShown(container)).toEqual([
    "opener",
    "war",
    "growth",
    "months",
    "everyone",
    "roster",
    "war-cards",
    "awards",
    "your-part",
    "summary",
  ]);
  expect(
    screen.getByRole("heading", { name: "Example Clan’s 2026" }),
  ).toBeTruthy();
  expect(screen.getByText("A line for all 50 of you.")).toBeTruthy();
  expect(screen.getByText("Your part · only you see this")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Share" })).toBeTruthy();
  // Facts only: no member is ranked or compared, and nobody who left is
  // named.
  expect(container.textContent).not.toMatch(
    /\b(best player|top player|rank|ranked|MVP|first is|last is)\b/i,
  );
  expect(container.textContent).toMatch(/6 players moved on/);
});

test("the everyone card: every member once, the reader's own line first, A to Z in a group", () => {
  const { container } = renderWithProviders(
    <ClanYearView recap={CLAN_RECAP} />,
  );
  const card = container.querySelector('[data-card="everyone"]');
  const mine = within(card).getByRole("list", { name: "Your line" });
  expect(mine.textContent).toMatch(/Ada · you/);
  expect(mine.textContent).toMatch(/Played every war week since joining/);
  // Each group A to Z by name.
  for (const section of card.querySelectorAll("section")) {
    const names = [...section.querySelectorAll(".kit-recap__who b")].map(
      (b) => b.textContent,
    );
    expect(names).toEqual(
      [...names].sort((a, b) =>
        a.localeCompare(b, "en", { sensitivity: "base" }),
      ),
    );
  }
  const listed = card.querySelectorAll(".kit-recap__groups li");
  expect(listed.length).toBe(50);
  // A chip shows one group.
  fireEvent.click(within(card).getByRole("button", { name: /Big givers/ }));
  expect(card.querySelectorAll(".kit-recap__groups section").length).toBe(1);
  expect(card.querySelector(".kit-recap__group").textContent).toBe(
    "Big givers",
  );
});

test("every rung has words, and none of them compares", () => {
  const day = (d) => d;
  for (const line of CLAN_RECAP.facts.lines) {
    const words = lineWords(line, "Example Clan", day);
    expect(words).toBeTruthy();
    expect(words).not.toMatch(/most|best|top|more than|than/i);
  }
  expect(new Set(LINE_GROUPS.map(([k]) => k)).size).toBe(LINE_GROUPS.length);
});

test("a young clan shows only its war weeks, and says since when", () => {
  const { container } = renderWithProviders(
    <ClanYearView recap={YOUNG_CLAN_RECAP} />,
  );
  expect(cardsShown(container)).toEqual(["opener", "war", "summary"]);
  expect(container.textContent).toMatch(/Oct 12/);
  expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
});

test("a phone: the long card scrolls in place, and a tap on its list does not move on", () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  const { container } = renderWithProviders(
    <ClanYearView recap={CLAN_RECAP} />,
  );
  const next = screen.getByRole("button", { name: "Next" });
  for (let i = 0; i < 4; i += 1) fireEvent.click(next);
  expect(cardsShown(container)).toEqual(["everyone"]);
  const card = container.querySelector('[data-card="everyone"]');
  expect(card.className).toMatch(/kit-recap__card--scroll/);
  expect(card.getAttribute("tabindex")).toBe("0");
  fireEvent.click(card.querySelector(".kit-recap__groups li"));
  expect(cardsShown(container)).toEqual(["everyone"]);
});

test("the shared link draws the clan's year, no one's own part and no app links", () => {
  const { container } = renderWithProviders(
    <SharedItem read={SHARED_CLAN_RECAP} me={{ authenticated: false }} />,
  );
  expect(
    screen.getByRole("heading", { name: "Example Clan’s 2026" }),
  ).toBeTruthy();
  expect(cardsShown(container)).not.toContain("your-part");
  expect(container.textContent).not.toMatch(/· you/);
  expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
  expect(container.querySelector(".kit-recap a[href^='/clan']")).toBeNull();
  expect(clanRecapFromShared(SHARED_CLAN_RECAP.item).clan_tag).toBe(
    "#0QC8RCGY",
  );
});

/** A "0" said as a count: not a date, a tag or part of a bigger number. */
const ZERO = /(^|[^\w#,.])0(?![\w,.])/;

test("never a zero or a loss: a lean year leaves out what it did not do", () => {
  const f = CLAN_RECAP.facts;
  const lean = {
    ...CLAN_RECAP,
    facts: {
      ...f,
      war: {
        ...f.war,
        first_places: 0,
        colosseum_first_places: 0,
        strip: f.war.strip.map((w) => ({ ...w, place: 2 })),
        trophies: { from: 3100, to: 2400 },
      },
      growth: {
        ...f.growth,
        members: { from: 40, to: 32 },
        score: { from: 63500, to: 51000, best: 63500, best_day: "2026-04-01" },
      },
      months: f.months.map((m) => ({ ...m, first_places: 0 })),
      roster: {
        joined: { count: 0, players: [] },
        promotions: [],
        moved_on: 3,
      },
    },
    your_part: {
      ...CLAN_RECAP.your_part,
      war_weeks: 0,
      war_decks: 0,
      donated: 0,
      weeks_in_clan: 3,
    },
  };
  const { container } = renderWithProviders(<ClanYearView recap={lean} />);
  const text = container.textContent;
  expect(cardsShown(container)).not.toContain("roster");
  expect(text).not.toMatch(ZERO);
  expect(text).not.toMatch(/ won\b/);
  expect(text).not.toMatch(/in first place/);
  expect(text).not.toMatch(/3,100 to 2,400|40 to 32|up from 63,500/);
  const war = container.querySelector('[data-card="war"]');
  expect(war.textContent).toMatch(/30war weeks/);
  expect(war.textContent).toMatch(/Colosseum weeks5(?!\d)/);
  const mine = container.querySelector('[data-card="your-part"]');
  expect(mine.querySelectorAll(".kit-recap__figure").length).toBe(1);
});

test("the war weeks strip: the war colour, a Colosseum the accent, first place filled", () => {
  const { container } = renderWithProviders(
    <ClanYearView recap={CLAN_RECAP} />,
  );
  const weeks = [...container.querySelectorAll(".kit-recap__weeks li")];
  const strip = CLAN_RECAP.facts.war.strip;
  weeks.forEach((li, i) => {
    expect(li.classList.contains("is-colosseum")).toBe(
      Boolean(strip[i].colosseum),
    );
    expect(li.classList.contains("is-first")).toBe(strip[i].place === 1);
  });
  expect(container.textContent).toMatch(
    /pink is a River Race week, lavender a Colosseum/,
  );
  expect(container.textContent).not.toMatch(/Gold/);
});

test("the clan's opener: Updates nightly until January 1, then Final", () => {
  const { container, unmount } = renderWithProviders(
    <ClanYearView recap={CLAN_RECAP} />,
  );
  const opener = () =>
    container.querySelector('[data-card="opener"] .kit-recap__status');
  expect(opener().textContent).toMatch(/Updates nightly until January 1/);
  unmount();
  const frozen = renderWithProviders(
    <ClanYearView
      recap={{ ...CLAN_RECAP, frozen_at: "2027-01-01T10:00:00.000Z" }}
    />,
  );
  expect(
    frozen.container.querySelector('[data-card="opener"] .kit-recap__status')
      .textContent,
  ).toBe("Final");
  expect(
    clanRecapFromShared({ ...SHARED_CLAN_RECAP.item, final: true }).final,
  ).toBe(true);
});

const LINE =
  "Example Clan 2026: first place in 40 of 42 war weeks, 50 members. Your own year is waiting in Elixir.";
const shareView = (discord) => ({
  ok: true,
  status: 200,
  data: { year: 2026, chat_line: LINE, discord },
});

test("a leader copies the chat line; no channel, no Discord button", async () => {
  vi.spyOn(manageApi, "yearShare").mockResolvedValue(
    shareView({ connected: false, available: false, posted_at: null }),
  );
  const writeText = vi.fn().mockResolvedValue();
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  renderWithProviders(<LeaderShare clanTag="#0QC8RCGY" name="Example Clan" />);
  await screen.findByText(LINE);
  expect(LINE.length).toBeLessThanOrEqual(200);
  expect(screen.queryByRole("button", { name: /Discord/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Copy for clan chat" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(LINE));
  expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
});

test("a leader posts to Discord only after the confirm; Not now posts nothing", async () => {
  vi.spyOn(manageApi, "yearShare").mockResolvedValue(
    shareView({
      connected: true,
      available: true,
      posted_at: null,
      preview:
        "**Example Clan’s 2026** in Elixir\n40 of 42 war weeks in first place",
    }),
  );
  const post = vi
    .spyOn(manageApi, "postYearToDiscord")
    .mockResolvedValue({ ok: true, status: 200, data: { posted_at: "x" } });
  renderWithProviders(<LeaderShare clanTag="#0QC8RCGY" name="Example Clan" />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Post to the clan’s Discord" }),
  );
  expect(
    screen.getByText(/This is what your server will see, once/),
  ).toBeTruthy();
  expect(screen.getByText(/Example Clan’s 2026 in Elixir/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "Post to the clan’s Discord" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Post it" }));
  await screen.findByText("Posted to the clan’s Discord.");
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith("#0QC8RCGY");
});

test("a repeat within the hour is refused in plain words", async () => {
  vi.spyOn(manageApi, "yearShare").mockResolvedValue(
    shareView({
      connected: true,
      available: true,
      posted_at: null,
      preview: "x",
    }),
  );
  vi.spyOn(manageApi, "postYearToDiscord").mockResolvedValue({
    ok: false,
    status: 429,
    data: { error: "too_soon" },
  });
  renderWithProviders(<LeaderShare clanTag="#0QC8RCGY" name="Example Clan" />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Post to the clan’s Discord" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Post it" }));
  expect(
    await screen.findByText(/within the hour\. Try again later/),
  ).toBeTruthy();
});

test("anyone but a leader: the page asks for no share line", () => {
  const ask = vi.spyOn(manageApi, "yearShare");
  renderWithProviders(<ClanYearView recap={CLAN_RECAP} share />);
  expect(ask).not.toHaveBeenCalled();
  expect(document.querySelector("[data-leader-share]")).toBeNull();
});

test("signed out, a shared clan year asks Which one is you? and each line starts the join with its tag", () => {
  const { container } = renderWithProviders(
    <SharedItem read={SHARED_CLAN_RECAP} me={{ authenticated: false }} />,
  );
  expect(container.querySelector("[data-which-one]").textContent).toMatch(
    /Which one is you\? Tap your name to add your player, and Elixir makes your own 2026\./,
  );
  const ada = screen.getByRole("link", { name: "This is me: Ada" });
  expect(ada.getAttribute("href")).toBe(
    whichOneHref("#0QC8RCGY", 2026, "#098R2R0PUL"),
  );
  expect(ada.getAttribute("href")).toBe(
    "/signin?signup&return_to=%2Fclan%2F0QC8RCGY%2F2026%3Fme%3D098R2R0PUL",
  );
  // No referral id, no invite code: only the clan's year and the tag.
  expect(ada.getAttribute("href")).not.toMatch(/ref=|invite|code=/);
  // Every line now, one link each.
  expect(
    container.querySelectorAll('[data-card="everyone"] a.kit-recap__line-link')
      .length,
  ).toBe(SHARED_CLAN_RECAP.item.recap.lines.length);
  cleanup();
  const signedIn = renderWithProviders(
    <SharedItem read={SHARED_CLAN_RECAP} me={{ authenticated: true }} />,
  );
  expect(signedIn.container.querySelector("[data-which-one]")).toBeNull();
  expect(signedIn.container.querySelector(".kit-recap__line-link")).toBeNull();
});

test("after joining: the tapped member offered to add, then a true line about their own year", async () => {
  let claims = [];
  vi.spyOn(api, "me").mockImplementation(async () => ({
    ok: true,
    status: 200,
    data: { authenticated: true, claims },
  }));
  const claim = vi.spyOn(api, "claimAction").mockImplementation(async () => {
    claims = [{ player_tag: "#098R2R0PUL", relationship: "primary" }];
    return { ok: true, status: 200, data: {} };
  });
  vi.spyOn(api, "yearRecap").mockResolvedValue({
    ok: false,
    status: 404,
    data: { error: "not_found" },
  });
  renderWithProviders(<JoinOffer recap={CLAN_RECAP} pick="098R2R0PUL" />);
  fireEvent.click(await screen.findByRole("button", { name: "Add Ada" }));
  await waitFor(() => expect(claim).toHaveBeenCalledTimes(1));
  expect(claim.mock.calls[0][0]).toEqual({
    player_tag: "#098R2R0PUL",
    make_primary: true,
  });
  // No row yet: the promise is conditional, never "ready".
  expect(
    await screen.findByText(/shows up once it has enough of them/),
  ).toBeTruthy();
  expect(screen.queryByRole("link", { name: /is ready/ })).toBeNull();
});

test("a member whose year exists gets a link; a tag not in the clan gets nothing", async () => {
  vi.spyOn(api, "me").mockResolvedValue({
    ok: true,
    status: 200,
    data: {
      authenticated: true,
      claims: [{ player_tag: "#098R2R0PUL", relationship: "primary" }],
    },
  });
  vi.spyOn(api, "yearRecap").mockResolvedValue({
    ok: true,
    status: 200,
    data: {},
  });
  renderWithProviders(<JoinOffer recap={CLAN_RECAP} pick="098R2R0PUL" />);
  const link = await screen.findByRole("link", { name: "Your 2026 is ready" });
  expect(link.getAttribute("href")).toMatch(/098R2R0PUL\/2026$/);
  cleanup();
  const { container } = renderWithProviders(
    <JoinOffer recap={CLAN_RECAP} pick="0GRJ8829" />,
  );
  await new Promise((r) => setTimeout(r, 10));
  expect(container.textContent).toBe("");
});

test("after the freeze a late joiner is told the year is final", async () => {
  vi.spyOn(api, "me").mockResolvedValue({
    ok: true,
    status: 200,
    data: {
      authenticated: true,
      claims: [{ player_tag: "#098R2R0PUL", relationship: "primary" }],
    },
  });
  vi.spyOn(api, "yearRecap").mockResolvedValue({ ok: false, status: 404 });
  renderWithProviders(
    <JoinOffer
      recap={{ ...CLAN_RECAP, frozen_at: "2027-01-01T10:00:00.000Z" }}
      pick="098R2R0PUL"
    />,
  );
  expect(await screen.findByText(/recaps are final/)).toBeTruthy();
});
