const TICK = { statementMs: 30_000, runMs: 240_000 };
const LIGHT = { statementMs: 60_000, runMs: 300_000 };
const BATCH = { statementMs: 90_000, runMs: 300_000 };
const MAIL = { statementMs: 60_000, runMs: 600_000 };
const HEAVY = { statementMs: 300_000, runMs: 600_000 };

/** Event flags in the order used to name a run. Every named flag contributes
 * its limits, even when another flag takes precedence at dispatch.
 * A step can continue to a named successor or always include one. */
const JOBS = {
  // Indexed reads and small sweeps use LIGHT. The Clan record reader
  // budgets its own reads at 15 seconds within that ceiling.
  clan_evaluate: { limits: LIGHT },
  // Each minute or five-minute tick reads a handful of rows.
  discord_sittings: { limits: TICK },
  story_sweep: { limits: TICK },
  // The one-minute upgrade drain can carry feedback answers and then push.
  collector_upgrades: { limits: TICK, nextIfNamed: "feedback_answers" },
  feedback_answers: { limits: TICK, nextIfNamed: "web_push" },
  // Activity mail builds each due person's week. A scheduled mail run
  // stops taking recipients 90 seconds before its deadline.
  activity_mail: { limits: MAIL },
  web_push: { limits: TICK },
  email: { limits: MAIL },
  // Retention sets 20- and 60-second ceilings locally and stops at 120 seconds.
  retention_trim: { limits: BATCH },
  // Week form counts 50 players per statement and stops 60 seconds before its deadline.
  week_form: { limits: BATCH },
  // The year recap reads a year of 20 players per batch and stops 60
  // seconds before its deadline.
  year_recap: { limits: BATCH },
  // The year's freeze, at 10:00Z on January 1: the same batches, then
  // 500 rows a statement, stopping 60 seconds before its deadline.
  year_recap_freeze: { limits: BATCH },
  // "Your 2026 is ready" (0327), by hand once: a mail and a notice per
  // account, stopping 90 seconds before its deadline; a rerun carries on.
  year_recap_mail: { limits: MAIL },
  // Whole-table analytics and the payload anti-join retain the function's
  // original 300-second statement ceiling.
  shape_census: { limits: HEAVY },
  capture_efficiency: { limits: HEAVY },
  public_stats: { limits: HEAVY },
  archetype_stamp: { limits: HEAVY },
  // The hourly payload sweep can include both operational and fleet work.
  sweep_payloads: { limits: HEAVY, nextIfNamed: "sweep_operational" },
  sweep_operational: { limits: LIGHT, alwaysNext: "sweep_fleet" },
  newsletter_sync: { limits: LIGHT },
  sweep_fleet: { limits: LIGHT },
};

export const JOB_LIMITS = Object.freeze(
  Object.fromEntries(
    Object.entries(JOBS).map(([name, job]) => [name, job.limits]),
  ),
);

export function eventOps(event) {
  const ops = [];
  for (const [name, job] of Object.entries(JOBS)) {
    const value = event?.[name];
    if (name === "email" ? typeof value === "string" : Boolean(value)) {
      ops.push(name);
      if (job.alwaysNext) ops.push(job.alwaysNext);
    }
  }
  return ops;
}

/** Execute only the first selected job and its declared successors.
 * Each minute-drain step returns its own result; the caller receives the
 * last one. The hourly sweeps return and log one combined object. */
export async function runEventOps(ops, invoke, log = console.log) {
  let name = ops[0];
  if (!name) throw new Error("jobs: no recognized op in event");
  // Push takes precedence over activity mail on a mixed manual event.
  // The run's name and deadline still reflect both flags in event order.
  if (name === "activity_mail" && ops.includes("web_push")) name = "web_push";
  const sweep =
    name === "sweep_payloads" ||
    name === "sweep_operational" ||
    name === "sweep_fleet";
  let result = await invoke(name);
  for (const next of ops.slice(1)) {
    const { alwaysNext, nextIfNamed } = JOBS[name];
    if (next !== (alwaysNext ?? nextIfNamed)) continue;
    name = next;
    const value = await invoke(name);
    if (sweep)
      result[name === "sweep_operational" ? "operational" : "fleet"] = value;
    else result = value;
  }
  if (sweep) log(JSON.stringify(result));
  return result;
}

/** A combined event gets the widest limits of its ops. */
export function limitsFor(ops) {
  const list = (Array.isArray(ops) ? ops : [ops]).map(
    (op) => JOB_LIMITS[op] ?? LIGHT,
  );
  return {
    statementMs: Math.max(...list.map((l) => l.statementMs)),
    runMs: Math.max(...list.map((l) => l.runMs)),
  };
}
