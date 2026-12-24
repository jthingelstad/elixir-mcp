import { expect, test } from "@playwright/test";
import { mockApi } from "./fixtures.ts";
import { homeApi } from "./home-fixture.ts";
import { OWN_PASSPORT } from "./passport-fixture.ts";

/** A panel has no padding of its own: a row that forgets its inset sits
 *  flush on the panel's edge while the heading above it does not. */
test("@narrow every row of You in Elixir lines up with its heading", async ({
  page,
}) => {
  await mockApi(page, {
    ...homeApi(),
    "GET /api/me/passport": [200, OWN_PASSPORT],
  });
  await page.goto("/settings/profile");
  const panel = page.locator(".kit-panel", {
    has: page.getByRole("heading", { name: "You in Elixir" }),
  });
  const left = async (selector: string) =>
    Math.round((await panel.locator(selector).first().boundingBox())!.x);
  await expect(panel.locator(".kit-passport-row")).toBeVisible();
  const heading = await left(".kit-panel__title");
  for (const row of [
    ".kit-passport__who .kit-av",
    ".st-handle input",
    ".st-handle .kit-tiny",
    ".kit-passport-row .kit-stamp-mini",
  ])
    expect(await left(row), row).toBe(heading);
});
