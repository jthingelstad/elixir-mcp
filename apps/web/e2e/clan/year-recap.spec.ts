/**
 * A clan's year in Elixir (2026-12-06): the clan's 2026 tab, only when its
 * recap is there; one card at a time on a phone, where the line for every
 * member scrolls inside its card and Back and Next stay put; one long page
 * on a wide screen; the same year for someone not in the clan (review of
 * #1301: no "Your part", no clan head, never the directory); and the
 * shared link signed out. Invented clans and
 * players only.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ME, clanTab, mockApi, signedIn } from "./fixtures.ts";
import { SIGNED_OUT } from "../fixtures.ts";
import { footerCovered, storyFits } from "../recap-story-fit.ts";
import {
  CLAN_RECAP,
  SHARED_CLAN_RECAP,
  SHARED_CLAN_RECAP_ID,
  YOUNG_CLAN_RECAP,
} from "../clan-year-recap-fixture.ts";

const EXAMPLE = ME.clans[0]!;
const member = {
  ...ME,
  clans: ME.clans.map((c) =>
    c.clan_tag === EXAMPLE.clan_tag
      ? { ...EXAMPLE, role: "member", role_label: "Member" }
      : c,
  ),
  selected: { ...EXAMPLE, role: "member", role_label: "Member" },
  open_actions: 0,
};
const PATH = "/clan/0QC8RCGY/2026";
const CARDS = [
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
];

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
const shown = (page: Page) =>
  page
    .locator("[data-card]")
    .evaluateAll((nodes) => nodes.map((n) => (n as HTMLElement).dataset.card));

const withRecap = (recap: unknown = CLAN_RECAP) =>
  signedIn({
    "GET /api/clan/me": [200, { ...member, year_recap: 2026 }],
    "GET /api/clan/year": [200, recap],
  });

test("wide: the clan's 2026 tab opens the whole year as one long page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockApi(page, withRecap());
  await page.goto("/clan/0QC8RCGY/feed");
  await clanTab(page, "2026").click();
  await expect(page).toHaveURL(new RegExp(`${PATH}$`));
  await expect(clanTab(page, "2026")).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("heading", { name: "Example Clan’s 2026", exact: true }),
  ).toBeVisible();
  expect(await shown(page)).toEqual(CARDS);
  await expect(page.getByRole("button", { name: "Next" })).toHaveCount(0);
  await expect(page.locator(".kit-recap__weeks li")).toHaveCount(30);
  const everyone = page.locator('[data-card="everyone"]');
  await expect(everyone.locator(".kit-recap__groups li")).toHaveCount(50);
  await expect(everyone.getByLabel("Your line")).toContainText("Ada · you");
  await noSideways(page);
  await accessible(page);
});

test("wide: no recap, no tab", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockApi(
    page,
    signedIn({
      "GET /api/clan/me": [200, member],
    }),
  );
  await page.goto("/clan/0QC8RCGY/feed");
  await expect(clanTab(page, "Rules")).toBeVisible();
  await expect(clanTab(page, "2026")).toHaveCount(0);
});

const SECOND = ME.clans[1]!;
const CLAN_RECAP_TO_ALL: Record<string, unknown> = { ...CLAN_RECAP };
delete CLAN_RECAP_TO_ALL.your_part;
for (const [label, me] of [
  [
    "a member of another clan",
    { ...ME, clans: [SECOND], selected: SECOND, open_actions: 0 },
  ],
  [
    "a person with no clan",
    { ...ME, ok: false, reason: "no_clan", clans: [], selected: null },
  ],
] as const) {
  test(`wide: ${label} reads the clan's year at its own address`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockApi(
      page,
      signedIn({
        "GET /api/clan/me": [200, me],
        "GET /api/clan/year": [200, CLAN_RECAP_TO_ALL],
      }),
    );
    await page.goto(PATH);
    await expect(
      page.getByRole("heading", { name: "Example Clan’s 2026", exact: true }),
    ).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${PATH}$`));
    await expect(page.locator('[data-card="your-part"]')).toHaveCount(0);
    await expect(clanTab(page, "2026")).toHaveCount(0);
    await accessible(page);
  });
}

for (const [label, width] of [
  ["320", 320],
  ["phone", 390],
] as const) {
  test(`@narrow ${label}: one card at a time; every member's line scrolls in its card`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockApi(page, withRecap());
    await page.goto(PATH);
    await expect(page.locator(".kit-recap__tick")).toHaveCount(CARDS.length);
    expect(await shown(page)).toEqual(["opener"]);
    await noSideways(page);
    await accessible(page);
    const next = page.getByRole("button", { name: "Next" });
    for (let i = 0; i < 4; i += 1) await next.click();
    expect(await shown(page)).toEqual(["everyone"]);
    const card = page.locator('[data-card="everyone"]');
    // Taller than the screen: it scrolls inside itself, and Next stays in
    // view.
    expect(await card.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(
      true,
    );
    await card.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(next).toBeInViewport();
    // A tap on a line is a tap to read, not to move on.
    await card.locator(".kit-recap__groups li").last().click();
    expect(await shown(page)).toEqual(["everyone"]);
    // The chips wrap and show one group.
    await card.getByRole("button", { name: /Big givers/ }).click();
    await expect(card.locator(".kit-recap__groups section")).toHaveCount(1);
    await noSideways(page);
    await accessible(page);
    for (let i = 0; i < CARDS.length - 5; i += 1) await next.click();
    expect(await shown(page)).toEqual(["summary"]);
    await expect(next).toBeDisabled();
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
    await mockApi(page, withRecap());
    await page.goto(PATH);
    await expect(page.locator(".kit-recap__tick")).toHaveCount(CARDS.length);
    // The page's own feedback link and footer sit under the story.
    await footerCovered(page);
    await storyFits(page, CARDS.length);
    // The notice the footer carried closes the last card.
    await expect(
      page.locator('[data-card="summary"] .disclaimer'),
    ).toContainText("not endorsed by Supercell");
  });
}

test("@narrow 390x844: the line for everyone shows six lines under the chips", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mockApi(page, withRecap());
  await page.goto(PATH);
  for (let i = 0; i < CARDS.indexOf("everyone"); i += 1)
    await page.getByRole("button", { name: "Next" }).click();
  const card = page.locator('[data-card="everyone"]');
  // Yours first, then the groups.
  await expect(card.locator(".kit-recap__line").first()).toContainText(
    "Ada · you",
  );
  const fit = await card.evaluate((el) => {
    const edge = el.getBoundingClientRect().bottom;
    const chips = el.querySelector(".kit-chips")!;
    const rows = new Set(
      [...chips.querySelectorAll(".kit-chip")].map(
        (c) => c.getBoundingClientRect().top,
      ),
    ).size;
    const lines = [...el.querySelectorAll(".kit-recap__groups li")].filter(
      (l) => l.getBoundingClientRect().bottom <= edge,
    ).length;
    return { rows, lines };
  });
  expect(fit.rows).toBeLessThanOrEqual(2);
  expect(fit.lines).toBeGreaterThanOrEqual(6);
});

test("@narrow a young clan: its war weeks alone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await mockApi(page, withRecap(YOUNG_CLAN_RECAP));
  await page.goto(PATH);
  await expect(page.locator(".kit-recap__tick")).toHaveCount(3);
});

for (const [label, width, tag] of [
  ["320", 320, "@narrow "],
  ["phone", 390, "@narrow "],
  ["wide", 1280, ""],
] as const) {
  test(`${tag}${label}: a shared clan year opens signed out, with the way in`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockApi(page, {
      "GET /api/me": [200, SIGNED_OUT],
      [`GET /api/public/shared-items/${SHARED_CLAN_RECAP_ID}`]: [
        200,
        SHARED_CLAN_RECAP,
      ],
    });
    await page.goto(`/share/${SHARED_CLAN_RECAP_ID}`);
    await expect(
      page.getByRole("heading", { name: "Example Clan’s 2026", exact: true }),
    ).toBeVisible();
    if (width < 720) {
      for (let i = 0; i < CARDS.length - 2; i += 1)
        await page.getByRole("button", { name: "Next" }).click();
    }
    await expect(page.locator('[data-card="summary"]')).toBeVisible();
    await expect(page.locator('[data-card="your-part"]')).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Share" })).toHaveCount(0);
    await expect(
      page.locator(".kit-recap a[href^='/clan'], .kit-recap a[href^='/home']"),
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
