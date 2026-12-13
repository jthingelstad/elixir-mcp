import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

test("Timeline is usable without loading the MCP tool layer", () => {
  const src = new URL("../src/", import.meta.url);
  for (const name of readdirSync(src).filter((n) => n.endsWith(".mjs"))) {
    const text = readFileSync(new URL(name, src), "utf8");
    assert.doesNotMatch(
      text,
      /["'](?:@elixir-mcp\/tools|(?:\.\.\/)+tools)(?:\/|["'])/,
      name,
    );
  }
});
