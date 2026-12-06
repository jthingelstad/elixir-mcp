import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mockApi, SIGNED_OUT } from "./fixtures.ts";
import { homeApi } from "./home-fixture.ts";
import { PNG } from "./test-art.ts";
import { ADA } from "./player-fixture.ts";
import {
  FULL_RECAP,
  RECAP_TAG,
  SHARED_RECAP,
  SHARED_RECAP_ID,
  THIN_RECAP,
} from "./year-recap-fixture.ts";
import { footerCovered, storyFits } from "./recap-story-fit.ts";

/**
 * A player's year in Elixir (2026-12-06): one card at a time on a phone,
 * one long page on a wide screen, each card only when its fact is there,
 * and the shared link signed out. Invented players only.
 */
const PATH = `/home/player/${RECAP_TAG.slice(1)}/2026`;

async function noSideways(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}
async function accessible(page: Page) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(
    result.violations
      .filter((v) => ["serious", "critical"].includes(v.impact ?? ""))
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`),
  ).toEqual([]);
}
/** CI has no mirrored art: the recap's badge file answers here. */
async function mirroredArt(page: Page) {
  await page.route("**/assets/badges/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: PNG }),
  );
}
const shown = (page: Page) =>
  page
    .locator("[data-card]")
    .evaluateAll((nodes) => nodes.map((n) => (n as HTMLElement).dataset.card));

test("wide: the player page's 2026 tab opens the whole year as one long page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockApi(
    page,
    homeApi({
      "GET /api/player": [200, { ...ADA, year_recap: 2026 }],
      "GET /api/player/year": [200, FULL_RECAP],
    }),
  );
  await mirroredArt(page);
  await page.goto(`/home/player/${RECAP_TAG.slice(1)}`);
  await page.getByRole("tab", { name: "2026 in Elixir" }).click();
  await expect(page).toHaveURL(new RegExp(`${PATH}$`));
  await expect(
    page.getByRole("heading", { name: "Ada’s 2026 in Elixir" }),
  ).toBeVisible();
  expect(await shown(page)).toEqual([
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
  await expect(page.getByText("Ada climbed 1,200 trophies.")).toBeVisible();
  await expect(page.getByLabel("Most-played deck")).toBeVisible();
  await expect(page.getByRole("button", { name: "Next" })).toHaveCount(0);
  await expect(page.locator("article")).not.toContainText(/Top 1000|4,000/);
  // Each card leads with one big figure, and says its date once.
  await expect(
    page.locator('[data-card="activity"] .kit-recap__big'),
  ).toHaveText("1,234");
  await expect(page.locator('[data-card="activity"]')).not.toContainText(
    /since Tue|since Mar 3.*since Mar 3/,
  );
  await expect(
    page.locator('[data-card="activity"] .kit-recap__since'),
  ).toHaveText("Since Mar 3");
  // The modes as bars in their colours; a mode with no count was played.
  await expect(page.locator(".kit-recap__bar")).toHaveCount(3);
  await expect(
    page.locator('[data-card="modes"] li').filter({ hasText: "Friendly" }),
  ).toContainText("played");
  // A badge with mirrored art draws it, named; Mastery shows its card.
  await expect(
    page.getByRole("img", { name: "Classic Challenge 12 Wins" }),
  ).toBeVisible();
  await expect(page.locator(".kit-recap__mastery")).toContainText(
    "Hog Rider Mastery",
  );
  // No tile sits alone on a row: a row is as wide as its tiles.
  const lone = await page.locator(".kit-recap__figures").evaluateAll(
    (lists) =>
      lists.flatMap((dl) => {
        const rows = new Map<number, HTMLElement[]>();
        for (const c of [...dl.children] as HTMLElement[]) {
          const top = Math.round(c.getBoundingClientRect().top);
          rows.set(top, [...(rows.get(top) ?? []), c]);
        }
        const half = dl.getBoundingClientRect().width / 2;
        return [...rows.values()].filter(
          (row) =>
            row.length === 1 &&
            rows.size > 1 &&
            (row[0]?.getBoundingClientRect().width ?? 0) < half,
        );
      }).length,
  );
  expect(lone).toBe(0);
  await noSideways(page);
  await accessible(page);
});

test("wide: no recap, no tab", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockApi(page, homeApi({ "GET /api/player": [200, ADA] }));
  await page.goto(`/home/player/${RECAP_TAG.slice(1)}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Ada" }),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: "2026 in Elixir" })).toHaveCount(
    0,
  );
});

for (const [label, width] of [
  ["320", 320],
  ["phone", 390],
] as const) {
  test(`@narrow ${label}: one card at a time, Next, Back and the arrow keys`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockApi(page, homeApi({ "GET /api/player/year": [200, FULL_RECAP] }));
    await page.goto(PATH);
    await expect(page.locator(".kit-recap__tick")).toHaveCount(11);
    expect(await shown(page)).toEqual(["opener"]);
    await expect(page.getByText(/That’s when Elixir started/)).toBeVisible();
    await noSideways(page);
    await accessible(page);
    await page.getByRole("button", { name: "Next" }).click();
    expect(await shown(page)).toEqual(["activity"]);
    await page.keyboard.press("ArrowRight");
    expect(await shown(page)).toEqual(["modes"]);
    await page.keyboard.press("ArrowLeft");
    await page.getByRole("button", { name: "Back" }).click();
    expect(await shown(page)).toEqual(["opener"]);
    for (let i = 0; i < 10; i += 1)
      await page.getByRole("button", { name: "Next" }).click();
    expect(await shown(page)).toEqual(["summary"]);
    await expect(page.getByRole("button", { name: "Next" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Share" })).toBeVisible();
    await noSideways(page);
    await accessible(page);
  });
}

for (const [width, height] of [
  [390, 844],
  [320, 568],
] as const) {
  test(`@narrow ${width}x${height}: the story fits between the bars, and the page never scrolls`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockApi(page, homeApi({ "GET /api/player/year": [200, FULL_RECAP] }));
    await mirroredArt(page);
    await page.goto(PATH);
    await expect(page.locator(".kit-recap__tick")).toHaveCount(11);
    await footerCovered(page);
    await storyFits(page, 11);
    await expect(
      page.locator('[data-card="summary"] .disclaimer'),
    ).toContainText("not endorsed by Supercell");
  });
}

test("@narrow a year since October, and its missing sections", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await mockApi(page, homeApi({ "GET /api/player/year": [200, THIN_RECAP] }));
  await page.goto(PATH);
  await expect(page.locator(".kit-recap__tick")).toHaveCount(4);
  await expect(page.getByText(/^Since Oct 5/)).toBeVisible();
  for (const card of ["activity", "modes", "summary"]) {
    await page.getByRole("button", { name: "Next" }).click();
    expect(await shown(page)).toEqual([card]);
  }
});

test("wide: a year since October draws only what it holds", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockApi(page, homeApi({ "GET /api/player/year": [200, THIN_RECAP] }));
  await page.goto(PATH);
  await expect(
    page.getByRole("heading", { name: "Ada’s 2026 in Elixir" }),
  ).toBeVisible();
  expect(await shown(page)).toEqual(["opener", "activity", "modes", "summary"]);
  await noSideways(page);
  await accessible(page);
});

test("wide: no recap is a plain empty page", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockApi(
    page,
    homeApi({ "GET /api/player/year": [404, { error: "not_found" }] }),
  );
  await page.goto(PATH);
  await expect(page.getByText("No 2026 recap for this player")).toBeVisible();
});

for (const [label, width, tag] of [
  ["320", 320, "@narrow "],
  ["phone", 390, "@narrow "],
  ["wide", 1280, ""],
] as const) {
  test(`${tag}${label}: a shared year opens signed out, with the way in`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockApi(page, {
      "GET /api/me": [200, SIGNED_OUT],
      [`GET /api/public/shared-items/${SHARED_RECAP_ID}`]: [200, SHARED_RECAP],
    });
    await page.goto(`/share/${SHARED_RECAP_ID}`);
    await expect(
      page.getByRole("heading", { name: "Ada’s 2026 in Elixir" }),
    ).toBeVisible();
    if (width < 720) {
      for (let i = 0; i < 10; i += 1)
        await page.getByRole("button", { name: "Next" }).click();
    }
    await expect(page.locator('[data-card="summary"]')).toBeVisible();
    await expect(page.getByRole("button", { name: "Share" })).toHaveCount(0);
    await expect(
      page.locator(
        ".kit-recap a[href^='/home'], .kit-recap a[href^='/timeline']",
      ),
    ).toHaveCount(0);
    const wayIn = page.getByRole("region", { name: "See more on Elixir" });
    await expect(
      wayIn.getByRole("link", { name: "Create an account" }),
    ).toBeVisible();
    await expect(wayIn.getByRole("link", { name: "Sign in" })).toBeVisible();
    await noSideways(page);
    await accessible(page);
  });
}
