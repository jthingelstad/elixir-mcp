import { test, expect, vi, afterEach, onTestFinished } from "vitest";
import { screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import {
  YearRecapView,
  recapFromShared,
  shortDay,
} from "../src/home/YearRecap.jsx";
import { SharedItem } from "../src/views/SharedItem.jsx";
import { api } from "../src/api.js";
import {
  FULL_RECAP,
  SHARED_RECAP,
  THIN_RECAP,
} from "../e2e/year-recap-fixture.ts";
import { renderWithProviders } from "./helpers.jsx";

const view = (data) => ({ ...data, tag: data.player_tag });
const cardsShown = (container) =>
  [...container.querySelectorAll("[data-card]")].map((n) => n.dataset.card);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("a full year draws every card, in order, as one long page", () => {
  const { container } = renderWithProviders(
    <YearRecapView recap={view(FULL_RECAP)} own share />,
  );
  expect(cardsShown(container)).toEqual([
    "opener",
    "activity",
    "modes",
    "trophy_road",
    "clan_wars",
    "path_of_legends",
    "side:2v2League",
    "badges",
    "cards",
    "giving",
    "summary",
  ]);
  expect(
    screen.getByRole("heading", { name: "Your 2026 in Elixir" }),
  ).toBeTruthy();
  expect(screen.getByText("You climbed 1,200 trophies.")).toBeTruthy();
  expect(screen.getByText("Hog Rider cycle")).toBeTruthy();
  // Facts only: no ranking badge, no Path of Legends rank.
  const text = container.textContent;
  expect(text).not.toMatch(/Top 1000|4,000|4000|rank/i);
  expect(text).toMatch(/Since /);
  expect(screen.getByRole("button", { name: "Share" })).toBeTruthy();
});

test.each([
  "2026-12-20T18:00:00Z",
  "2027-01-01T18:00:00Z",
  "2028-03-01T18:00:00Z",
])("a day in the recap's year never repeats the year, read at %s", (today) => {
  vi.setSystemTime(new Date(today));
  onTestFinished(() => vi.useRealTimers());
  const { container } = renderWithProviders(
    <YearRecapView recap={view(FULL_RECAP)} own />,
  );
  const since = [...container.querySelectorAll(".kit-recap__since")];
  expect(since[0].textContent).toBe("Since Mar 3");
  expect(container.textContent).not.toMatch(/[A-Z][a-z]{2} \d{1,2} 2026/);
});

test("a day outside the recap's year keeps its own year", () => {
  const whenDay = () => "Wed Dec 31 2025";
  expect(shortDay(whenDay, null, 2026)("2025-12-31T18:00:00Z")).toBe(
    "Dec 31 2025",
  );
  expect(shortDay(whenDay, null, 2025)("2025-12-31T18:00:00Z")).toBe("Dec 31");
});

test("a thin year shows only what it holds, and says since when", () => {
  const { container } = renderWithProviders(
    <YearRecapView recap={view(THIN_RECAP)} />,
  );
  expect(cardsShown(container)).toEqual([
    "opener",
    "activity",
    "modes",
    "summary",
  ]);
  expect(
    screen.getByRole("heading", { name: "Ada’s 2026 in Elixir" }),
  ).toBeTruthy();
  expect(container.textContent).toMatch(/Oct 5/);
  expect(container.textContent).toMatch(/their battles/);
  // Share only where the page offers it.
  expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
});

test("a phone shows one card at a time: Next, Back, arrow keys and swipes", () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  const { container } = renderWithProviders(
    <YearRecapView recap={view(THIN_RECAP)} />,
  );
  const now = () => cardsShown(container);
  expect(now()).toEqual(["opener"]);
  expect(container.querySelectorAll(".kit-recap__tick")).toHaveLength(4);
  // A tap on the card's right half goes on, on its left half back.
  const tapAt = (clientX) => {
    const card = container.querySelector(".kit-recap__card");
    card.getBoundingClientRect = () => ({ left: 0, width: 300 });
    fireEvent.click(card, { clientX });
  };
  tapAt(250);
  expect(now()).toEqual(["activity"]);
  tapAt(50);
  expect(now()).toEqual(["opener"]);
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(now()).toEqual(["activity"]);
  fireEvent.keyDown(window, { key: "ArrowRight" });
  expect(now()).toEqual(["modes"]);
  fireEvent.keyDown(window, { key: "ArrowLeft" });
  expect(now()).toEqual(["activity"]);
  const story = container.querySelector(".kit-recap");
  fireEvent.touchStart(story, { touches: [{ clientX: 300, clientY: 10 }] });
  fireEvent.touchEnd(story, {
    changedTouches: [{ clientX: 100, clientY: 20 }],
  });
  expect(now()).toEqual(["modes"]);
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(now()).toEqual(["opener"]);

  expect(
    screen.getByRole("button", { name: "Back" }).hasAttribute("disabled"),
  ).toBe(true);
});

test("Share mints the recap's link by subject and year, nothing else", async () => {
  const share = vi
    .spyOn(api, "shareItem")
    .mockResolvedValue({ ok: true, data: { url: SHARED_RECAP.url } });
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn() } });
  renderWithProviders(<YearRecapView recap={view(FULL_RECAP)} own share />);
  fireEvent.click(screen.getByRole("button", { name: "Share" }));
  await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
  expect(share.mock.calls[0][0]).toEqual({
    source: "recap",
    subject: { kind: "player", tag: FULL_RECAP.player_tag },
    year: 2026,
  });
});

test("the shared page draws the year with the game name and no app links", () => {
  const { container } = renderWithProviders(
    <SharedItem read={SHARED_RECAP} me={{ authenticated: false }} />,
  );
  expect(recapFromShared(SHARED_RECAP.item).facts).toBe(
    SHARED_RECAP.item.recap,
  );
  expect(
    screen.getByRole("heading", { name: "Ada’s 2026 in Elixir" }),
  ).toBeTruthy();
  expect(cardsShown(container)).toContain("summary");
  expect(screen.queryByText("Back to the player’s page")).toBeNull();
  expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
  expect(screen.getByText("Create an account")).toBeTruthy();
});

test("the year's address is the app's, under its player's place in the bar", async () => {
  const { barArea, legalRoute, titleFor } = await import("../src/App.jsx");
  const { analyticsLocation } = await import("../src/analytics.js");
  const path = "/home/player/00C298UC/2026";
  const me = { claims: [{ player_tag: "#00C298UC", is_primary: true }] };
  expect(legalRoute(path)).toBe(path);
  expect(legalRoute("/home/player/00C298UC/26")).toBeNull();
  expect(barArea(path, me)).toBe("you");
  expect(barArea(path, { claims: [] })).toBe("find");
  expect(titleFor(path)).toBe("2026 in Elixir - Elixir");
  // One page in the counts, never one per player.
  expect(analyticsLocation(path, "https://elixir.poapkings.com")).toEqual({
    path: "/home/year",
    url: "https://elixir.poapkings.com/home/year?id=2026",
  });
});

test("never a zero or a loss: a lean year leaves out what it did not do", () => {
  const f = FULL_RECAP.facts;
  const lean = {
    ...FULL_RECAP,
    facts: {
      ...f,
      modes: {
        ...f.modes,
        trophy_road: {
          ...f.modes.trophy_road,
          start_trophies: 9400,
          end_trophies: 9100,
        },
        clan_wars: { ...f.modes.clan_wars, battles: 0 },
      },
      cards: {
        ...f.cards,
        leveled: { count: 0 },
        collection_level: { from: 62, to: 62 },
      },
    },
  };
  const { container } = renderWithProviders(
    <YearRecapView recap={view(lean)} />,
  );
  expect(cardsShown(container)).not.toContain("clan_wars");
  const text = container.textContent;
  expect(text).not.toMatch(/(^|[^\w#,.])0(?![\w,.])/);
  expect(text).not.toMatch(/9,400 to 9,100|62 to 62|climbed/i);
  expect(text).not.toMatch(/Cards levelled/);
});

test("the opener says the year still moves until the freeze, then Final", () => {
  const { container, unmount } = renderWithProviders(
    <YearRecapView recap={view(FULL_RECAP)} own />,
  );
  const opener = () =>
    container.querySelector('[data-card="opener"] .kit-recap__status');
  expect(opener().textContent).toMatch(/Updates nightly until January 1/);
  expect(opener().textContent).not.toBe("Final");
  unmount();
  const frozen = renderWithProviders(
    <YearRecapView
      recap={view({ ...FULL_RECAP, frozen_at: "2027-01-01T10:00:00.000Z" })}
      own
    />,
  );
  const top = frozen.container.querySelector(
    '[data-card="opener"] .kit-recap__status',
  );
  expect(top.textContent).toBe("Final");
  expect(top.textContent).not.toMatch(/Updates nightly/);
  cleanup();
  // A shared link carries only the flag.
  const shared = renderWithProviders(
    <SharedItem
      read={{ ...SHARED_RECAP, item: { ...SHARED_RECAP.item, final: true } }}
      me={{ authenticated: false }}
    />,
  );
  expect(
    shared.container.querySelector('[data-card="opener"] .kit-recap__status')
      .textContent,
  ).toBe("Final");
});
