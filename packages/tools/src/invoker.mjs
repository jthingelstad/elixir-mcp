/**
 * The audited tool invoker: every call — success or structured failure —
 * lands one bounded mcp_call_audit row (§11.3, the tuning loop's
 * evidence). ToolFailure renders as {error: {code, message, hint}} with
 * isError; unexpected errors render opaque (no internals cross the
 * boundary) and still audit.
 */

import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { responseMeta, ERROR_CLASS } from "@elixir-mcp/contracts";
import { TOOL_GROUPS } from "@elixir-mcp/contracts";
import { ToolFailure, TOOLS_VERSION } from "./tools.mjs";
import { pendingHints } from "./tools/shared.mjs";
import { renderToolResultText } from "./result-text.mjs";
import { captureCall } from "./capture.mjs";

const MAX_AUDIT_ARG_BYTES = 4000;

/** Flipped after the first call this sandbox serves. A Lambda module is
 *  evaluated once per sandbox, so "first invocation since load" IS the
 *  cold start, and it is what explains the latency outliers. */
let coldStart = true;

/** Nothing in the tool surface is named any of these, and nothing
 *  should be: an audit row is evidence, not a place for a credential to
 *  turn up because some future tool took one as an argument. Checked by
 *  key name before anything is serialized. */
const REDACTED_KEYS =
  /^(token|access_token|refresh_token|id_token|secret|client_secret|password|passwd|authorization|bearer|api_?key|credential|code|code_verifier|session|private_key)$/i;

function redactArgs(value) {
  if (Array.isArray(value)) return value.map(redactArgs);
  if (value === null || typeof value !== "object") return value;
  const out = {};
  for (const [k, v] of Object.entries(value))
    out[k] = REDACTED_KEYS.test(k) ? "[redacted]" : redactArgs(v);
  return out;
}

/**
 * Bound the arguments to something that is ALWAYS valid jsonb.
 *
 * This used to be JSON.stringify(args).slice(0, 4000), which cuts
 * wherever 4,000 characters happen to land — usually mid-string or
 * mid-object. Postgres rejected the fragment, the insert threw, and the
 * catch below swallowed it, so a caller could pick an argument length
 * that made its own audit row disappear (issue #30).
 *
 * Oversized calls keep as much as fits rather than collapsing to a
 * hash: top-level fields are kept in order while they fit, and the
 * envelope names what was dropped and pins the whole original with a
 * digest, so two identical oversized calls are still recognisable as
 * the same call.
 */
export function boundedArgs(args) {
  const source = redactArgs(args ?? {});
  const whole = JSON.stringify(source ?? {});
  const bytes = Buffer.byteLength(whole);
  if (bytes <= MAX_AUDIT_ARG_BYTES) return source ?? {};

  const digest = createHash("sha256").update(whole).digest("hex");
  const envelope = {
    truncated: true,
    original_bytes: bytes,
    sha256: digest,
    dropped_keys: [],
  };
  // An oversized array or scalar has no fields to keep - the envelope
  // alone is the record, and it is still valid jsonb.
  if (source === null || typeof source !== "object" || Array.isArray(source))
    return { _audit: envelope };

  const kept = {};
  const dropped = [];
  // Reserve room for the envelope itself so the result cannot exceed
  // the budget by describing how it exceeded the budget.
  let budget = MAX_AUDIT_ARG_BYTES - 512;
  for (const [k, v] of Object.entries(source ?? {})) {
    const cost = Buffer.byteLength(JSON.stringify({ [k]: v })) + 1;
    if (cost <= budget) {
      kept[k] = v;
      budget -= cost;
    } else {
      dropped.push(k);
    }
  }
  return {
    ...kept,
    _audit: { ...envelope, dropped_keys: dropped.slice(0, 32) },
  };
}

/**
 * One mcp_call_audit row. Every column after oauth_family_id is
 * additive (0063) and NULL when not measured, so a row written by the
 * refusal hook (no tool ran, nothing to time) and a row written by the
 * invoker share this one insert. The first three positions are pinned
 * by tests: account_id, token_id, request_id.
 */
export async function auditRow(
  db,
  {
    accountId,
    tokenId,
    requestId,
    surface,
    tool,
    args,
    startedAt,
    resultBytes,
    truncated,
    errorCode,
    viewerIp,
    viewerCountry,
    clientName,
    oauthFamilyId,
    captured = false,
    timings = {},
    coldStart: cold = null,
    principalKind = null,
    rpcErrorCode = null,
  },
) {
  try {
    await db.query(
      `insert into mcp_call_audit (account_id, token_id, request_id, surface, tool, args, duration_ms, result_bytes, truncated, error_code, viewer_ip, viewer_country, client_name, oauth_family_id,
         created_at, captured, db_ms, db_queries, live_wait_ms, serialize_ms, cold_start, principal_kind, rpc_error_code)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)`,
      [
        accountId,
        tokenId ?? null,
        requestId ?? null,
        surface,
        tool,
        JSON.stringify(boundedArgs(args)),
        Date.now() - startedAt,
        resultBytes ?? null,
        truncated ?? false,
        errorCode ?? null,
        viewerIp ?? null,
        viewerCountry ?? null,
        clientName ?? null,
        oauthFamilyId ?? null,
        // The call's own start, not the insert's: the capture key is
        // partitioned by this day and the reader rebuilds it from
        // created_at, so the two must come from the same clock reading.
        new Date(startedAt).toISOString(),
        captured === true,
        timings.db_ms ?? null,
        timings.db_queries ?? null,
        timings.live_wait_ms ?? null,
        timings.serialize_ms ?? null,
        cold,
        principalKind,
        rpcErrorCode,
      ],
    );
  } catch (err) {
    // Telemetry must never break serving (house rule) — but a durable
    // audit that failed is itself the thing worth knowing, and this
    // used to be a silent hole. Say so, and keep serving.
    console.error("audit_write_failed", tool, surface, err?.message);
  }
}

/**
 * The tool's database, timed. One client is one connection and pg
 * serialises whatever it is sent (docs/ENGINEERING.md), so the sum of
 * query wall time is exact rather than an estimate. A Proxy over the
 * shared client rather than a mutation of it: the invoker's own audit
 * insert and the pending-hints read go to the untimed client, so
 * db_ms is the TOOL's work and nothing else.
 */
/** work_mem for one budgeted analytical query (see timedDb). */
const BUDGET_WORK_MEM = "32MB";

/** How long a read-only tool's statement waits for a lock before it gives
 *  up. A read takes only ACCESS SHARE, so what it waits behind is DDL: a
 *  migration's ALTER, or an orphaned backend still holding one. On
 *  2026-09-15 reads queued behind an orphaned migration's ACCESS
 *  EXCLUSIVE until the door had no connections left (about 35 minutes
 *  down). A read that fails fast returns its connection and answers
 *  query_timeout, which the caller retries. The read-only tool path only:
 *  writes, ingest above all, wait on row locks as a matter of course. */
const READ_LOCK_TIMEOUT_MS = 5_000;

/** The tools whose reads earn the analytical budget: the two clan reads
 *  whose 14-day p95 exceeded 5 s (war_history's exact-week roster path
 *  timed out the Lambda, review 2026-09-19 defect 1). cards_card and
 *  battles_performance's segment read held it too until they retired in
 *  13.0.0. */
const BUDGETED_TOOLS = new Set(["clans_standings", "war_history"]);

/** The work_mem a tool's reads run at under the invoker, or null for
 *  the server's own: {profile_tool} applies the same, so a profile
 *  measures what production runs. */
export function analyticalWorkMem(name) {
  return BUDGETED_TOOLS.has(name) ? BUDGET_WORK_MEM : null;
}

/** Put a budget on the connection: lock_timeout, and work_mem for an
 *  analytical tool. The settings it replaces are recorded BEFORE anything
 *  is set, and nothing is set once the call has been answered
 *  (`budget.closed`), so the invoker's restore, which waits for this,
 *  always finds what it must put back. Found under the concurrent test
 *  runner (2026-10-21): a deadline that fired while the first settings
 *  read was in flight found nothing to restore, and the abandoned tool
 *  then left its timeouts on the connection for the next caller. */
async function applyBudget(db, budget) {
  const { rows } = await db.query(
    "select current_setting('statement_timeout') as timeout, current_setting('work_mem') as work_mem, current_setting('lock_timeout') as lock_timeout",
  );
  budget.previous = {
    statement_timeout: rows[0].timeout,
    lock_timeout: rows[0].lock_timeout,
    work_mem: budget.workMem ? rows[0].work_mem : null,
  };
  if (budget.closed) return;
  // A budgeted analytical call may sort a whole window's (deck, player)
  // pairs; at the server's 4 MB that spilled to temp files (explain_meta,
  // 2026-09-15). One such call at a time per connection; restored with
  // the timeout. A tool under the Lambda deadline alone keeps the
  // server's work_mem.
  await db.query("select set_config('lock_timeout', $1, false)", [
    String(budget.lockTimeoutMs),
  ]);
  if (budget.workMem)
    await db.query("select set_config('work_mem', $1, false)", [
      BUDGET_WORK_MEM,
    ]);
}

/** Put back what applyBudget recorded, once, after the call is answered.
 *  Waits for a setup still in flight; a setup that never read the
 *  settings set nothing. */
async function restoreBudget(db, budget) {
  if (!budget) return;
  budget.closed = true;
  if (!budget.setup) return;
  await budget.setup.catch(() => {});
  // A deadline can strand a live mint between BEGIN and COMMIT.
  // Roll it back on the raw connection before restoring its settings.
  if (budget.transaction) await db.query("rollback");
  const previous = budget.previous;
  if (!previous) return;
  budget.previous = null;
  // The first restore runs under the call's last timeout, which may be a
  // few milliseconds; on a busy host even set_config can outlast it
  // (verify, 2026-11-12: the restore was cancelled and the next caller
  // inherited a 1 ms timeout). Once it lands, the rest run unbounded.
  await restoreSetting(db, "statement_timeout", previous.statement_timeout);
  await restoreSetting(db, "lock_timeout", previous.lock_timeout);
  if (previous.work_mem)
    await restoreSetting(db, "work_mem", previous.work_mem);
}

const RESTORE_ATTEMPTS = 5;

/** One setting put back, tried again only when the leftover
 *  statement_timeout cancelled the attempt (57014). */
async function restoreSetting(db, setting, value) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await db.query("select set_config($1, $2, false)", [setting, value]);
      return;
    } catch (err) {
      if (err?.code !== "57014" || attempt >= RESTORE_ATTEMPTS) throw err;
    }
  }
}

export function timedDb(db, t, budget = null) {
  return new Proxy(db, {
    get(target, prop) {
      if (prop !== "query") {
        const v = target[prop];
        return typeof v === "function" ? v.bind(target) : v;
      }
      return async (...a) => {
        const t0 = performance.now();
        try {
          if (
            budget &&
            a[0] === "rollback" &&
            budget.transaction &&
            !budget.closed
          ) {
            const result = await target.query("rollback");
            budget.transaction = false;
            return result;
          }
          if (budget) {
            if (budget.closed || performance.now() >= budget.deadline)
              throw budget.failure();
            budget.setup ??= applyBudget(target, budget);
            await budget.setup;
            // Checked and sent with no await between, so a restore (which
            // closes the budget first) always lands after this.
            const remaining = Math.floor(budget.deadline - performance.now());
            if (budget.closed || remaining < 1) throw budget.failure();
            // Cancel in PostgreSQL, not just the client's promise: abandoned
            // work would keep competing with the next caller after Lambda dies.
            await target.query(
              "select set_config('statement_timeout', $1, false)",
              [String(remaining)],
            );
            // Checked again, with no await before the send: a deadline that
            // fired while that set_config was in flight has already queued
            // the restore, so a query sent now would run unbounded behind
            // it and hold the connection (a loaded test run, 2026-11-13).
            if (budget.closed || performance.now() >= budget.deadline)
              throw budget.failure();
          }
          if (budget && a[0] === "begin") budget.transaction = true;
          const result = await target.query(...a);
          if (budget && a[0] === "commit") budget.transaction = false;
          if (budget && performance.now() >= budget.deadline)
            throw budget.failure();
          return result;
        } catch (err) {
          // 57014: the statement_timeout fired; 55P03: a lock wait ran
          // past READ_LOCK_TIMEOUT_MS. Both are this call's budget.
          if (budget && (err?.code === "57014" || err?.code === "55P03"))
            throw budget.failure();
          throw err;
        } finally {
          t.db_ms += performance.now() - t0;
          t.db_queries += 1;
        }
      };
    },
  });
}

/** The live lane, timed: how long the call sat waiting on a collector.
 *  null until the first live call, so "no live fetch" and "a live fetch
 *  that returned at once" stay distinguishable. */
function timedLive(live, t) {
  return async (...a) => {
    const t0 = performance.now();
    try {
      return await live(...a);
    } finally {
      t.live_wait_ms = (t.live_wait_ms ?? 0) + (performance.now() - t0);
    }
  };
}

/**
 * Puts the request id where the caller will actually see it.
 *
 * Tools build their own envelope with responseMeta(), so the id is stamped
 * here rather than threaded through thirty handlers — the invoker is the one
 * place every call already passes through. A body without a meta envelope is
 * left alone: inventing one would produce an envelope missing the fields the
 * contract says it always has, which is worse than an unjoinable response.
 */
function stampRequestId(body, requestId) {
  if (body && typeof body === "object" && !Array.isArray(body) && body.meta) {
    body.meta.request_id = requestId;
  }
  return body;
}

/**
 * A tool call's budget, or null for an unbudgeted one. These are
 * read-only aggregations, never a partly applied account write: the
 * analytical budget (statement_timeout + work_mem) is theirs, and the
 * Lambda deadline covers every other read-only tool. A write is never
 * cancelled: nothing here races it, so a retry after a query_timeout
 * cannot double-apply it.
 */
function budgetFor(
  name,
  args,
  { registry, queryBudgetMs, deadlineMs, lockTimeoutMs },
) {
  const analytical = BUDGETED_TOOLS.has(name);
  const readOnly = TOOL_GROUPS[name]?.readOnly ?? true;
  const budgetMs = analytical
    ? queryBudgetMs === null
      ? deadlineMs
      : deadlineMs === null
        ? queryBudgetMs
        : Math.min(queryBudgetMs, deadlineMs)
    : readOnly
      ? deadlineMs
      : null;
  if (budgetMs === null) return null;
  return {
    deadline: performance.now() + budgetMs,
    // The audit row says which guard fired: the tool's own
    // analytical budget, or the Lambda's deadline.
    auditCode:
      analytical && (deadlineMs === null || queryBudgetMs <= deadlineMs)
        ? "query_timeout"
        : "timeout",
    workMem: analytical,
    lockTimeoutMs,
    // applyBudget's: the setup in flight, what it replaced, and
    // whether the call has been answered (restoreBudget).
    setup: null,
    previous: null,
    closed: false,
    failure: () =>
      new ToolFailure(
        "query_timeout",
        `Tool ${name} exceeded its query time budget; no analytical result was returned.`,
        `Retry ${name}(${JSON.stringify(args ?? {})}) after a few seconds${registry.accepts?.(name, "from") ? ", or narrow from/to first" : ""}; quote meta.request_id if it persists.`,
      ),
  };
}

/**
 * The race: the tool against its deadline. A tool that is past it (a
 * live-lane wait, a slow query the statement_timeout has not yet
 * cancelled) is abandoned and answered; its next database call throws
 * on the same deadline, so the abandoned promise settles quickly and
 * quietly. `answer` is the tool's body or its failure; `settle()`, in
 * the caller's finally, clears the timer and keeps the abandoned side
 * from surfacing as an unhandled rejection after the answer has gone.
 */
function raceTool({ db, registry, name, args, budget, timings, ctx }) {
  const run = registry.invoke(
    name,
    { ...ctx, db: timedDb(db, timings, budget) },
    args,
  );
  if (!budget) return { answer: run, settle: () => run.catch(() => {}) };
  let deadlineTimer = null;
  const answer = Promise.race([
    run.catch((err) => {
      if (performance.now() >= budget.deadline) throw budget.failure();
      throw err;
    }),
    new Promise((_, reject) => {
      deadlineTimer = setTimeout(
        () => reject(budget.failure()),
        Math.max(1, Math.ceil(budget.deadline - performance.now())),
      );
    }),
  ]);
  return {
    answer,
    settle: () => {
      if (deadlineTimer) clearTimeout(deadlineTimer);
      answer.catch(() => {});
    },
  };
}

/** A ToolFailure as every door renders it: code, class, message, hint
 *  and the machine-readable fields beside them. */
function failureBody(err, requestId) {
  return {
    error: {
      code: err.code,
      // The code's class (3.18.0): retry | input | subject |
      // server | budget, so a consumer branches on one word.
      class: ERROR_CLASS[err.code],
      message: err.message,
      ...(err.hint ? { hint: err.hint } : {}),
      // Machine-readable fields beside the prose (retry_after_s
      // on live_pending, 3.14.0).
      ...(err.data ?? {}),
    },
    meta: {
      ...responseMeta({
        as_of: new Date().toISOString(),
        ...(requestId ? { request_id: requestId } : {}),
      }),
      contract_version: TOOLS_VERSION,
    },
  };
}

export function makeInvoker({
  db,
  account,
  registry,
  live = null,
  surface = "mcp",
  viewerIp = null,
  viewerCountry = null,
  clientName = null,
  oauthFamilyId = null,
  notifyOwner = null,
  /** { s3, bucket } from capture.mjs makeCaptureStore(); null = no capture. */
  capture = null,
  /** MCP's heavy reads leave time for a structured reply, capture and audit. */
  queryBudgetMs = null,
  /** Lambda's remaining time less the reply margin: every read-only tool
   *  races this and answers query_timeout instead of dying as a bare
   *  HTTP 500 with no request id and no audit row (review 2026-09-19,
   *  Part 7.1). null = no deadline (tests). */
  deadlineMs = null,
  /** The read path's lock wait (READ_LOCK_TIMEOUT_MS); tests shorten it. */
  lockTimeoutMs = READ_LOCK_TIMEOUT_MS,
}) {
  const principalKind = account.kind ?? "person";
  return async function invokeTool(name, args, { finalizeMeta = null } = {}) {
    const startedAt = Date.now();
    // Minted before the tool runs so the audit row and the caller's copy are
    // the same value even when the tool throws.
    const requestId = randomUUID();
    const tokenId = account.tokenId ?? null;
    const cold = coldStart;
    coldStart = false;
    const timings = {
      db_ms: 0,
      db_queries: 0,
      live_wait_ms: null,
      serialize_ms: null,
    };
    // What the caller gets, and what the row says about it. Composed in
    // the try/catch; everything that records it runs in the finally, so
    // capture and audit are behind the answer, never in front of it.
    let outcome;
    const budget = budgetFor(name, args, {
      registry,
      queryBudgetMs,
      deadlineMs,
      lockTimeoutMs,
    });
    const restoreTimeout = () => restoreBudget(db, budget);
    let bookmark = false;
    const finish = async (answer) => {
      if (finalizeMeta && answer.body?.meta) {
        try {
          await finalizeMeta(answer.body.meta);
        } catch (err) {
          console.error("finalize_meta_failed", name, err?.name);
        }
      }
      const start = performance.now();
      const rendered = renderToolResultText(registry, name, answer.body);
      timings.serialize_ms = performance.now() - start;
      return {
        ...answer,
        ...rendered,
        resultBytes: Buffer.byteLength(rendered.text),
        ...(rendered.truncated && {
          isError: true,
          errorCode: "result_too_large",
        }),
      };
    };
    const raced = raceTool({
      db,
      registry,
      name,
      args,
      budget,
      timings,
      ctx: {
        account,
        async beginBookmark() {
          if (budget && (budget.closed || performance.now() >= budget.deadline))
            throw budget.failure();
          bookmark = true;
          await db.query("begin");
        },
        live: live ? timedLive(live, timings) : null,
        notifyOwner,
        // The door the call came through: a tool may lay out its
        // answer for the door's reader (clans_participation's table
        // for MCP, #124), never change what it says.
        surface,
        // This call's own id and client, for a tool that records who
        // asked through what (elixir_send_feedback's via, 0204).
        requestId,
        clientName,
      },
    });
    try {
      const body = await raced.answer;
      if (!bookmark) await restoreTimeout();
      // The two pending hints ride EVERY response: they used
      // to ride only the tools that built a full envelope, so the consumer
      // whose one regular call is elixir_timeline never saw
      // feedback_responses_pending and re-read its ledger on every tick.
      if (body && typeof body === "object" && body.meta) {
        const hints = await pendingHints(db, account);
        for (const [k, v] of Object.entries(hints)) body.meta[k] = v;
      }
      outcome = await finish({
        body: stampRequestId(body, requestId),
        isError: false,
      });
      if (bookmark) {
        if (budget && performance.now() >= budget.deadline)
          throw budget.failure();
        const result = await db.query(outcome.isError ? "rollback" : "commit");
        bookmark = false;
        // COMMIT in an aborted transaction can resolve with ROLLBACK.
        if (!outcome.isError && result.command === "ROLLBACK")
          throw new Error("bookmark transaction aborted");
      }
    } catch (err) {
      if (budget) budget.closed = true;
      if (bookmark) await db.query("rollback").catch(() => {});
      if (err instanceof ToolFailure) {
        outcome = {
          body: failureBody(err, requestId),
          isError: true,
          errorCode:
            err.code === "query_timeout" && budget
              ? budget.auditCode
              : err.code,
        };
      } else {
        // Opaque to the caller, never opaque to the operator: the audit row
        // says "internal" and this line says what actually broke. The
        // code is `internal` too (3.13.0): it was bad_request, and an
        // agent that read it as "fix your arguments" gave up on a call
        // whose arguments were fine (feedback #56, battles_opponents).
        console.error(
          "tool_failed_unexpectedly",
          name,
          requestId,
          err?.message,
        );
        outcome = {
          body: {
            error: {
              code: "internal",
              class: "server",
              message: `Tool ${name} failed unexpectedly; the arguments were accepted and the server failed.`,
              hint: `Retry the same ${name} call once; if it fails again, elixir_send_feedback({ category: "bug", request_id: "${requestId}" }) with the arguments.`,
            },
            meta: {
              ...responseMeta({
                as_of: new Date().toISOString(),
                request_id: requestId,
              }),
              contract_version: TOOLS_VERSION,
            },
          },
          isError: true,
          errorCode: "internal",
        };
      }
    } finally {
      raced.settle();
      await restoreTimeout().catch((err) =>
        console.error("query_timeout_restore_failed", name, err?.message),
      );
      if (!outcome.text) outcome = await finish(outcome);
      const rounded = {
        db_ms: Math.round(timings.db_ms),
        db_queries: timings.db_queries,
        live_wait_ms:
          timings.live_wait_ms === null
            ? null
            : Math.round(timings.live_wait_ms),
        serialize_ms:
          timings.serialize_ms === null
            ? null
            : Math.round(timings.serialize_ms),
      };
      // The body first (it is what the row points at), then the row.
      // The request goes through the same key-name redaction as the
      // bounded args: nothing in the surface takes a secret, and capture
      // must not be the place one turns up.
      const captured = await captureCall({
        ...(capture ?? {}),
        requestId,
        at: startedAt,
        request: { tool: name, arguments: redactArgs(args ?? {}) },
        response: outcome.body,
        timings: { ...rounded, cold_start: cold },
        meta: {
          surface,
          principal_kind: principalKind,
          client_name: clientName,
        },
      });
      await auditRow(db, {
        viewerIp,
        viewerCountry,
        clientName,
        oauthFamilyId,
        accountId: account.accountId,
        tokenId,
        requestId,
        surface,
        tool: name,
        args,
        startedAt,
        resultBytes: outcome.resultBytes,
        truncated: outcome.truncated,
        errorCode: outcome.errorCode,
        captured,
        timings: rounded,
        coldStart: cold,
        principalKind,
      });
    }
    return { body: outcome.body, isError: outcome.isError, text: outcome.text };
  };
}

/**
 * Elixir's own features reading the record in process (Clan, 2026-11-13):
 * the same registry, the same tools and the same query budget as
 * makeInvoker, for the account the feature acts for, with nothing a
 * client's call carries. A feature's read is not a tool call: no audit
 * row, no capture, no pending hints, no request id and no client name,
 * so it never appears in anyone's usage or in the call log. Answers as
 * the invoker does: `{ body, isError }`, a ToolFailure rendered as every
 * door renders it, anything else opaque and logged as
 * tool_failed_unexpectedly (the handled-failure metric counts it).
 *
 * The website's own reads come through here too (2026-11-28, Jamie: the
 * site's reads "should not be logged in the database"). `onRead`, when
 * given, is told how each read went, for an operational log line: the
 * tool's name, its wall time, its database time and query count, and the
 * failure's code (absent on success). Never the arguments or the answer.
 * Clan passes none and gets exactly what it got before.
 */
export function makeRecordReader({
  db,
  account,
  registry,
  live = null,
  surface = "web",
  queryBudgetMs = null,
  deadlineMs = null,
  lockTimeoutMs = READ_LOCK_TIMEOUT_MS,
  onRead = null,
}) {
  return async function read(name, args = {}) {
    const started = performance.now();
    let code = null;
    const timings = {
      db_ms: 0,
      db_queries: 0,
      live_wait_ms: null,
      serialize_ms: null,
    };
    const budget = budgetFor(name, args, {
      registry,
      queryBudgetMs,
      deadlineMs,
      lockTimeoutMs,
    });
    const raced = raceTool({
      db,
      registry,
      name,
      args,
      budget,
      timings,
      ctx: { account, live, notifyOwner: null, surface },
    });
    try {
      const body = await raced.answer;
      await restoreBudget(db, budget);
      return { body, isError: false };
    } catch (err) {
      if (err instanceof ToolFailure) {
        // Which guard fired, as the invoker's audit row says it.
        code =
          err.code === "query_timeout" && budget ? budget.auditCode : err.code;
        return { body: failureBody(err, null), isError: true };
      }
      code = "internal";
      console.error("tool_failed_unexpectedly", name, null, err?.message);
      return {
        body: {
          error: {
            code: "internal",
            class: "server",
            message: `Reading ${name} failed unexpectedly.`,
            hint: "Try again in a moment.",
          },
          meta: {
            ...responseMeta({ as_of: new Date().toISOString() }),
            contract_version: TOOLS_VERSION,
          },
        },
        isError: true,
      };
    } finally {
      raced.settle();
      await restoreBudget(db, budget).catch((err) =>
        console.error("query_timeout_restore_failed", name, err?.message),
      );
      if (onRead) {
        try {
          onRead(name, {
            ms: Math.round(performance.now() - started),
            db_ms: Math.round(timings.db_ms),
            db_queries: timings.db_queries,
            ...(timings.live_wait_ms === null
              ? {}
              : { live_wait_ms: Math.round(timings.live_wait_ms) }),
            ...(code ? { code } : {}),
          });
        } catch {
          // A log line never breaks a read.
        }
      }
    }
  };
}
