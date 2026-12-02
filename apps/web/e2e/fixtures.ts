import { expect, type Page, type Route } from "@playwright/test";
import { STATUS } from "./status-fixture.ts";

/** A signed-in person with one claimed player and the signals the rail
 *  reads: a count on Tracking, an unread dot on Timeline (one item
 *  pending: the fixture timeline has no window, so the page never moves
 *  the console's place and the dot stays), two connections. */
export const ME = {
  authenticated: true,
  features: {},
  is_admin: false,
  is_owner: false,
  role: "leader",
  email: "jamie@example.com",
  timezone: "America/Chicago",
  claims: [
    {
      player_tag: "#20JJJ2CCRU",
      name: "King Thing",
      is_primary: true,
      relationship: "primary",
      claim_status: "verified",
    },
  ],
  recordings: [
    {
      subject_tag: "#20JJJ2CCRU",
      kind: "player",
      last_success_at: "2026-09-12T14:59:00.000Z",
    },
  ],
  entitlements: {
    activity_clans: { used: 0, limit: 1 },
    comprehensive_clans: { used: 0, limit: 0 },
    live_fetch: { used: 3, limit: 40 },
    calls: { used: 120, limit: 2000 },
  },
  signals: {
    connections: 2,
    timeline_pending: 1,
    refusals_7d: 0,
    feedback: 0,
    // What this account tracks: the rail's Tracking count (2026-09-23).
    tracking: 1,
  },
};

export const SIGNED_OUT = {
  authenticated: false,
  // The sign-in form's Turnstile mode, as production runs it.
  features: { turnstile: "observe" },
};

type Answer =
  [status: number, body: unknown] | ((route: Route) => [number, unknown]);

/** The token the stand-in Turnstile gives every sign-in form. */
export const TURNSTILE_TOKEN = "e2e-turnstile-token";

/** Cloudflare's Turnstile script, never fetched: a stand-in that renders
 *  nothing and answers every widget (and every reset, after a send spent
 *  the token) with TURNSTILE_TOKEN, then calls the page's onload as the
 *  real one does (src/turnstile.js). */
export async function stubTurnstile(page: Page) {
  await page.route(
    "https://challenges.cloudflare.com/turnstile/v0/api.js*",
    async (route) => {
      const onload = new URL(route.request().url()).searchParams.get("onload");
      await route.fulfill({
        status: 200,
        contentType: "text/javascript",
        body: `window.turnstile = {
  render(el, o) { this.o = o; setTimeout(() => o.callback(${JSON.stringify(TURNSTILE_TOKEN)}), 0); return "e2e"; },
  reset() { const o = this.o; if (o) setTimeout(() => o.callback(${JSON.stringify(TURNSTILE_TOKEN)}), 0); },
  remove() { this.o = null; },
};
${onload ? `window[${JSON.stringify(onload)}]();` : ""}`,
      });
    },
  );
}

/** The app's own ask for the viewer's battles (POST and GET
 *  /api/me/refresh, 2026-11-14): sent when a signed-in app with a verified
 *  player opens, it reads the game and writes no data of the viewer's, so
 *  a check that "nothing is written" leaves it out. */
export const asksForBattles = (url: string) =>
  new URL(url).pathname === "/api/me/refresh";

/** What that ask answers unless a test says: nothing asked. */
const QUIET_REFRESH = { queued: false, players: [] };

/** Route every /api/* call to a fixture. An unlisted call answers 404
 *  JSON so a page can still say "could not load" rather than hang, except
 *  the app's own ask for your battles, which answers quietly.
 *  Turnstile's script is stubbed with it. */
export async function mockApi(page: Page, routes: Record<string, Answer>) {
  await stubTurnstile(page);
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;
    // Home's feed is the timeline's read without the account's own lines
    // (2026-11-12): a fixture that answers the timeline answers the feed
    // too, unless it names the feed itself.
    const answer =
      routes[key] ??
      routes[`${req.method()} ${url.pathname}${url.search}`] ??
      (key === "GET /api/me/home/feed"
        ? routes["GET /api/me/timeline"]
        : // Stats reads through its own door (2026-11-12), which gates
          // the tag and then answers as the bridge does: a fixture that
          // answers the bridge answers Stats too, unless it names Stats.
          key === "POST /api/me/stats"
          ? routes["POST /api/me/tool"]
          : url.pathname === "/api/me/refresh"
            ? ([200, QUIET_REFRESH] as const)
            : key === "GET /api/me/home/feed/new"
              ? // Home's "N new" count: nothing new unless a test says.
                ([200, { new: 0, built_at: null }] as const)
              : key === "GET /api/me/home/circle"
                ? // Your circle this week (2026-11-16): nobody marked and
                  // nobody to offer, so it draws nothing, unless a test says.
                  ([
                    200,
                    { circle: { ok: true, friends: [], suggestions: [] } },
                  ] as const)
                : undefined);
    const [status, body] =
      typeof answer === "function"
        ? answer(route)
        : (answer ?? [404, { error: "unmocked", key }]);
    await route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  });
}

/** The console signed in, with every read the rail's pages make. */
export function signedIn(
  overrides: Record<string, Answer> = {},
): Record<string, Answer> {
  const routes: Record<string, Answer> = {
    "GET /api/me": [200, ME],
    "GET /api/me/first-answer": [200, {}],
    "GET /api/me/people/onboarding": [
      200,
      { state: "finished", may_request: false, poll_ms: null },
    ],
    // Home's head, as a new account answers it; home-fixture.ts has a full one.
    "GET /api/me/home": [
      200,
      {
        first: {
          ok: true,
          player: null,
          clan: null,
          connection: { active_connections: 0, last_data_read_at: null },
        },
      },
    ],
    // The bell's read, on every signed-in page (#765): nothing needs you.
    "GET /api/me/home/needs": [200, { needs: { ok: true, state: "none" } }],
    // The bell's own read (2026-11-12): nothing about you yet.
    "GET /api/me/bell": [
      200,
      {
        seen_at: null,
        players: 0,
        new: 0,
        reactions: { new: 0, items: [] },
        followers: { count: 0, new: 0, unnamed: 0, players: [] },
        answers: { new: 0, items: [] },
      },
    ],
    "PUT /api/me/bell/seen": [200, { seen_at: "2026-11-12T12:00:00.000Z" }],
    "GET /api/me/timeline/discord": [
      200,
      { enabled: false, webhook: null, delivery: null },
    ],
    // Connections' RSS link panel (#765): off.
    "GET /api/me/rss": [200, { on: false, created_at: null }],
    "GET /api/me/usage": [
      200,
      {
        quota: {
          calls: { used: 120, limit: 2000 },
          live_fetch: { used: 3, limit: 40 },
        },
        resets_at: "2026-09-14T00:00:00Z",
        today_calls: 120,
        quota_max: 2000,
        live_today: 3,
        live_max: 40,
        days: [{ day: "2026-09-12", calls: 80, errors: 1 }],
        by_connection: [],
        by_tool: [],
      },
    ],
    "GET /api/me/clans": [200, { clans: [], home_clan: null }],
    "GET /api/me/activity": [200, { events: [] }],
    "GET /api/me/timeline": [
      200,
      {
        timeline: [
          {
            at: "2026-09-12T15:00:00Z",
            subject_tag: "#20JJJ2CCRU",
            subject_name: "King Thing",
            kind: "battle_session",
            section: "battles",
            text: "Played a battle session.",
            facts: { battles: 3 },
          },
        ],
        seen_to: null,
      },
    ],
    // The Console's own place (2026-10-20): the window end it was sent.
    "POST /api/me/timeline/seen": (route) => [
      200,
      { seen_to: route.request().postDataJSON()?.to ?? null },
    ],
    "GET /api/me/requests": [200, { requests: [] }],
    "GET /api/me/connections": [200, { connections: [], refusals: [] }],
    "GET /api/me/gateways": [200, { gateways: [] }],
    "GET /api/me/feedback": [200, { feedback: [] }],
    "GET /api/me/verify": [200, { players: [] }],
    "GET /api/me/sessions": [
      200,
      { sessions: [{ id: "s1", current: true, from: "here" }] },
    ],
    "GET /api/public/status": [200, STATUS],
    "GET /api/public/stats": [
      200,
      { totals: { battles: 5861, players: 40, clans: 2 } },
    ],
    ...overrides,
  };
  return routes;
}

/** Wide, the rail stays in view as a long page scrolls (2026-10-20): its
 *  contents stick to the top of the window, so the foot is in reach at
 *  the bottom of the page as at the top. */
export async function railStaysInView(
  page: Page,
  foot = page
    .locator(".rail")
    .getByRole("button", { name: "Send feedback", exact: true }),
) {
  await expect(foot).toBeInViewport();
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  // The page must be long enough for this to say anything.
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(200);
  await expect(foot).toBeInViewport();
  const top = await page
    .locator(".rail__pin")
    .evaluate((el) => el.getBoundingClientRect().top);
  expect(top).toBeLessThanOrEqual(1);
}
