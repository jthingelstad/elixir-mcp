/**
 * The Anthropic client on a clan's own key, over a scripted fetch: the
 * request's shape (the key in its header, one forced tool), the answer
 * read from the tool call, refusals kept in Anthropic's own words, and a
 * trace entry that carries time and tokens, never the key or the words.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ANTHROPIC_VERSION,
  MODEL_TIMEOUT_MS,
  THINKING_ROOM,
  createAnthropicClient,
} from "@elixir-mcp/clan/anthropic.mjs";
import { current, summarize, withTrace } from "@elixir-mcp/clan/trace.mjs";

const KEY = `sk-ant-api03-${"k".repeat(40)}`;
const TOOL = {
  name: "write_pitch",
  description: "d",
  input_schema: { type: "object" },
};
const reply = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

test("anthropic: a message asks for one tool call on the clan's key, timed without the key or the words", async () => {
  const seen = [];
  const client = createAnthropicClient({
    url: "https://anthropic.test",
    fetch: async (url, init) => {
      seen.push({ url, init });
      return reply(200, {
        model: "claude-sonnet-5",
        stop_reason: "tool_use",
        usage: { input_tokens: 500, output_tokens: 120 },
        content: [
          { type: "text", text: "Here it is." },
          { type: "tool_use", name: "write_pitch", input: { tagline: "Hi" } },
        ],
      });
    },
  });
  const summary = await withTrace({ http: "POST /x" }, async () => {
    const r = await client.write(KEY, {
      model: "claude-sonnet-5",
      system: "SYSTEM WORDS",
      prompt: "PROMPT WORDS",
      tool: TOOL,
      max_tokens: 1200,
    });
    assert.equal(r.ok, true);
    assert.deepEqual(r.input, { tagline: "Hi" });
    assert.equal(r.usage.output_tokens, 120);
    return summarize(current(), 200);
  });
  const { url, init } = seen[0];
  assert.equal(url, "https://anthropic.test/v1/messages");
  assert.equal(init.headers["x-api-key"], KEY);
  assert.equal(init.headers["anthropic-version"], ANTHROPIC_VERSION);
  const body = JSON.parse(init.body);
  // Never forced: Claude Opus 5.6 refuses a forced tool_choice with a 400.
  assert.deepEqual(body.tool_choice, {
    type: "auto",
    disable_parallel_tool_use: true,
  });
  assert.match(body.system[0].text, /^SYSTEM WORDS\n\n/);
  assert.match(body.system[0].text, /call the write_pitch tool once/);
  // No clan context: the instructions are the cached block.
  assert.deepEqual(body.system[0].cache_control, { type: "ephemeral" });
  assert.equal(body.max_tokens, 1200 + THINKING_ROOM);
  assert.equal(body.messages[0].content, "PROMPT WORDS");
  assert.equal(summary.model_calls, 1);
  assert.equal(summary.model[0].output_tokens, 120);
  const line = JSON.stringify(summary);
  for (const secret of [KEY, "PROMPT WORDS", "SYSTEM WORDS", "Hi"])
    assert.ok(!line.includes(secret), secret);
});

test("anthropic: the model list checks a key; refusals and silence are named, never with the key", async () => {
  let answer = reply(200, {
    data: [
      { type: "model", id: "claude-sonnet-5", display_name: "Claude Sonnet 5" },
    ],
  });
  const client = createAnthropicClient({
    url: "https://anthropic.test",
    fetch: async () => {
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  assert.deepEqual((await client.models(KEY)).models, [
    { id: "claude-sonnet-5", name: "Claude Sonnet 5" },
  ]);
  answer = reply(401, {
    type: "error",
    error: { type: "authentication_error", message: "invalid x-api-key" },
  });
  const refused = await client.models(KEY);
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 401);
  assert.equal(refused.code, "authentication_error");
  answer = Object.assign(new Error("slow"), { name: "TimeoutError" });
  assert.equal((await client.models(KEY)).code, "timeout");
  answer = reply(200, { stop_reason: "max_tokens", content: [] });
  const empty = await client.write(KEY, {
    model: "m",
    system: "s",
    prompt: "p",
    tool: TOOL,
    max_tokens: 10,
  });
  assert.equal(empty.ok, false);
  assert.equal(empty.code, "max_tokens");
  answer = reply(200, { stop_reason: "end_turn", content: [] });
  const silent = await client.write(KEY, {
    model: "m",
    system: "s",
    prompt: "p",
    tool: TOOL,
    max_tokens: 10,
  });
  assert.equal(silent.ok, false);
  assert.equal(silent.code, "no_answer");
});

/** A client whose every write is answered with `body`; `sent` holds the requests. */
function scripted(body) {
  const sent = [];
  const client = createAnthropicClient({
    url: "https://anthropic.test",
    fetch: async (url, init) => {
      sent.push(JSON.parse(init.body));
      return reply(200, body);
    },
  });
  const write = () =>
    client.write(KEY, {
      model: "claude-haiku-5-5",
      system: "s",
      prompt: "p",
      tool: TOOL,
      max_tokens: 1600,
    });
  return { sent, write };
}

test("anthropic: Haiku 5.5 is sent no sampling params, thinking setting or prefill, and its tool call is read after a thinking block", async () => {
  const { sent, write } = scripted({
    model: "claude-haiku-5-5",
    stop_reason: "tool_use",
    usage: { input_tokens: 650, output_tokens: 160 },
    content: [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "text", text: "Here it is." },
      { type: "tool_use", name: "write_pitch", input: { tagline: "Hi" } },
    ],
  });
  const r = await write();
  assert.equal(r.ok, true);
  assert.deepEqual(r.input, { tagline: "Hi" }, "the tool_use block, by type");
  assert.equal(r.model, "claude-haiku-5-5");
  const body = sent[0];
  assert.deepEqual(Object.keys(body).sort(), [
    "max_tokens",
    "messages",
    "model",
    "system",
    "tool_choice",
    "tools",
  ]);
  for (const k of ["temperature", "top_p", "top_k", "thinking"])
    assert.equal(k in body, false, k);
  assert.equal(body.model, "claude-haiku-5-5");
  assert.equal(body.max_tokens, 1600 + THINKING_ROOM);
  assert.equal(body.tool_choice.type, "auto");
  assert.deepEqual(
    body.messages.map((m) => m.role),
    ["user"],
    "no assistant prefill",
  );
});

test("anthropic: the use's effort and strict tool are sent, the clan's context is the cached block, and cache tokens are read back", async () => {
  const seen = [];
  const client = createAnthropicClient({
    url: "https://anthropic.test",
    fetch: async (url, init) => {
      seen.push(init);
      return reply(200, {
        model: "claude-opus-5-6",
        stop_reason: "tool_use",
        usage: {
          input_tokens: 90,
          output_tokens: 60,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 820,
        },
        content: [{ type: "tool_use", name: "write_pitch", input: { a: 1 } }],
      });
    },
  });
  const tool = { ...TOOL, strict: true };
  const r = await client.write(KEY, {
    model: "claude-opus-5-6",
    system: "SYSTEM WORDS",
    context: "THE CLAN\nName: Example Clan",
    prompt: "WHAT HAPPENED",
    tool,
    max_tokens: 400,
    effort: "medium",
  });
  assert.equal(r.ok, true);
  assert.equal(r.usage.cache_read_input_tokens, 820);
  const body = JSON.parse(seen[0].body);
  assert.deepEqual(body.output_config, { effort: "medium" });
  assert.equal(body.tools[0].strict, true);
  assert.equal(body.system.length, 2);
  assert.equal(body.system[0].cache_control, undefined);
  assert.equal(body.system[1].text, "THE CLAN\nName: Example Clan");
  assert.deepEqual(body.system[1].cache_control, { type: "ephemeral" });
  assert.equal(body.messages[0].content, "WHAT HAPPENED");
});

test("anthropic: the wait is 55 s, and a request may only shorten it", async () => {
  const waits = [];
  const realTimeout = AbortSignal.timeout;
  AbortSignal.timeout = (ms) => {
    waits.push(ms);
    return realTimeout.call(AbortSignal, ms);
  };
  try {
    const client = createAnthropicClient({
      url: "https://anthropic.test",
      fetch: async () => reply(500, {}),
    });
    const base = {
      model: "claude-opus-5-6",
      system: "S",
      prompt: "P",
      tool: TOOL,
      max_tokens: 400,
    };
    await client.write(KEY, base);
    await client.write(KEY, { ...base, timeoutMs: 30_000 });
    await client.write(KEY, { ...base, timeoutMs: 600_000 });
  } finally {
    AbortSignal.timeout = realTimeout;
  }
  assert.equal(MODEL_TIMEOUT_MS, 55_000);
  assert.deepEqual(waits, [55_000, 30_000, 55_000]);
});

test("anthropic: a refusal, a max_tokens or a schema_enforcement_failed stop is never an answer, even with a tool call in it", async () => {
  for (const [stop_reason, code] of [
    ["refusal", "refusal"],
    ["max_tokens", "max_tokens"],
    ["schema_enforcement_failed", "schema_enforcement_failed"],
  ]) {
    for (const content of [
      [],
      [{ type: "thinking", thinking: "", signature: "sig" }],
      [
        { type: "thinking", thinking: "", signature: "sig" },
        { type: "tool_use", name: "write_pitch", input: {} },
      ],
    ]) {
      const { write } = scripted({
        model: "claude-haiku-5-5",
        stop_reason,
        usage: { input_tokens: 650, output_tokens: 1600 },
        content,
      });
      const r = await write();
      assert.equal(r.ok, false, `${stop_reason} ${content.length}`);
      assert.equal(r.code, code);
      assert.equal(r.status, 200);
      assert.equal(r.input, undefined, "no input to draft from");
      assert.ok(r.message);
      assert.equal(r.usage.output_tokens, 1600, "the tokens are still counted");
    }
  }
});

test("anthropic: an editor's round may ask several lookups at once and gets its turn back whole; its answer is the answer tool's input; a refusal or a silent turn is never an answer", async () => {
  const bodies = [];
  let next = null;
  const client = createAnthropicClient({
    url: "https://anthropic.test",
    fetch: async (url, init) => {
      bodies.push(JSON.parse(init.body));
      return reply(200, next);
    },
  });
  const tools = [
    { name: "member_record", strict: true, input_schema: { type: "object" } },
    { name: "write_posts", strict: true, input_schema: { type: "object" } },
  ];
  const round = (messages) =>
    client.turn(KEY, {
      model: "claude-sonnet-5-5",
      system: "EDIT",
      context: "THE CLAN\nName: Example Clan",
      messages,
      tools,
      answer: "write_posts",
      max_tokens: 650,
      effort: "low",
    });
  const content = [
    { type: "thinking", thinking: "", signature: "sig" },
    {
      type: "tool_use",
      id: "t1",
      name: "member_record",
      input: { name: "Ada" },
    },
    {
      type: "tool_use",
      id: "t2",
      name: "member_record",
      input: { name: "Bo" },
    },
  ];
  next = {
    model: "claude-sonnet-5-5",
    stop_reason: "tool_use",
    usage: { input_tokens: 1200, output_tokens: 80 },
    content,
  };
  const looked = await round([{ role: "user", content: "STORY tl_1" }]);
  assert.equal(looked.ok, true);
  assert.deepEqual(looked.calls, [
    { id: "t1", name: "member_record", input: { name: "Ada" } },
    { id: "t2", name: "member_record", input: { name: "Bo" } },
  ]);
  assert.deepEqual(looked.content, content, "thinking included, as it came");
  const body = bodies[0];
  assert.deepEqual(body.tool_choice, { type: "auto" }, "parallel lookups");
  assert.equal(body.max_tokens, 650 + THINKING_ROOM);
  assert.deepEqual(body.output_config, { effort: "low" });
  assert.deepEqual(body.system[1].cache_control, { type: "ephemeral" });
  assert.equal("thinking" in body, false);

  next = {
    ...next,
    content: [
      {
        type: "tool_use",
        id: "t3",
        name: "write_posts",
        input: { posts: [], skips: [] },
      },
    ],
  };
  const answered = await round([{ role: "user", content: "STORY tl_1" }]);
  assert.deepEqual(answered.answer, { posts: [], skips: [] });
  assert.equal("calls" in answered, false);

  next = { ...next, stop_reason: "refusal" };
  assert.equal((await round([{ role: "user", content: "x" }])).code, "refusal");
  // The answer tool's call is still in it: never read.
  next = { ...next, stop_reason: "schema_enforcement_failed" };
  const broken = await round([{ role: "user", content: "x" }]);
  assert.equal(broken.code, "schema_enforcement_failed");
  assert.equal("answer" in broken, false);
  next = {
    ...next,
    stop_reason: "end_turn",
    content: [{ type: "text", text: "Done." }],
  };
  assert.equal(
    (await round([{ role: "user", content: "x" }])).code,
    "no_answer",
  );
});
