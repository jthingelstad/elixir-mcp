import { test, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { CopyButton } from "../src/components/CopyButton.jsx";
const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
afterEach(() => {
  cleanup();
  if (original) Object.defineProperty(navigator, "clipboard", original);
  else delete navigator.clipboard;
});
const setup = (clipboard) => {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: clipboard,
  });
  const copied = vi.fn();
  render(
    <CopyButton label="Copy for a post" text="<a>Link</a>" onCopied={copied} />,
  );
  fireEvent.click(screen.getByRole("button"));
  return copied;
};
test("success waits for the clipboard", async () => {
  const pending = Promise.withResolvers();
  const writeText = vi.fn(() => pending.promise);
  const copied = setup({ writeText });
  expect(copied).not.toHaveBeenCalled();
  expect(writeText).toHaveBeenCalledWith("<a>Link</a>");
  pending.resolve();
  await screen.findByText("Copied");
  expect(copied).toHaveBeenCalledOnce();
});
test.each([
  undefined,
  {
    writeText: async () => {
      throw new Error("denied");
    },
  },
])(
  "missing or denied clipboard offers selectable markup",
  async (clipboard) => {
    const copied = setup(clipboard);
    const input = await screen.findByRole("textbox");
    input.focus();
    expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe(
      "<a>Link</a>",
    );
    expect(screen.queryByText("Copied")).toBeNull();
    expect(copied).not.toHaveBeenCalled();
  },
);
