/**
 * Sign in, and the two answers it used to collapse into one.
 *
 * "That link is expired or already used" was what a person saw whether
 * their link had really expired OR their access request was simply still
 * waiting. The second one sent them round a loop that could not work,
 * however many times they tried it.
 */
import { test, expect, vi, beforeEach, afterEach } from "vitest";
import {
  act,
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
} from "@testing-library/react";
import { SignIn } from "../src/views/SignIn.jsx";

function reply(status, body) {
  global.fetch = vi.fn(async () => ({
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }));
}

beforeEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.history.pushState({}, "", "/console/signin");
  reply(200, { ok: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function toCodeStep() {
  render(<SignIn onAuthed={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "j@x.com" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send sign-in email" }));
  return screen.findByLabelText("6-digit code");
}

test("the code step keeps both escapes: a wrong address and a spent code", async () => {
  await toCodeStep();
  expect(screen.getByText("Send another email")).toBeTruthy();
  fireEvent.click(screen.getByText("Use a different address"));
  // Back to the address, not stuck waiting for mail that is not coming.
  expect(screen.getByLabelText("Email")).toBeTruthy();
});

test("a waiting access request is not reported as a bad code", async () => {
  const input = await toCodeStep();
  reply(403, { error: "not_approved", status: "requested" });
  fireEvent.change(input, { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByText("Account access is unavailable")).toBeTruthy();
  expect(screen.getByText(/cannot sign in/)).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Contact Elixir" }).getAttribute("href"),
  ).toBe("mailto:admin@poapkings.com");
  // And it does not tell them to try again, because trying again cannot work.
  expect(screen.queryByText("Wrong or expired code.")).toBeNull();
});

test("a genuinely wrong code still says so, on the code step", async () => {
  const input = await toCodeStep();
  reply(400, { error: "invalid_or_expired" });
  fireEvent.change(input, { target: { value: "000000" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByText("Wrong or expired code.")).toBeTruthy();
  expect(screen.getByLabelText("6-digit code")).toBeTruthy();
});

test("a caller over the hourly code limit is told to wait, not that the code is wrong", async () => {
  const input = await toCodeStep();
  reply(400, { error: "invalid_or_expired", reason: "too_many_tries" });
  fireEvent.change(input, { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(
    await screen.findByText(
      "Too many wrong codes today. Use the link in the email, or try again tomorrow.",
    ),
  ).toBeTruthy();
  expect(screen.queryByText("Wrong or expired code.")).toBeNull();
});

test("an expired magic link says nothing is wrong with the account", async () => {
  // takeLoginToken memoises: it must capture the credential before
  // main.jsx scrubs it and hand the same answer to the view afterwards.
  // A fresh module registry is the only way to arrive with a token twice
  // in one file.
  vi.resetModules();
  const { SignIn: Fresh } = await import("../src/views/SignIn.jsx");
  // The link's own form since #129: the token rides the fragment.
  window.history.pushState({}, "", "/console/signin#login_token=deadbeef");
  reply(400, { error: "invalid_or_expired" });
  render(<Fresh onAuthed={vi.fn()} />);
  expect(global.fetch.mock.calls[0][1].body).toContain("deadbeef");
  expect(window.location.hash).toBe("");
  expect(
    await screen.findByText("That link is expired or already used"),
  ).toBeTruthy();
  expect(screen.getByText(/Nothing is wrong with your account/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Start again" }));
  expect(screen.getByLabelText("Email")).toBeTruthy();
});

test("both public signup and legacy request links use the same email verification door", () => {
  for (const query of ["signup", "request"]) {
    cleanup();
    window.history.pushState({}, "", `/console/signin?${query}`);
    render(<SignIn onAuthed={vi.fn()} />);
    expect(
      screen.getByRole("heading", { name: "Create your Elixir account" }),
    ).toBeTruthy();
    expect(screen.getByLabelText("Email")).toBeTruthy();
    expect(screen.getByLabelText("Your player tag (optional)")).toBeTruthy();
    expect(screen.getByText(/We’ll email you a sign-in link/)).toBeTruthy();
  }
});

test("failed email delivery stays on the email form and can be retried", async () => {
  render(<SignIn onAuthed={vi.fn()} />);
  reply(503, { error: "unavailable" });
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "new@example.com" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send sign-in email" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByLabelText("Email")).toBeTruthy();
  expect(screen.queryByText("Check your email")).toBeNull();
  reply(200, { ok: true });
  fireEvent.click(screen.getByRole("button", { name: "Send sign-in email" }));
  expect(await screen.findByLabelText("6-digit code")).toBeTruthy();
});

test("a double submission while delivery is pending sends one email request", async () => {
  let finish;
  global.fetch = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(<SignIn onAuthed={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "new@example.com" },
  });
  const form = screen.getByLabelText("Email").closest("form");
  fireEvent.submit(form);
  fireEvent.submit(form);
  // The page's Turnstile token is there as the form is drawn
  // (test/setup-turnstile.js), so the first press sends at once.
  await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
  fireEvent.submit(form);
  expect(global.fetch).toHaveBeenCalledTimes(1);
  finish({
    ok: true,
    status: 200,
    json: async () => ({ ok: true }),
    text: async () => JSON.stringify({ ok: true }),
  });
  expect(await screen.findByLabelText("6-digit code")).toBeTruthy();
});

test("signup discloses mail choices and links the privacy policy", () => {
  render(<SignIn onAuthed={vi.fn()} />);
  expect(screen.getByLabelText("Send me Elixir product news").checked).toBe(
    true,
  );
  expect(screen.getByText(/your digest has its own off switch/)).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Privacy" }).getAttribute("href"),
  ).toBe("/docs/privacy");
});

test("an interrupted magic-link response offers recovery without calling the link expired", async () => {
  vi.resetModules();
  const { SignIn: Fresh } = await import("../src/views/SignIn.jsx");
  window.history.pushState({}, "", "/console/signin#login_token=temporary");
  reply(503, { error: "unavailable" });
  render(<Fresh onAuthed={vi.fn()} />);
  expect(await screen.findByText("Sign-in did not finish")).toBeTruthy();
  expect(screen.queryByText("That link is expired or already used")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Start again" }));
  expect(screen.getByLabelText("Email")).toBeTruthy();
});

test("an unchecked new-account choice survives interruption, remount and resend; proof clears only the form draft", async () => {
  const requests = [];
  let fail = true;
  const done = vi.fn();
  global.fetch = vi.fn(async (path, init) => {
    const body = JSON.parse(init.body);
    if (path === "/api/auth") requests.push(body);
    const status = fail ? 503 : 200;
    return {
      ok: status === 200,
      status,
      json: async () =>
        fail ? { message: "Mail request interrupted." } : { ok: true },
      text: async () =>
        JSON.stringify(
          fail ? { message: "Mail request interrupted." } : { ok: true },
        ),
    };
  });
  render(<SignIn onAuthed={done} />);
  const choice = screen.getByLabelText("Send me Elixir product news");
  expect(choice.checked).toBe(true);
  fireEvent.click(choice);
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "fixture@example.com" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send sign-in email" }));
  expect(await screen.findByText("Mail request interrupted.")).toBeTruthy();
  cleanup();
  fail = false;
  render(<SignIn onAuthed={done} />);
  expect(screen.getByLabelText("Send me Elixir product news").checked).toBe(
    false,
  );
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "fixture@example.com" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send sign-in email" }));
  await screen.findByLabelText("6-digit code");
  fireEvent.click(screen.getByText("Send another email"));
  await waitFor(() => expect(requests).toHaveLength(3));
  // The browser's zone rides each request; a new account opens on it.
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  expect(requests).toEqual(
    Array(3).fill({
      email: "fixture@example.com",
      newsletter_opt_in: false,
      ...(zone ? { timezone: zone } : {}),
      // One page token serves the resend (test/setup-turnstile.js).
      turnstile_token: "test-turnstile-token",
      // How long the widget held the button, for the door's log.
      turnstile_wait_ms: expect.any(Number),
    }),
  );
  fireEvent.change(screen.getByLabelText("6-digit code"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  cleanup();
  render(<SignIn onAuthed={vi.fn()} />);
  expect(screen.getByLabelText("Send me Elixir product news").checked).toBe(
    true,
  );
});

// The signup form's optional player tag (2026-10-12).
test("plain sign-in asks for no tag; New here? opens the signup form with one", () => {
  render(<SignIn onAuthed={vi.fn()} />);
  expect(screen.queryByLabelText("Your player tag (optional)")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Create an account" }));
  expect(
    screen.getByRole("heading", { name: "Create your Elixir account" }),
  ).toBeTruthy();
  expect(screen.getByLabelText("Your player tag (optional)")).toBeTruthy();
});

test("signup sends the tag with the email; a refused tag is a form error, not a code step", async () => {
  window.history.pushState({}, "", "/console/signin?signup");
  const sent = [];
  global.fetch = vi.fn(async (path, init) => {
    sent.push(JSON.parse(init.body));
    return {
      ok: false,
      status: 400,
      json: async () => ({ error: "invalid_tag" }),
      text: async () => JSON.stringify({ error: "invalid_tag" }),
    };
  });
  render(<SignIn onAuthed={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "new@example.com" },
  });
  fireEvent.change(screen.getByLabelText("Your player tag (optional)"), {
    target: { value: " #0pjcljyp " },
  });
  fireEvent.click(screen.getByLabelText("Yes"));
  fireEvent.click(screen.getByRole("button", { name: "Send sign-in email" }));
  expect(
    await screen.findByText(/doesn't look like a player tag/),
  ).toBeTruthy();
  expect(sent[0].player_tag).toBe("#0pjcljyp");
  expect(screen.queryByLabelText("6-digit code")).toBeNull();
  expect(screen.getByLabelText("Your player tag (optional)")).toBeTruthy();
});

test("an empty tag is not sent, and a new account's landing reaches onAuthed", async () => {
  window.history.pushState({}, "", "/console/signin?signup");
  const sent = [];
  const done = vi.fn();
  global.fetch = vi.fn(async (path, init) => {
    sent.push([path, JSON.parse(init.body)]);
    const body =
      path === "/api/auth/code"
        ? { authenticated: true, new_account: { player_tag: null } }
        : { ok: true };
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  });
  render(<SignIn onAuthed={done} />);
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "new@example.com" },
  });
  fireEvent.change(screen.getByLabelText("Your player tag (optional)"), {
    target: { value: "   " },
  });
  fireEvent.click(screen.getByLabelText("Yes"));
  fireEvent.click(screen.getByRole("button", { name: "Send sign-in email" }));
  const code = await screen.findByLabelText("6-digit code");
  expect("player_tag" in sent[0][1]).toBe(false);
  expect(sent[0][1].age_13).toBe(true);
  fireEvent.change(code, { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await waitFor(() => expect(done).toHaveBeenCalledWith({ player_tag: null }));
});

// Social slice 5 (#763): signup asks "Are you 13 or older?". A "no" sends
// nothing at all; plain sign-in asks nothing and sends no answer.
test("a no to the 13-or-older question sends nothing and says so", async () => {
  window.history.pushState({}, "", "/console/signin?signup");
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  global.fetch = vi.fn();
  render(<SignIn onAuthed={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "young@example.com" },
  });
  fireEvent.click(screen.getByLabelText("No"));
  expect(screen.getByText(/Nothing was sent or saved/)).toBeTruthy();
  const send = screen.getByRole("button", { name: "Send sign-in email" });
  expect(send.disabled).toBe(true);
  fireEvent.submit(send.closest("form"));
  // Run the faked clock past every Turnstile bound, then look.
  await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
  expect(global.fetch).not.toHaveBeenCalled();
});

test("plain sign-in sends no answer; a proof for a new address comes back to the question", async () => {
  window.history.pushState({}, "", "/console/signin");
  const sent = [];
  const done = vi.fn();
  global.fetch = vi.fn(async (path, init) => {
    sent.push([path, JSON.parse(init.body)]);
    const [status, body] =
      path === "/api/auth/code"
        ? [403, { error: "age_attestation_required" }]
        : [200, { ok: true }];
    return {
      ok: status === 200,
      status,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  });
  render(<SignIn onAuthed={done} />);
  expect(screen.queryByText("Are you 13 or older?")).toBeNull();
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "brand-new@example.com" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send sign-in email" }));
  const code = await screen.findByLabelText("6-digit code");
  expect("age_13" in sent[0][1]).toBe(false);
  fireEvent.change(code, { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(
    await screen.findByText(/no Elixir account for that address yet/),
  ).toBeTruthy();
  expect(screen.getByText("Are you 13 or older?")).toBeTruthy();
  expect(screen.getByLabelText("Email").value).toBe("brand-new@example.com");
  expect(done).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("Yes"));
  fireEvent.click(screen.getByRole("button", { name: "Send sign-in email" }));
  await waitFor(() => expect(sent.length).toBe(3));
  expect(sent[2]).toEqual([
    "/api/auth",
    expect.objectContaining({ email: "brand-new@example.com", age_13: true }),
  ]);
});
