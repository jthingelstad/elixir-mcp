/**
 * Every test page has a Turnstile that answers as it is drawn, as
 * Cloudflare's script would on a person's browser a moment later; jsdom
 * never loads the real one. The answer comes inside the render, so a
 * form's button is free by the time the test presses it.
 * test/turnstile.test.jsx takes it away to test the holds and failures.
 */
import { beforeEach } from "vitest";

beforeEach(() => {
  // Server-render tests run without a window, and load no script anyway.
  if (typeof window === "undefined") return;
  // A reset (after a send spent the token) answers again, as the real
  // widget does with a new token.
  let drawn = null;
  window.turnstile = {
    render: (_el, options) => {
      drawn = options;
      options.callback("test-turnstile-token");
      return "test-widget";
    },
    reset: () => drawn?.callback("test-turnstile-token"),
    remove: () => {
      drawn = null;
    },
  };
});
