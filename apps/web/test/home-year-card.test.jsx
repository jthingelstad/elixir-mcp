/**
 * Home's year card (0327, docs/notes/2026-12-06-year-recap-mail.md): your
 * player's year and your clan's, or a parent's followed players; Dismiss
 * keeps it away for this account and year in this browser. Invented
 * players only.
 */
import { test, expect, beforeEach } from "vitest";
import { screen, fireEvent, cleanup } from "@testing-library/react";
import { renderWithProviders } from "./helpers.jsx";
import { YearRecapCard } from "../src/home/YearRecapCard.jsx";
import { yearCardDismissed, yearCardLines } from "../src/home/logic.js";

const MEMBER = {
  year: 2026,
  shape: "member",
  player: {
    tag: "#0PYLQ2",
    name: "Ada",
    headlines: ["1,057 battles", "12 game modes", "a best of 9,000 trophies"],
  },
  clan: {
    tag: "#0GRJCUV",
    name: "Example Clan",
    headline: "52 war weeks raced, 3 first places.",
    leads: false,
  },
  alts: [],
  followed: [],
};
const PARENT = {
  year: 2026,
  shape: "following",
  player: null,
  clan: null,
  alts: [],
  followed: [
    { tag: "#0PQ2VY", name: "Kid One", headline: "400 battles" },
    { tag: "#0CU8LG", name: "Kid Two", headline: "" },
  ],
};

beforeEach(() => {
  cleanup();
  window.localStorage.clear();
});

test("the lines: your year and your clan's; a parent's players by game name", () => {
  expect(yearCardLines(null)).toBe(null);
  expect(yearCardLines({ shape: "none" })).toBe(null);
  const m = yearCardLines(MEMBER);
  expect(m.title).toBe("Your 2026 in Elixir is ready");
  expect(m.player.line).toBe(
    "1,057 battles, 12 game modes and a best of 9,000 trophies.",
  );
  expect(m.clan.line).toBe("52 war weeks raced, 3 first places.");
  const p = yearCardLines(PARENT);
  expect(p.title).toBe("The 2026s of the players you follow");
  expect(p.followed.map((f) => [f.name, f.line])).toEqual([
    ["Kid One", "400 battles."],
    ["Kid Two", null],
  ]);
});

test("a member's card opens the player's year and the clan's; Dismiss keeps it away", () => {
  renderWithProviders(<YearRecapCard recap={MEMBER} who="acct" />);
  expect(screen.getByText("Your 2026 in Elixir is ready")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Ada’s 2026" }).getAttribute("href"),
  ).toBe("/home/player/0PYLQ2/2026");
  expect(
    screen
      .getByRole("link", { name: "Example Clan’s 2026" })
      .getAttribute("href"),
  ).toBe("/clan/0GRJCUV/2026");
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByText("Your 2026 in Elixir is ready")).toBe(null);
  expect(yearCardDismissed("acct", 2026)).toBe(true);
  cleanup();
  renderWithProviders(<YearRecapCard recap={MEMBER} who="acct" />);
  expect(screen.queryByText("Your 2026 in Elixir is ready")).toBe(null);
  // Another account in the same browser still sees its own.
  cleanup();
  renderWithProviders(<YearRecapCard recap={MEMBER} who="other" />);
  expect(screen.getByText("Your 2026 in Elixir is ready")).toBeTruthy();
});

test("a parent's card lists the players they follow", () => {
  renderWithProviders(<YearRecapCard recap={PARENT} who="acct" />);
  expect(screen.getByText("The 2026s of the players you follow")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Kid One’s 2026" }).getAttribute("href"),
  ).toBe("/home/player/0PQ2VY/2026");
  expect(screen.getByRole("link", { name: "Kid Two’s 2026" })).toBeTruthy();
});
