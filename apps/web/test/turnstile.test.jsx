/**
 * Turnstile on the sign-in form (src/turnstile.js, since 2026-12-02): the
 * widget is drawn with the form and always shown, the button follows the
 * widget rather than a clock, a check that can't run is said before any
 * press, and the mode decides whether the button then comes free.
 */
import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  act,
  render,
  screen,
  fireEvent,
  cleanup,
} from "@testing-library/react";
import { SignIn } from "../src/views/SignIn.jsx";
import {
  ASKING,
  BLOCKED,
  CHECKING,
  FINAL_ERRORS,
  GIVE_UP_MS,
  makeTurnstile,
  resetTurnstileScript,
  STILL,
  STUCK,
  TURNSTILE_REFUSED,
  TURNSTILE_RETRY_INTERVAL_MS,
  TURNSTILE_SCRIPT_URL,
  TURNSTILE_SITE_KEY,
  UNSUPPORTED,
} from "../src/turnstile.js";

/** A page whose script tags we load (or fail) by hand, and a Turnstile
 *  whose answers we give by hand. */
function fakePage() {
  const scripts = [];
  const win = {};
  const doc = {
    createElement: () => ({}),
    head: { appendChild: (s) => scripts.push(s) },
  };
  const widgets = [];
  const api = {
    render: vi.fn((el, options) => {
      widgets.push({ el, options });
      return `w${widgets.length}`;
    }),
    reset: vi.fn(),
    remove: vi.fn(),
  };
  const load = (withApi = true) => {
    if (withApi) win.turnstile = api;
    win.elixirTurnstileReady();
  };
  const last = () => widgets.at(-1).options;
  return { scripts, win, doc, api, widgets, load, last };
}

/** One form's widget, with the clock faked: `mode` is the server's. */
function form({ mode = "observe" } = {}) {
  const page = fakePage();
  const box = { mode };
  const ts = makeTurnstile({
    hold: () => box.mode !== "observe",
    win: page.win,
    doc: page.doc,
  });
  const slot = {};
  ts.attach(slot);
  return { page, ts, box, slot };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  resetTurnstileScript();
  vi.useFakeTimers({ now: 1_000_000 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  cleanup();
});

test("the widget is drawn with the form, always shown, as wide as the form, and retries on its own", async () => {
  const { page } = form();
  expect(page.scripts.map((s) => s.src)).toEqual([TURNSTILE_SCRIPT_URL]);
  expect(TURNSTILE_SCRIPT_URL).toBe(
    "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=elixirTurnstileReady",
  );
  page.load();
  await settle();
  expect(page.api.render).toHaveBeenCalledOnce();
  expect(page.last()).toMatchObject({
    sitekey: TURNSTILE_SITE_KEY,
    action: "signin",
    // Cloudflare's default and "the best option for most implementations".
    appearance: "always",
    size: "flexible",
    "refresh-expired": "auto",
    retry: "auto",
    "retry-interval": 2_000,
    "response-field": false,
  });
  expect(TURNSTILE_RETRY_INTERVAL_MS).toBeLessThan(GIVE_UP_MS);
  // Falsy: Cloudflare goes on retrying.
  expect(page.last()["error-callback"]("600010")).toBeFalsy();
  // A second form on the page shares the one script.
  makeTurnstile({ win: page.win, doc: page.doc }).attach({});
  expect(page.scripts).toHaveLength(1);
});

test("the site key is the server's, and so are the action the relay checks and the refused sentence", () => {
  const server = readFileSync(
    path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../../packages/auth/src/turnstile.mjs",
    ),
    "utf8",
  );
  expect(server).toContain(
    `TURNSTILE_SITE_KEY = ${JSON.stringify(TURNSTILE_SITE_KEY)}`,
  );
  expect(server).toContain(
    `TURNSTILE_RETRY_INTERVAL_MS = ${TURNSTILE_RETRY_INTERVAL_MS};`,
  );
  expect(server).toMatch(
    /TURNSTILE_ACTIONS = Object\.freeze\(\{\s+web: "signin",/,
  );
  // The refused sentence, word for word and with its curly apostrophes.
  expect(server).toContain(
    `TURNSTILE_REFUSED_MESSAGE =\n  ${JSON.stringify(TURNSTILE_REFUSED)};`,
  );
  expect(TURNSTILE_REFUSED).toBe(
    "We couldn’t confirm you’re not a bot. Reload the page and try again.",
  );
  // The widget's words and bounds: the OAuth email step draws the server's.
  const flat = server.replace(/\n\s+/g, " ");
  const pairs = {
    TURNSTILE_CHECKING: CHECKING,
    TURNSTILE_ASKING: ASKING,
    TURNSTILE_BLOCKED: BLOCKED,
    TURNSTILE_UNSUPPORTED: UNSUPPORTED,
    TURNSTILE_STUCK: STUCK,
    TURNSTILE_STILL: STILL,
  };
  for (const [name, words] of Object.entries(pairs))
    expect(flat).toContain(`${name} = ${JSON.stringify(words)};`);
  expect(server).toContain(`TURNSTILE_GIVE_UP_MS = ${GIVE_UP_MS};`);
  for (const code of FINAL_ERRORS) expect(server).toContain(`"${code}"`);
});

test("the sentences are the ones the owner accepted, word for word", () => {
  expect(CHECKING).toBe("Checking your browser…");
  expect(ASKING).toBe("Check the box above to continue.");
  expect(BLOCKED).toBe(
    "Your browser didn’t load the check that confirms you’re not a bot. If you use a content or ad blocker, turn it off for this site and reload the page, or try another browser.",
  );
  expect(UNSUPPORTED).toBe(
    "This browser can’t run the check that confirms you’re not a bot. Try another browser.",
  );
  expect(STUCK).toBe(
    "The check that confirms you’re not a bot didn’t finish. Reload the page to try again, or try another browser.",
  );
  expect(STILL).toBe(" You can still sign in.");
});

test("the button is held, with a word under the widget, until the widget gives a token; no clock sends without one", async () => {
  const { page, ts } = form();
  expect(ts.view()).toEqual({
    free: false,
    note: { kind: "wait", text: CHECKING },
    slotOn: true,
  });
  expect(ts.fields()).toBe(null);
  page.load();
  await vi.advanceTimersByTimeAsync(4_300);
  expect(ts.fields()).toBe(null);
  page.last().callback("a-token");
  expect(ts.view()).toMatchObject({ free: true, note: null });
  await vi.advanceTimersByTimeAsync(60_000);
  // How long the widget held the button, from the form being drawn.
  expect(ts.fields()).toEqual({ token: "a-token", waitedMs: 4_300 });
});

test("a retryable error keeps the button held, and is forgotten once the retry brings a token", async () => {
  const { page, ts } = form();
  page.load();
  await settle();
  page.last()["error-callback"]("600010");
  expect(ts.view()).toMatchObject({
    free: false,
    note: { kind: "wait", text: CHECKING },
  });
  await vi.advanceTimersByTimeAsync(2_500);
  page.last().callback("after-retry");
  expect(ts.fields()).toEqual({ token: "after-retry", waitedMs: 2_500 });
});

test("a retryable error after a token gets a wait of its own, so a retry that stalls is said", async () => {
  const { page, ts } = form();
  page.load();
  await settle();
  page.last().callback("first");
  await vi.advanceTimersByTimeAsync(2 * GIVE_UP_MS);
  expect(ts.view().free).toBe(true);
  page.last()["error-callback"]("600010");
  expect(ts.view()).toMatchObject({
    free: false,
    note: { kind: "wait", text: CHECKING },
  });
  await vi.advanceTimersByTimeAsync(GIVE_UP_MS);
  // Not "Checking your browser…" for ever.
  expect(ts.view()).toMatchObject({
    free: true,
    note: { kind: "wait", text: STUCK + STILL },
  });
});

test("errors that keep coming do not push the end away: the first wait still runs out", async () => {
  const { page, ts } = form();
  page.load();
  await settle();
  for (
    let waited = 0;
    waited < GIVE_UP_MS + TURNSTILE_RETRY_INTERVAL_MS;
    waited += TURNSTILE_RETRY_INTERVAL_MS
  ) {
    page.last()["error-callback"]("600010");
    await vi.advanceTimersByTimeAsync(TURNSTILE_RETRY_INTERVAL_MS);
  }
  expect(ts.view().note.text).toBe(STUCK + STILL);
});

test("a checkbox that shows after the wait ran out is asked for, not called a failure", async () => {
  const { page, ts } = form();
  page.load();
  await vi.advanceTimersByTimeAsync(GIVE_UP_MS);
  expect(ts.view().note.text).toBe(STUCK + STILL);
  page.last()["before-interactive-callback"]();
  expect(ts.view()).toMatchObject({
    free: false,
    note: { kind: "wait", text: ASKING },
  });
  await vi.advanceTimersByTimeAsync(10 * GIVE_UP_MS);
  expect(ts.view().note.text).toBe(ASKING);
  page.last()["after-interactive-callback"]();
  await vi.advanceTimersByTimeAsync(GIVE_UP_MS);
  // And the wait runs again once the checkbox is gone.
  expect(ts.view().note.text).toBe(STUCK + STILL);
});

test("while a checkbox shows the page asks for it, and never gives up on the person", async () => {
  const { page, ts } = form();
  page.load();
  await settle();
  page.last()["before-interactive-callback"]();
  expect(ts.view().note).toEqual({ kind: "wait", text: ASKING });
  await vi.advanceTimersByTimeAsync(10 * GIVE_UP_MS);
  expect(ts.view()).toMatchObject({
    free: false,
    note: { kind: "wait", text: ASKING },
  });
  page.last()["after-interactive-callback"]();
  expect(ts.view().note.text).toBe(CHECKING);
  page.last().callback("answered");
  expect(ts.view().free).toBe(true);
});

test("observe: a check that cannot run is said before any press, and the button comes free with the reason", async () => {
  const blocked = form();
  await vi.advanceTimersByTimeAsync(3_500);
  blocked.page.scripts[0].onerror();
  await settle();
  expect(blocked.ts.view()).toEqual({
    free: true,
    note: { kind: "wait", text: BLOCKED + STILL },
    // No room kept for a widget that did not come.
    slotOn: false,
  });
  expect(blocked.ts.fields()).toEqual({
    token: "",
    waitedMs: 3_500,
    reason: "script-blocked",
  });

  resetTurnstileScript();
  const empty = form();
  empty.page.load(false);
  await settle();
  expect(empty.ts.view().note.text).toBe(BLOCKED + STILL);
  expect(empty.ts.fields().reason).toBe("script-empty");

  resetTurnstileScript();
  const unsupported = form();
  unsupported.page.load();
  await settle();
  unsupported.page.last()["unsupported-callback"]();
  expect(unsupported.ts.view().note.text).toBe(UNSUPPORTED + STILL);
  expect(unsupported.ts.fields().reason).toBe("unsupported");

  for (const code of FINAL_ERRORS) {
    resetTurnstileScript();
    const page = form();
    page.page.load();
    await settle();
    page.page.last()["error-callback"](code);
    expect(page.ts.view()).toMatchObject({
      free: true,
      note: { kind: "wait", text: STUCK + STILL },
      slotOn: true,
    });
    expect(page.ts.fields().reason).toBe(`error:${code}`);
  }
});

test("a widget that gives nothing in fifteen seconds is said too, by what it was doing; a late token is taken", async () => {
  const never = form();
  await vi.advanceTimersByTimeAsync(GIVE_UP_MS - 1);
  expect(never.ts.view().free).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(never.ts.view().note.text).toBe(BLOCKED + STILL);
  expect(never.ts.fields()).toEqual({
    token: "",
    waitedMs: GIVE_UP_MS,
    reason: "loading-timeout",
  });

  resetTurnstileScript();
  const quiet = form();
  quiet.page.load();
  await vi.advanceTimersByTimeAsync(GIVE_UP_MS);
  expect(quiet.ts.view().note.text).toBe(STUCK + STILL);
  expect(quiet.ts.fields().reason).toBe("solving-timeout");

  resetTurnstileScript();
  const failing = form();
  failing.page.load();
  await settle();
  failing.page.last()["error-callback"]("600010");
  await vi.advanceTimersByTimeAsync(3_000);
  failing.page.last()["error-callback"]("300030");
  await vi.advanceTimersByTimeAsync(GIVE_UP_MS);
  // The last error is the reason.
  expect(failing.ts.fields().reason).toBe("error:300030");
  failing.page.last().callback("a-late-token");
  expect(failing.ts.view().note).toBe(null);
  expect(failing.ts.fields().token).toBe("a-late-token");
});

test("enforce: with no token the button stays held and the page says what to do, as an error", async () => {
  const blocked = form({ mode: "enforce" });
  blocked.page.scripts[0].onerror();
  await settle();
  expect(blocked.ts.view()).toMatchObject({
    free: false,
    note: { kind: "stop", text: BLOCKED },
  });
  expect(blocked.ts.fields()).toBe(null);

  resetTurnstileScript();
  const stuck = form({ mode: "enforce" });
  stuck.page.load();
  await vi.advanceTimersByTimeAsync(GIVE_UP_MS);
  expect(stuck.ts.view()).toMatchObject({
    free: false,
    note: { kind: "stop", text: STUCK },
  });
  // A token that comes later frees it.
  stuck.page.last().callback("a-late-token");
  expect(stuck.ts.fields()).toEqual({
    token: "a-late-token",
    waitedMs: GIVE_UP_MS,
  });

  // The mode arriving after the form was drawn moves the button with it.
  resetTurnstileScript();
  const moving = form({ mode: null });
  moving.page.scripts[0].onerror();
  await settle();
  expect(moving.ts.view().free).toBe(false);
  moving.ts.follow(() => false);
  expect(moving.ts.view().free).toBe(true);
});

test("a token that expires holds the button again until the widget's own refresh", async () => {
  const { page, ts } = form();
  page.load();
  await settle();
  page.last().callback("a-token");
  await vi.advanceTimersByTimeAsync(300_000);
  page.last()["expired-callback"]();
  expect(ts.view()).toMatchObject({
    free: false,
    note: { kind: "wait", text: CHECKING },
  });
  expect(ts.fields()).toBe(null);
  page.last().callback("a-new-token");
  expect(ts.fields().token).toBe("a-new-token");
});

test("a send spends the token: the widget is reset and the button held until the new one", async () => {
  const { page, ts } = form();
  page.load();
  await settle();
  page.last().callback("tok-1");
  const fields = ts.fields();
  ts.sent("a@x.com", fields);
  expect(page.api.reset).toHaveBeenCalledWith("w1");
  expect(ts.view().free).toBe(false);
  expect(ts.fields()).toBe(null);
  await vi.advanceTimersByTimeAsync(900);
  page.last().callback("tok-2");
  // The wait is the widget's since its reset.
  expect(ts.fields()).toEqual({ token: "tok-2", waitedMs: 900 });
});

test("Send another email reuses the sent token for three sends and 270 seconds, for that address only", async () => {
  const { page, ts } = form();
  page.load();
  await settle();
  page.last().callback("tok-1");
  ts.sent("A@x.com", ts.fields());
  expect(ts.reuse("b@x.com")).toBe(null);
  expect(ts.reuse(" a@x.com ")).toEqual({ token: "tok-1", waitedMs: 0 });
  expect(ts.reuse("a@x.com")).toEqual({ token: "tok-1", waitedMs: 0 });
  // A fourth send needs a new token: the form, with its widget.
  expect(ts.reuse("a@x.com")).toBe(null);

  page.last().callback("tok-2");
  ts.sent("a@x.com", ts.fields());
  await vi.advanceTimersByTimeAsync(270_000);
  expect(ts.reuse("a@x.com")).toBe(null);
});

test("a send with no token is sent again with its reason only where nobody is refused", async () => {
  const observe = form();
  observe.page.scripts[0].onerror();
  await settle();
  observe.ts.sent("a@x.com", observe.ts.fields());
  expect(observe.ts.reuse("a@x.com")).toEqual({
    token: "",
    waitedMs: 0,
    reason: "script-blocked",
  });
  observe.box.mode = "enforce";
  expect(observe.ts.reuse("a@x.com")).toBe(null);
});

test("a widget whose form left the page is removed, and the next form draws a new one", async () => {
  const { page, ts } = form();
  page.load();
  await settle();
  page.last().callback("tok-1");
  ts.attach(null);
  expect(page.api.remove).toHaveBeenCalledWith("w1");
  const next = {};
  ts.attach(next);
  expect(page.widgets.at(-1).el).toBe(next);
  expect(ts.view().free).toBe(false);
  page.last().callback("tok-2");
  expect(ts.fields().token).toBe("tok-2");
});

// The form itself: the button, the words and the request.

function replyWith(status, body) {
  const requests = [];
  global.fetch = vi.fn(async (p, init) => {
    if (p === "/api/auth") requests.push(JSON.parse(init.body));
    return {
      ok: status < 400,
      status,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  });
  return requests;
}

/** A Turnstile on the page whose widget answers only when told. */
function handTurnstile() {
  const drawn = [];
  window.turnstile = {
    render: (_el, o) => {
      drawn.push(o);
      return `w${drawn.length}`;
    },
    reset: vi.fn(),
    remove: () => {},
  };
  return { last: () => drawn.at(-1), drawn };
}

const sendButton = () =>
  screen.getByRole("button", { name: /Send sign-in email|Sending…/ });

test("the form holds its button with Checking your browser… until the token, then a press sends at once", async () => {
  const widget = handTurnstile();
  const requests = replyWith(200, { ok: true });
  render(<SignIn onAuthed={vi.fn()} turnstileMode="observe" />);
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "a@x.com" },
  });
  expect(sendButton().disabled).toBe(true);
  expect(screen.getByRole("status").textContent).toBe(CHECKING);
  // A press of Return while held sends nothing, however long it waits.
  fireEvent.submit(sendButton().closest("form"));
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(requests).toHaveLength(0);
  act(() => widget.last().callback("a-token"));
  expect(sendButton().disabled).toBe(false);
  expect(screen.queryByText(CHECKING)).toBeNull();
  fireEvent.click(sendButton());
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    turnstile_token: "a-token",
    turnstile_wait_ms: 10_000,
  });
  expect(requests[0]).not.toHaveProperty("turnstile_reason");
});

test("observe: a blocked script is said before any press, and the form still sends, saying why", async () => {
  delete window.turnstile;
  vi.spyOn(document.head, "appendChild").mockImplementation((script) => {
    queueMicrotask(() => script.onerror?.());
    return script;
  });
  const requests = replyWith(200, { ok: true });
  render(<SignIn onAuthed={vi.fn()} turnstileMode="observe" />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByRole("status").textContent).toBe(BLOCKED + STILL);
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "a@x.com" },
  });
  expect(sendButton().disabled).toBe(false);
  fireEvent.click(sendButton());
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(requests).toHaveLength(1);
  expect(requests[0]).not.toHaveProperty("turnstile_token");
  expect(requests[0].turnstile_reason).toBe("script-blocked");
  expect(screen.getByLabelText("6-digit code")).toBeTruthy();
});

for (const mode of ["enforce", undefined]) {
  test(`${mode ?? "an unknown mode"}: a blocked script is said as an error and the button stays held`, async () => {
    delete window.turnstile;
    vi.spyOn(document.head, "appendChild").mockImplementation((script) => {
      queueMicrotask(() => script.onerror?.());
      return script;
    });
    const requests = replyWith(200, { ok: true });
    render(<SignIn onAuthed={vi.fn()} turnstileMode={mode} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByRole("alert").textContent).toBe(BLOCKED);
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "a@x.com" },
    });
    expect(sendButton().disabled).toBe(true);
    fireEvent.submit(sendButton().closest("form"));
    await act(() => vi.advanceTimersByTimeAsync(GIVE_UP_MS));
    expect(requests).toHaveLength(0);
  });
}

test("a checkbox is asked for under the widget, and answering it frees the button", async () => {
  const widget = handTurnstile();
  const requests = replyWith(200, { ok: true });
  render(<SignIn onAuthed={vi.fn()} turnstileMode="enforce" />);
  act(() => widget.last()["before-interactive-callback"]());
  expect(screen.getByRole("status").textContent).toBe(ASKING);
  await act(() => vi.advanceTimersByTimeAsync(5 * GIVE_UP_MS));
  expect(screen.getByRole("status").textContent).toBe(ASKING);
  act(() => {
    widget.last()["after-interactive-callback"]();
    widget.last().callback("clicked");
  });
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "a@x.com" },
  });
  fireEvent.click(sendButton());
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(requests.map((r) => r.turnstile_token)).toEqual(["clicked"]);
});

test("one press, one request: a failed send resets the widget and holds the button until the new token", async () => {
  const widget = handTurnstile();
  const requests = replyWith(503, { error: "unavailable" });
  render(<SignIn onAuthed={vi.fn()} turnstileMode="observe" />);
  act(() => widget.last().callback("tok-1"));
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "a@x.com" },
  });
  fireEvent.click(sendButton());
  fireEvent.click(sendButton());
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(requests).toHaveLength(1);
  expect(window.turnstile.reset).toHaveBeenCalledWith("w1");
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(sendButton().disabled).toBe(true);
  act(() => widget.last().callback("tok-2"));
  replyWith(200, { ok: true });
  const next = global.fetch;
  fireEvent.click(sendButton());
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(JSON.parse(next.mock.calls[0][1].body).turnstile_token).toBe("tok-2");
});

test("Send another email reuses the token while the relay takes it; past that it is the form again, address kept", async () => {
  const widget = handTurnstile();
  const requests = replyWith(200, { ok: true });
  render(<SignIn onAuthed={vi.fn()} turnstileMode="observe" />);
  act(() => widget.last().callback("tok-1"));
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "a@x.com" },
  });
  fireEvent.click(sendButton());
  await act(() => vi.advanceTimersByTimeAsync(0));
  fireEvent.click(screen.getByText("Send another email"));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(requests.map((r) => [r.turnstile_token, r.turnstile_wait_ms])).toEqual(
    [
      ["tok-1", 0],
      ["tok-1", 0],
    ],
  );
  await act(() => vi.advanceTimersByTimeAsync(270_000));
  fireEvent.click(screen.getByText("Send another email"));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(requests).toHaveLength(2);
  expect(screen.getByLabelText("Email").value).toBe("a@x.com");
  // A new widget, and the button held until it answers.
  expect(widget.drawn).toHaveLength(2);
  expect(sendButton().disabled).toBe(true);
  act(() => widget.last().callback("tok-2"));
  fireEvent.click(sendButton());
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(requests.at(-1).turnstile_token).toBe("tok-2");
});

test("a send the server refuses for want of a token says so", async () => {
  const requests = replyWith(403, {
    error: "turnstile_failed",
    message: "server text",
  });
  render(<SignIn onAuthed={vi.fn()} turnstileMode="enforce" />);
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "a@x.com" },
  });
  fireEvent.click(sendButton());
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByText(TURNSTILE_REFUSED)).toBeTruthy();
  expect(requests).toHaveLength(1);
  expect(requests[0].turnstile_token).toBe("test-turnstile-token");
  expect(screen.queryByLabelText("6-digit code")).toBeNull();
});

test("off: no widget, the button is free, and a send carries no Turnstile fields", async () => {
  const widget = handTurnstile();
  const requests = replyWith(200, { ok: true });
  render(<SignIn onAuthed={vi.fn()} turnstileMode="off" />);
  expect(widget.drawn).toHaveLength(0);
  expect(screen.queryByText(CHECKING)).toBeNull();
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "a@x.com" },
  });
  fireEvent.click(sendButton());
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(
    Object.keys(requests[0]).filter((k) => k.startsWith("turnstile")),
  ).toEqual([]);
});
