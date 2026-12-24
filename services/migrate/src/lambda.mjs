import { clanMaintenance } from "./ops-clan-maintenance.mjs";
/** The migrate Lambda — the ONLY thing that applies schema migrations in
 *  the cloud (docs/ENGINEERING.md). Invoked by the deploy script between code
 *  upload and flip. The build packages db/migrations alongside the bundle. */

import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  rewriteTable,
  terminateBackends,
  listBackends,
} from "./deck-backfill.mjs";
import { reconcileRuntime } from "./runtime-access.mjs";
import { migrate } from "./migrate.mjs";
import { visibilityCheck } from "./vacuum.mjs";
import { explainTimeline } from "./ops-activity.mjs";
import { refusalCensus, controlsCensus } from "./ops-captures.mjs";
import { profileRead, profileTool } from "./ops-profile.mjs";
import { testAccountOp } from "./ops-test-account.mjs";

import {
  seed,
  accountEmailOp,
  accountRoleOp,
  accountEnrollOp,
  accountFollowOp,
  serviceTokenLimitsOp,
} from "./ops-accounts.mjs";
import {
  collectorTokenOp,
  collectorReleaseOp,
  gatewayRecoverOp,
  gatewayDrainOp,
} from "./ops-collectors.mjs";
import {
  stats,
  tables,
  statements,
  ledger,
  warDrift,
  tagFootprintCensus,
  captureAudit,
  unreadReplay,
  probe,
  explainParticipation,
  explainStandings,
  inspect,
  sessions,
  vacuum,
  pollStateOp,
} from "./ops-diagnostics.mjs";
import {
  auditCensus,
  argsCensus,
  callSequenceCensus,
  pollReplay,
  acceptanceCatalogue,
} from "./ops-analysis.mjs";
import { cardRolesImport, archetypeStamp } from "./ops-archetypes.mjs";
import {
  feedbackPending,
  feedbackRead,
  feedbackRespond,
} from "./ops-feedback.mjs";
import { discordReview } from "./ops-discord.mjs";
import { seriesStatus } from "./ops-series.mjs";
import { reindex } from "./ops-reindex.mjs";
import {
  readFactsBackfillOp,
  readFactsCheckOp,
  retentionDryRunOp,
} from "./ops-retention.mjs";

/** The function's own application_name (PGAPPNAME in
 *  infra/template.yaml), read once, before any op renames it. */
const APP_NAME = process.env.PGAPPNAME || "elixir-mcp-migrate";

/**
 * Every connection an op opens is named for it: node-pg reads PGAPPNAME
 * when a client is constructed, and the function runs one invocation at a
 * time (reserved concurrency 1), so setting it for the invocation names
 * every backend the op opens. {backends} then says which op a backend
 * belongs to, and {terminate_backends} can filter by it; before
 * 2026-09-27 every service connected as one user with no name, and
 * query text was the only handle on an orphan.
 */
export async function handler(event, context) {
  const valid =
    event !== null &&
    typeof event === "object" &&
    !Array.isArray(event) &&
    Object.getPrototypeOf(event) === Object.prototype;
  const op = valid
    ? (selectedOp(event) ?? (Object.keys(event).length ? "unknown" : "migrate"))
    : "unknown";
  process.env.PGAPPNAME = `${APP_NAME}:${op}`;
  const start = Date.now();
  let result;
  try {
    result = valid
      ? await dispatch(event, context)
      : { error: "unknown_op", keys: [] };
    return result;
  } finally {
    process.env.PGAPPNAME = APP_NAME;
    console.log(
      JSON.stringify(operationSummary(op, result, Date.now() - start)),
    );
  }
}

// Only fixed keys and scalar types. Even errors and refused keys can
// contain caller input. The invocation response remains private to ops.
export function operationSummary(op, result, ms) {
  const summary = {
    op,
    ms,
    outcome:
      result === undefined
        ? "failed"
        : result?.error || result?.refused || result?.ok === false
          ? "refused"
          : "ok",
  };
  if (op === "reference_seed_preview") {
    if (typeof result?.identical === "boolean")
      summary.identical = result.identical;
    if (Number.isSafeInteger(result?.changed_rows))
      summary.changed_rows = result.changed_rows;
  }
  if (op === "migrate") {
    if (typeof result?.runtimeReady === "boolean")
      summary.runtimeReady = result.runtimeReady;
    if (Number.isSafeInteger(result?.applied)) summary.applied = result.applied;
  }
  return summary;
}

/** What the ladder keeps back from the Lambda's own timeout for the
 *  answer and the connection close after its vacuums. */
const LAMBDA_MARGIN_MS = 30_000;

// Some ops accept true as a shorthand for their default options.
const withOptions = (run) => (url, value) =>
  run(url, value === true ? {} : value);

// Order is the dispatch priority when a payload names multiple operations.
const OPERATIONS = {
  reference_seed_preview: (url, options) =>
    cardRolesImport(url, { ...options, preview: true }),
  clan_maintenance: clanMaintenance,
  inspect: (url) => inspect(url),
  account_follow: accountFollowOp,
  stats: (url) => stats(url),
  // Counts and sizes per declared table; deletes nothing.
  retention_dry_run: (url) => retentionDryRunOp(url),
  // Read only: what the read facts do not cover yet.
  read_facts_check: (url) => readFactsCheckOp(url),
  // Writes admitted_read_day and battlelog_read_gap only (0259).
  read_facts_backfill: withOptions(readFactsBackfillOp),
  // Sizes only - no payloads - so the whole answer is loggable.
  tables: (url) => tables(url),
  // Normalized statement text and counters only, no parameter values,
  // so the whole answer is loggable.
  statements: withOptions(statements),
  poll_state: pollStateOp,
  ledger,
  sessions: (url) => sessions(url),
  probe: (url) => probe(url),
  vacuum,
  // Read only: the tables whose visibility map or statistics are
  // behind, each with the {vacuum} that fixes it (vacuum.mjs).
  visibility_check: (url) => visibilityCheck(url),
  // Report by default; a rebuild or a leftover's drop is named
  // (ops-reindex.mjs). Sizes and names only, so the answer is loggable.
  reindex,
  explain_standings: withOptions(explainStandings),
  explain_participation: explainParticipation,
  profile_tool: profileTool,
  profile_read: withOptions(profileRead),
  feedback_pending: feedbackPending,
  discord_review: discordReview,
  feedback_read: feedbackRead,
  collector_token: collectorTokenOp,
  service_token_limits: serviceTokenLimitsOp,
  test_account: testAccountOp,
  collector_release: collectorReleaseOp,
  gateway_drain: gatewayDrainOp,
  gateway_recover: gatewayRecoverOp,
  poll_replay: withOptions(pollReplay),
  account_email: accountEmailOp,
  account_enroll: accountEnrollOp,
  account_remove: async (url, options) => {
    const { accountRemoveOp } = await import("./ops-account-remove.mjs");
    return accountRemoveOp(url, options);
  },
  avatar_import: async (url, options) => {
    const { avatarImportOp } = await import("./ops-avatar-import.mjs");
    return avatarImportOp(url, options);
  },
  // Legacy Stamps for accounts made before launch (#1015, 0272):
  // account_stamp_earned, account_stamp_fact, account_passport only.
  passport_backfill: async (url, options) => {
    const { passportBackfillOp } = await import("./ops-passport-backfill.mjs");
    return passportBackfillOp(url, options);
  },
  // The stored Timeline's 35 days (0314, stage 1): timeline_story only.
  timeline_story_backfill: async (url, options) => {
    const { timelineStoryBackfillOp } =
      await import("./ops-timeline-story.mjs");
    return timelineStoryBackfillOp(url, options);
  },
  // One player's stored year recap and the run's last attempt (2026-12-06):
  // read only.
  year_recap_read: async (url, options) => {
    const { yearRecapRead } = await import("./ops-year-recap.mjs");
    return yearRecapRead(url, options);
  },
  // How fresh the stored Timeline is (stage 2): counts, read only.
  timeline_story_staleness: async (url, options) => {
    const { timelineStoryStalenessOp } =
      await import("./ops-timeline-story-staleness.mjs");
    return timelineStoryStalenessOp(url, options);
  },
  // Existing follows to linked follows (2026-11-15): account_follow,
  // friend claims and their account_event lines; the dry run reads.
  linked_follow_convert: async (url, options) => {
    const { linkedFollowConvertOp } =
      await import("./ops-linked-follow-convert.mjs");
    return linkedFollowConvertOp(url, options);
  },
  tier_census: async (url, options) => {
    const { tierCensusOp } = await import("./ops-tier-census.mjs");
    return tierCensusOp(url, options);
  },
  verified_tag_census: async (url, options) => {
    const { verifiedTagCensusOp } =
      await import("./ops-verified-tag-census.mjs");
    return verifiedTagCensusOp(url, options);
  },
  comment_delivery: async (url, options) => {
    const { commentDeliveryOp } = await import("./ops-comment-delivery.mjs");
    return commentDeliveryOp(url, options);
  },
  funnel: async (url, options) => {
    const { funnelOp } = await import("./ops-funnel.mjs");
    return funnelOp(url, options);
  },
  account_role: accountRoleOp,
  card_roles_import: cardRolesImport,
  archetype_stamp: (url) => archetypeStamp(url),
  feedback_respond: feedbackRespond,
  tag_footprint: withOptions(tagFootprintCensus),
  war_drift: (url) => warDrift(url),
  capture_audit: captureAudit,
  unread_replay: unreadReplay,
  backends: withOptions(listBackends),
  // No `true` shorthand: the op ends backends, so it names them
  // (DECISIONS, incident authority: "named, never `true`"). `true`
  // reaches the op as itself and is refused there.
  terminate_backends: terminateBackends,
  rewrite_table: rewriteTable,
  audit_census: auditCensus,
  acceptance_catalogue: acceptanceCatalogue,
  call_sequence_census: withOptions(callSequenceCensus),
  args_census: argsCensus,
  refusal_census: withOptions(refusalCensus),
  controls_census: withOptions(controlsCensus),
  explain_timeline: withOptions(explainTimeline),
  family_clients: async (url, options) => {
    const { familyClients } = await import("./ops-family-clients.mjs");
    return familyClients(url, options);
  },
  oauth_grants: async (url, options) => {
    const { oauthGrants } = await import("./ops-grants.mjs");
    return oauthGrants(url, options);
  },
  series_status: withOptions(seriesStatus),
  seed,
};

export const MIGRATE_OP_NAMES = Object.freeze(Object.keys(OPERATIONS));

export function selectedOp(event) {
  return MIGRATE_OP_NAMES.find((name) => event?.[name]);
}

async function dispatch(event, context) {
  if (Object.hasOwn(event?.card_roles_import ?? {}, "preview"))
    return {
      error: "invalid_reference_preview",
      reason: "use_reference_seed_preview",
    };
  if (
    Object.hasOwn(event ?? {}, "reference_seed_preview") &&
    (Object.keys(event).length !== 1 ||
      !event.reference_seed_preview ||
      typeof event.reference_seed_preview !== "object" ||
      Array.isArray(event.reference_seed_preview) ||
      Object.keys(event.reference_seed_preview).some(
        (key) =>
          !["roles", "aliases", "roles_version", "source_commit"].includes(key),
      ))
  )
    return {
      error: "invalid_reference_preview",
      reason: "exclusive_preview_required",
    };
  const op = selectedOp(event);
  if (op) {
    return OPERATIONS[op](process.env.DATABASE_URL, event[op]);
  }
  // Only an empty payload migrates: {} is the deploy's call
  // (deploy.mjs runMigrations). An op name the dispatcher does not know
  // (a typo, or a known key with a falsy value such as {"stats": false})
  // used to fall through to here and apply pending migrations to
  // production; it is refused instead (Jamie, 2026-09-25). The ops are
  // listed in .claude/skills/ops/ops.md.
  const keys =
    event && typeof event === "object" && !Array.isArray(event)
      ? Object.keys(event)
      : [];
  if (keys.length > 0) {
    const refused = {
      error: "unknown_op",
      keys,
      message:
        "No op matched this payload, so nothing ran. Copy the op's key from .claude/skills/ops/ops.md and pass true or an object; an empty payload {} runs the migrations.",
    };
    return refused;
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const remaining = context?.getRemainingTimeInMillis?.();
  const result = await migrate({
    databaseUrl: process.env.DATABASE_URL,
    runtimeAccess: (db) => reconcileRuntime(db, process.env),
    migrationsDir: path.join(here, "migrations"),
    log: (m) => console.log(m),
    // The `-- vacuum after:` tables may run until the Lambda's own end,
    // less a margin; each vacuum is also capped by the runner's budget.
    ...(Number.isFinite(remaining)
      ? { vacuumDeadline: Date.now() + remaining - LAMBDA_MARGIN_MS }
      : {}),
  });
  return result;
}
