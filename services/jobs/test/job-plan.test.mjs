import assert from "node:assert/strict";
import test from "node:test";
import { operations } from "../src/index.mjs";
import {
  JOB_LIMITS,
  eventOps,
  limitsFor,
  runEventOps,
} from "../src/job-plan.mjs";

test("every planned operation has one handler and every handler has limits", () => {
  assert.deepEqual(
    Object.keys(operations).sort(),
    Object.keys(JOB_LIMITS).sort(),
  );
  for (const [name, handler] of Object.entries(operations))
    assert.equal(typeof handler, "function", name);
});

// Use distinct results to distinguish the one a combined invocation returns.
async function run(event, failAt) {
  const calls = [];
  const logs = [];
  const ops = eventOps(event);
  const invoke = async (name) => {
    calls.push(name);
    if (name === failAt) throw new Error(name);
    return { name };
  };
  try {
    const result = await runEventOps(ops, invoke, (line) =>
      logs.push(JSON.parse(line)),
    );
    return { calls, logs, result };
  } catch (error) {
    return { calls, logs, error: error.message };
  }
}

test("the minute drain runs only its connected steps and returns the last result", async () => {
  for (const [event, steps] of [
    [
      { collector_upgrades: true, feedback_answers: true, web_push: true },
      ["collector_upgrades", "feedback_answers", "web_push"],
    ],
    [{ collector_upgrades: {}, web_push: true }, ["collector_upgrades"]],
    [
      { feedback_answers: true, web_push: true },
      ["feedback_answers", "web_push"],
    ],
    [{ feedback_answers: true, activity_mail: true }, ["feedback_answers"]],
  ]) {
    assert.deepEqual(await run(event), {
      calls: steps,
      result: { name: steps.at(-1) },
      logs: [],
    });
  }
  const event = {
    collector_upgrades: true,
    feedback_answers: true,
    web_push: true,
  };
  assert.deepEqual(await run(event, "feedback_answers"), {
    calls: ["collector_upgrades", "feedback_answers"],
    error: "feedback_answers",
    logs: [],
  });
});

test("each sweep returns and logs one result with the scheduled nesting", async () => {
  const payloads = { name: "sweep_payloads" };
  const operational = { name: "sweep_operational" };
  const fleet = { name: "sweep_fleet" };
  for (const [event, calls, result] of [
    [
      { sweep_payloads: true, sweep_operational: true },
      [payloads, operational, fleet],
      { ...payloads, operational, fleet },
    ],
    [
      { sweep_operational: true },
      [operational, fleet],
      { ...operational, fleet },
    ],
    [
      { sweep_operational: true, sweep_fleet: true },
      [operational, fleet],
      { ...operational, fleet },
    ],
    [{ sweep_payloads: true, sweep_fleet: true }, [payloads], payloads],
    [{ sweep_fleet: true }, [fleet], fleet],
  ]) {
    assert.deepEqual(await run(event), {
      calls: calls.map((r) => r.name),
      result,
      logs: [result],
    });
  }
  assert.deepEqual(
    await run(
      { sweep_payloads: true, sweep_operational: true },
      "sweep_operational",
    ),
    {
      calls: ["sweep_payloads", "sweep_operational"],
      logs: [],
      error: "sweep_operational",
    },
  );
});

test("overlapping event flags keep their precedence, run name and widest limits", async () => {
  const event = { activity_mail: true, web_push: true, retention_trim: true };
  const ops = eventOps(event);
  assert.deepEqual(ops, ["activity_mail", "web_push", "retention_trim"]);
  assert.deepEqual(limitsFor(ops), { runMs: 600_000, statementMs: 90_000 });
  assert.deepEqual((await run(event)).calls, ["web_push"]);
  assert.deepEqual((await run({ ...event, story_sweep: true })).calls, [
    "story_sweep",
  ]);
  assert.deepEqual(eventOps({ sweep_fleet: true, sweep_operational: true }), [
    "sweep_operational",
    "sweep_fleet",
    "sweep_fleet",
  ]);
  assert.deepEqual(
    eventOps({ email: true, arbitrary: true, week_form: false }),
    [],
  );
  assert.deepEqual(eventOps({ email: "", week_form: {} }), [
    "email",
    "week_form",
  ]);
});
