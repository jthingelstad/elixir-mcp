/**
 * A year recap's story on a phone fits between the top bar and the tab bar
 * (2026-12-06): on every card its title shows under the bar, Back and Next
 * show above the tabs, and Next never scrolls the page.
 */
import { expect, type Page } from "@playwright/test";

/** Where the story's space starts and ends on this page. */
async function frame(page: Page) {
  return page.evaluate(() => {
    const top = document.querySelector(".kit-top")?.getBoundingClientRect();
    const tabs = document.querySelector(".kit-bottom")?.getBoundingClientRect();
    return {
      top: top ? top.bottom : 0,
      bottom: tabs && tabs.height ? tabs.top : innerHeight,
    };
  });
}

async function box(page: Page, selector: string) {
  const b = await page.locator(selector).first().boundingBox();
  expect(b, selector).not.toBeNull();
  return b!;
}

/** Steps through all `count` cards from the first, asserting the fit. */
export async function storyFits(page: Page, count: number) {
  const { top, bottom } = await frame(page);
  for (let i = 0; i < count; i += 1) {
    const title = await box(page, ".kit-recap__card .kit-recap__title");
    const card = await page
      .locator(".kit-recap__card")
      .getAttribute("data-card");
    expect(title.y, `${card}: title under the bar`).toBeGreaterThanOrEqual(
      top - 0.5,
    );
    expect(
      title.y + Math.min(title.height, 30),
      `${card}: title on screen`,
    ).toBeLessThanOrEqual(bottom);
    for (const name of ["Back", "Next"]) {
      const b = await box(page, `.kit-recap__nav button:text-is("${name}")`);
      expect(b.y, `${card}: ${name} under the bar`).toBeGreaterThanOrEqual(top);
      expect(
        b.y + b.height,
        `${card}: ${name} above the tabs`,
      ).toBeLessThanOrEqual(bottom + 0.5);
    }
    expect(await page.evaluate(() => scrollY), `${card}: page still`).toBe(0);
    if (i < count - 1) {
      await page.getByRole("button", { name: "Next" }).click();
      expect(await page.evaluate(() => scrollY), `after ${card}`).toBe(0);
    }
  }
}

/** Whether the page's footer is covered by the story wherever it shows. */
export async function footerCovered(page: Page) {
  expect(
    await page.evaluate(() => {
      const foot = document.querySelector(".kit-foot");
      if (!foot) return true;
      const r = foot.getBoundingClientRect();
      const ys = [r.top + 2, (r.top + r.bottom) / 2, r.bottom - 2].filter(
        (y) => y >= 0 && y < innerHeight,
      );
      return ys.every((y) => {
        const at = document.elementFromPoint(innerWidth / 2, y);
        return !at || !foot.contains(at);
      });
    }),
    "the footer sits under the story",
  ).toBe(true);
}
