import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { ME, mockApi } from "./fixtures.ts";
import { HOME, homeApi } from "./home-fixture.ts";

/**
 * Home's year card (0327, docs/notes/2026-12-06-year-recap-mail.md):
 * "Your 2026 in Elixir is ready" while GET /api/me/home carries
 * `year_recap` (the server's window, 2026-12-27 through January). Before
 * the mail day the server sends none and Home draws none; a member's card
 * opens the player's year and the clan's; a parent's lists the players
 * they follow; Dismiss keeps it away across a reload. Invented players
 * only.
 */
const MEMBER = {
  ok: true,
  year: 2026,
  shape: "member",
  player: {
    tag: "#20JJJ2CCRU",
    name: "King Thing",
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
  ok: true,
  year: 2026,
  shape: "following",
  player: null,
  clan: null,
  alts: [],
  followed: [
    { tag: "#0PQ2VY", name: "Kid One", headline: "400 battles" },
    { tag: "#0CU8LG", name: "Kid Two", headline: "2 game modes" },
  ],
};
const card = (page: import("@playwright/test").Page) =>
  page.locator("section.kit-yearcard");

test("before the mail day Home draws no year card", async ({ page }) => {
  await mockApi(page, homeApi());
  await page.goto("/timeline");
  await expect(page.locator(".kit-feed").first()).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  await expect(page.getByText("in Elixir is ready")).toHaveCount(0);
});

test("a member's card: your year and your clan's, then Dismiss keeps it away", async ({
  page,
}) => {
  await mockApi(
    page,
    homeApi({
      "GET /api/me/home": [200, { first: HOME.first, year_recap: MEMBER }],
    }),
  );
  await page.goto("/timeline");
  await expect(card(page)).toContainText("Your 2026 in Elixir is ready");
  await expect(
    card(page).getByRole("link", { name: "King Thing’s 2026" }),
  ).toHaveAttribute("href", "/home/player/20JJJ2CCRU/2026");
  await expect(
    card(page).getByRole("link", { name: "Example Clan’s 2026" }),
  ).toHaveAttribute("href", "/clan/0GRJCUV/2026");
  await expect(card(page)).toContainText(
    "1,057 battles, 12 game modes and a best of 9,000 trophies.",
  );
  const axe = await new AxeBuilder({ page })
    .include("section.kit-yearcard")
    .analyze();
  expect(axe.violations).toEqual([]);
  await card(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(card(page)).toHaveCount(0);
  const home = page.waitForResponse(/\/api\/me\/home$/);
  await page.reload();
  await home;
  await expect(page.locator(".kit-feed").first()).toBeVisible();
  await expect(card(page)).toHaveCount(0);
});

test("a parent's card lists the players they follow", async ({ page }) => {
  await mockApi(
    page,
    homeApi({
      "GET /api/me": [
        200,
        {
          ...ME,
          claims: [
            {
              player_tag: "#0PQ2VY",
              name: "Kid One",
              is_primary: false,
              relationship: "friend",
              claim_status: "unverified",
            },
          ],
        },
      ],
      "GET /api/me/home": [
        200,
        { first: { ok: true, player: null }, year_recap: PARENT },
      ],
    }),
  );
  await page.goto("/timeline");
  await expect(card(page)).toContainText("The 2026s of the players you follow");
  await expect(
    card(page).getByRole("link", { name: "Kid One’s 2026" }),
  ).toHaveAttribute("href", "/home/player/0PQ2VY/2026");
  await expect(card(page)).toContainText("Kid Two’s 2026 2 game modes.");
});
