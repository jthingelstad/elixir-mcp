import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { parseDocument } from "yaml";
import {
  argumentRefusal,
  parseDeployArgs,
} from "../../../infra/scripts/lib/deploy-args.mjs";
import {
  DEPLOY_PHASES,
  DeployExit,
  deploy,
  runPhases,
} from "../../../infra/scripts/deploy.mjs";
import { ciGate } from "../../../infra/scripts/lib/ci-gate.mjs";
import {
  bundleFingerprint,
  chooseLane,
  codeKey,
  sameTemplate,
} from "../../../infra/scripts/lib/deploy-lane.mjs";
import {
  CORPUS_SOURCES,
  LAMBDAS,
  RDS_CA_BUNDLE,
  RDS_CA_PATH,
  repoRoot,
  sourceDateEpoch,
} from "../../../infra/scripts/build.mjs";
import {
  buildParameters,
  originRotation,
  PRESERVED_PARAMETERS,
  REQUIRED_PARAMETERS,
  webBuildParameters,
} from "../../../infra/scripts/parameters.mjs";

const template = await readFile(
  new URL("../../../infra/template.yaml", import.meta.url),
  "utf8",
);
const document = parseDocument(template);
assert.deepEqual(document.errors, []);
const resources = document.get("Resources");

function resourceNode(logicalId) {
  const node = resources.get(logicalId);
  assert.ok(node, `missing CloudFormation resource ${logicalId}`);
  return node;
}

// Keep CloudFormation's intrinsic tags and block scalars verbatim for source assertions.
function sourceOf(node) {
  const [start, end] = node.range;
  return template.slice(start, end);
}

const distributionConfig = resourceNode("SiteDistribution").getIn([
  "Properties",
  "DistributionConfig",
]);

function resource(logicalId) {
  return sourceOf(resourceNode(logicalId));
}

test("the model relay can distinguish unwritten replies without reading other outbox bodies", async () => {
  const role = resource("EmailRelayRole");
  // The mail lane (2026-12-15) and the Discord posts' (2026-12-29) prove a
  // missing key the same way.
  assert.match(
    role,
    /Action: s3:ListBucket\n\s+Resource: !Sub arn:aws:s3:::elixir-mcp-outbox-\$\{AWS::AccountId\}\n\s+Condition:\n\s+StringLike:\n\s+s3:prefix:\n\s+- email\/\*\n\s+- clan-model\/reply\/\*\n\s+- clan-model\/claim\/\*\n\s+- clan-discord\/reply\/\*\n\s+- clan-discord\/claim\/\*\n\s+- timeline-discord\/\*\n\s+- timeline-discord-state\/\*\n\s+NumericLessThanEquals:\n\s+s3:max-keys: "1"/,
  );
  // The other list: Turnstile's kept verdicts, one exact key at a time.
  assert.match(
    role,
    /Action: s3:ListBucket\n\s+Resource: !Sub arn:aws:s3:::elixir-mcp-outbox-\$\{AWS::AccountId\}\n\s+Condition:\n\s+StringLike:\n\s+s3:prefix: mail-delivery\/turnstile\/\*\n\s+NumericLessThanEquals:\n\s+s3:max-keys: "1"/,
  );
  // And Discord sign-in's (#531): its own claim and reply keys only.
  assert.match(
    role,
    /Action: s3:ListBucket\n\s+Resource: !Sub arn:aws:s3:::elixir-mcp-outbox-\$\{AWS::AccountId\}\n\s+Condition:\n\s+StringLike:\n\s+s3:prefix:\n\s+- discord-login\/reply\/\*\n\s+- discord-login\/claim\/\*\n\s+NumericLessThanEquals:\n\s+s3:max-keys: "1"/,
  );
  // And web push's (2026-12-14): a duplicate notification for a notice
  // already sent and deleted reads as gone, not as a 403 to retry.
  assert.match(
    role,
    /Action: s3:ListBucket\n\s+Resource: !Sub arn:aws:s3:::elixir-mcp-outbox-\$\{AWS::AccountId\}\n\s+Condition:\n\s+StringLike:\n\s+s3:prefix: web-push\/\*\n\s+NumericLessThanEquals:\n\s+s3:max-keys: "1"/,
  );
  assert.equal((role.match(/Action: s3:ListBucket/g) ?? []).length, 4);
  assert.match(
    role,
    /Action: s3:GetObject\n\s+Resource: !Sub arn:aws:s3:::elixir-mcp-outbox-\$\{AWS::AccountId\}\/clan-model\/\*/,
  );
  assert.match(
    role,
    /Action: s3:GetObject\n\s+Resource: !Sub arn:aws:s3:::elixir-mcp-outbox-\$\{AWS::AccountId\}\/clan-discord\/\*/,
  );
  assert.doesNotMatch(
    role,
    /Action: s3:GetObject\n\s+Resource: !Sub arn:aws:s3:::elixir-mcp-outbox-\$\{AWS::AccountId\}\/\*/,
  );
});

test("SQS visibility outlasts each Lambda timeout by six times", async () => {
  for (const queue of [
    "EmailQueue",
    "ClanModelQueue",
    "TimelineSyncQueue",
    "TimelineHoldQueue",
    "TimelineDiscordQueue",
  ]) {
    assert.equal(
      resourceNode(queue).getIn(["Properties", "VisibilityTimeout"]),
      360,
      queue,
    );
  }
  assert.doesNotMatch(template, /^  Editor(?:Function|Queue|EventSource):/m);
  // A clan's held stories (2026-10-11): five minutes on their own queue,
  // into the sync's dead letters, read by the same function.
  const hold = resource("TimelineHoldQueue");
  assert.match(hold, /^      DelaySeconds: 300$/m);
  assert.match(hold, /deadLetterTargetArn: !GetAtt TimelineSyncDlq\.Arn/);
  assert.match(
    resource("TimelineHoldEventSource"),
    /FunctionName: !Ref TimelineSyncFunction\n\s+EventSourceArn: !GetAtt TimelineHoldQueue\.Arn/,
  );
  // A clan whose own model edits (2026-10-11): its own queue, one clan
  // an invocation, into the sync's dead letters; the function has room
  // for three rounds of 50 s and the queue hides a message longer.
  const editor = resource("TimelineEditorQueue");
  assert.equal(
    resourceNode("TimelineEditorQueue").getIn([
      "Properties",
      "VisibilityTimeout",
    ]),
    360,
  );
  assert.doesNotMatch(editor, /DelaySeconds/);
  assert.match(editor, /deadLetterTargetArn: !GetAtt TimelineSyncDlq\.Arn/);
  const mapping = resource("TimelineEditorEventSource");
  assert.match(
    mapping,
    /FunctionName: !Ref TimelineSyncFunction\n\s+EventSourceArn: !GetAtt TimelineEditorQueue\.Arn\n\s+BatchSize: 1$/m,
  );
  const fn = resource("TimelineSyncFunction");
  const timeout = Number(/^ +(?:Timeout|TimeoutSeconds): (\d+)$/m.exec(fn)[1]);
  assert.ok(timeout >= 3 * 50 + 25 && timeout < 360, `timeout ${timeout}`);
  assert.match(
    template,
    /Queue: !GetAtt TimelineEditorQueue\.Arn\n\s+Filter:\n\s+S3Key: \{ Rules: \[\{ Name: prefix, Value: timeline-editor\/ \}\] \}/,
  );
});

test("the clan's model requests have a queue of their own, one request a relay run, inside the relay's timeout", async () => {
  // 2026-10-11: a leader's draft may wait 50 s for the provider
  // (`DEFERRED_RELAY_MS`); batched with mail it could outlast the run.
  const mapping = resource("ClanModelEventSource");
  assert.match(mapping, /EventSourceArn: !GetAtt ClanModelQueue\.Arn/);
  assert.match(mapping, /^      BatchSize: 1$/m);
  assert.match(
    template,
    /Queue: !GetAtt ClanModelQueue\.Arn\n\s+Filter:\n\s+S3Key: \{ Rules: \[\{ Name: prefix, Value: clan-model\/request\/ \}\] \}/,
  );
  assert.doesNotMatch(
    template,
    /Queue: !GetAtt EmailQueue\.Arn\n\s+Filter:\n\s+S3Key: \{ Rules: \[\{ Name: prefix, Value: clan-model\//,
  );
  const relay = resource("EmailRelayFunction");
  const timeout = Number(
    /^ +(?:Timeout|TimeoutSeconds): (\d+)$/m.exec(relay)[1],
  );
  const bridge = await readFile(
    new URL("../../../packages/clan/src/model-bridge.mjs", import.meta.url),
    "utf8",
  );
  const deferred = Number(
    /export const DEFERRED_RELAY_MS = ([\d_]+);/
      .exec(bridge)[1]
      .replaceAll("_", ""),
  );
  assert.ok(
    deferred + 5000 <= timeout * 1000,
    `${deferred} ms in ${timeout} s`,
  );
});

test("database-facing Lambda concurrency remains bounded", async () => {
  for (const id of ["SchedulerFunction", "MigrateFunction", "JobsFunction"]) {
    assert.equal(
      resourceNode(id).getIn(["Properties", "ReservedConcurrentExecutions"]),
      1,
      id,
    );
  }
});

test("the jobs Lambda's async retries are stated: two, inside an hour", async () => {
  // Review 2026-09-27 §6.7: a mail run that stops short of its
  // recipients fails on purpose, and the retry carries on from the ledger.
  const block = resource("JobsInvokeConfig");
  assert.match(block, /Type: AWS::Lambda::EventInvokeConfig/);
  assert.match(block, /FunctionName: !Ref JobsFunction/);
  const props = resourceNode("JobsInvokeConfig").get("Properties");
  assert.equal(props.get("MaximumEventAgeInSeconds"), 3600);
  assert.equal(props.get("MaximumRetryAttempts"), 2);
});

test("every database-facing Lambda names its connections and bounds its statements under its own timeout", async () => {
  // Review 2026-09-27 §3.1: five functions connected as one user with no
  // application_name and, the invoker's budget aside, no statement bound,
  // so a statement a Lambda abandoned ran on (0099, 2026-09-15; two `pop`
  // backends of 42 and 57 minutes, 2026-09-18).
  const functions = [
    ["WebApiWebRevision", "elixir-mcp-web-api"],
    ["CollectorWebRevision", "elixir-mcp-collector"],
    ["McpWebRevision", "elixir-mcp-mcp"],
    ["SchedulerFunction", "elixir-mcp-scheduler"],
    ["MigrateFunction", "elixir-mcp-migrate"],
    ["JobsFunction", "elixir-mcp-jobs"],
    ["TimelineSyncFunction", "elixir-mcp-timeline-sync"],
  ];
  for (const [logicalId, name] of functions) {
    const block = resource(logicalId);
    assert.match(block, /DATABASE_URL:/, logicalId);
    assert.match(
      block,
      new RegExp(`^          PGAPPNAME: ${name}$`, "m"),
      logicalId,
    );
    const timeoutMatch = /^ +(?:Timeout|TimeoutSeconds): (\d+)$/m.exec(block);
    assert.ok(timeoutMatch, `${logicalId} states its timeout`);
    const timeouts = [Number(timeoutMatch[1])];
    const options = /^          PGOPTIONS: "(.+)"$/m.exec(block)?.[1] ?? "";
    const statement = /-c statement_timeout=(\d+)s\b/.exec(options);
    assert.ok(statement, `${logicalId} sets statement_timeout`);
    assert.ok(
      timeouts.every((timeout) => Number(statement[1]) < timeout),
      `${logicalId}: statement_timeout ${statement[1]} s is under the ${timeouts.join("/")} s Lambda timeouts`,
    );
    assert.match(
      options,
      /-c idle_in_transaction_session_timeout=60s\b/,
      logicalId,
    );
    assert.doesNotMatch(
      options,
      /lock_timeout/,
      `${logicalId}: lock_timeout belongs to the read-only tool path only (the invoker), never a whole function`,
    );
  }
  // No other function reaches the database.
  assert.equal((template.match(/^          DATABASE_URL:/gm) ?? []).length, 7);
});

test("the collector door is its own function, role and route on the site API (2026-09-29)", async () => {
  // The role puts payloads, mail and the timeline sync's wakes and
  // nothing else: a write-once put needs no read, and the door lists
  // nothing.
  const role = resource("CollectorRole");
  assert.match(role, /RoleName: elixir-mcp-collector\n/);
  assert.deepEqual(
    [...role.matchAll(/^ {16}Action: (.+)$/gm)].map((m) => m[1]),
    ["s3:PutObject", "s3:PutObject", "s3:PutObject"],
  );
  assert.match(
    role,
    /elixir-mcp-outbox-\$\{AWS::AccountId\}\/timeline-sync\/\*\n/,
  );
  assert.match(
    role,
    /- \$\{Arn\}\/payloads\/\*\n\s+- Arn: !GetAtt ArchiveBucket\.Arn/,
  );
  assert.match(role, /elixir-mcp-outbox-\$\{AWS::AccountId\}\/email\/\*\n/);
  assert.match(
    resource("CollectorWebRevision"),
    /ExecutionRoleArn: !GetAtt CollectorRole\.Arn/,
  );
  const behaviours = cacheBehaviours();
  const collector = behaviours.find(
    ([path]) => path === "/api/collector/*",
  )?.[1];
  assert.match(collector, /TargetOriginId: collector/);
  assert.ok(
    behaviours.findIndex(([p]) => p === "/api/collector/*") <
      behaviours.findIndex(([p]) => p === "/api/*"),
  );
  const endpoint = resource("CollectorWebEndpoint");
  assert.match(endpoint, /AuthType: IamAuth/);
  assert.match(endpoint, /EndpointType: HomeRegion/);
  assert.match(endpoint, /RevisionId: !GetAtt CollectorWebRevision.RevisionId/);
  // Native HTTP 5xx counts collector failures; no duplicate paid counter.
  assert.doesNotMatch(template, /^  CollectorSubmitIngestErrorFilter:/m);
  assert.doesNotMatch(template, /^  SubmitIngestErrorAlarm:/m);
  // The writer sends If-None-Match before the policy demands it.
  assert.match(
    resource("ArchiveBucketPolicy"),
    /DependsOn: CollectorWebFunction\n/,
  );
  // The web-api no longer serves the door (2026-09-29): no payloads/
  // grant on its role, and no ingest filter on its log.
  assert.doesNotMatch(resource("WebApiRole"), /\$\{Arn\}\/payloads\//);
  assert.doesNotMatch(template, /^  SubmitIngestErrorFilter:/m);
  assert.doesNotMatch(
    template,
    /LogGroupName: !Ref WebApiLogGroup\n\s+FilterPattern: '"submit_ingest_error"'/,
  );
});

test("deploy flags: every known flag parses, anything else is refused", () => {
  const parsed = parseDeployArgs([
    "--skip-web",
    "--param=OpsQueueArn=arn:aws:sqs:us-east-1:1:q=x",
    "--acceptance=cards,war",
  ]);
  assert.equal(parsed.skipWeb, true);
  assert.equal(parsed.create, false);
  assert.deepEqual(parsed.params, {
    OpsQueueArn: "arn:aws:sqs:us-east-1:1:q=x",
  });
  assert.equal(parsed.acceptance, true);
  assert.equal(parsed.acceptanceFamily, "cards,war");
  assert.deepEqual(parsed.unknown, []);
  assert.equal(parsed.breakGlass, false);
  assert.equal(parsed.platform, false);
  assert.equal(parseDeployArgs(["--break-glass"]).breakGlass, true);
  assert.equal(parseDeployArgs(["--platform"]).platform, true);
  assert.equal(
    parseDeployArgs(["--verify-reference-seed"]).verifyReferenceSeed,
    true,
  );
  assert.equal(parseDeployArgs(["--help"]).help, true);
  assert.equal(parseDeployArgs(["-h"]).help, true);
  // 2026-09-25: `--help` was not a flag and an unknown flag was ignored,
  // so asking for help deployed production.
  for (const typo of ["--dry-run", "--skipweb", "help", "--param=", "-y"])
    assert.deepEqual(parseDeployArgs([typo]).unknown, [typo], typo);
});

/**
 * The phases deploy.mjs would run for these arguments, in order: the
 * real DEPLOY_PHASES and their `when`s, each `run` replaced by a
 * recorder (the lane phase reports `lane`). Nothing is built or sent.
 */
async function deployPhases(argv, { lane = "platform", throwIn } = {}) {
  const ran = [];
  const phases = DEPLOY_PHASES.map((phase) => ({
    ...phase,
    run: async (d) => {
      ran.push(phase.name);
      if (phase.name === "lane") d.lane = lane;
      if (phase.name === throwIn) throw new DeployExit(2, `stop at ${throwIn}`);
    },
  }));
  const code = await deploy(argv, { phases });
  return { code, ran };
}

const quiet = (t) => {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
};

test("deploy.mjs refuses its arguments before the first phase, so before the first AWS call", async (t) => {
  quiet(t);
  for (const argv of [
    ["--dry-run"],
    ["--create", "--verify-reference-seed"],
    ["--rotate-origin-secret", "--create"],
    ["--rotate-origin-secret", "--param=OriginSecret=x"],
    ["--rotate-origin-secret", "--param=OriginSecretPrevious="],
  ])
    assert.deepEqual(
      await deployPhases(argv),
      { code: 2, ran: [] },
      argv.join(" "),
    );
  assert.deepEqual(await deployPhases(["--help"]), { code: 0, ran: [] });
  assert.equal(
    argumentRefusal(parseDeployArgs(["--skip-web", "--acceptance=clans"])),
    null,
  );
  assert.match(
    argumentRefusal(parseDeployArgs(["--dry-run"])),
    /unknown argument --dry-run; nothing was deployed/,
  );
  // The checks that only read come first: the worktree, then the CI
  // gate, which decides before anything is built or sent.
  const names = DEPLOY_PHASES.map((p) => p.name);
  assert.deepEqual(names.slice(0, 5), [
    "worktree",
    "ci-gate",
    "lock",
    "account",
    "build",
  ]);
  for (const phase of DEPLOY_PHASES.slice(0, names.indexOf("account")))
    assert.doesNotMatch(
      phase.run.toString(),
      /\.send\(|buildAll\(|spawnSync\(/,
      phase.name,
    );
  const source = await readFile(
    new URL("../../../infra/scripts/deploy.mjs", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(source, /process\.argv\.(includes|find)\(/);
});

// 2026-11-22: the snapshot phase threw a plain Error after the stack had
// switched, so the site, the invalidation, smoke and the record were all
// skipped behind live Lambdas.
test("deploy.mjs: a failed statistics snapshot warns and the deploy finishes, exiting 1", async (t) => {
  const errors = [];
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(console, "error", (line) => errors.push(String(line)));
  const snapshot = DEPLOY_PHASES.find((p) => p.name === "public-stats");
  for (const [why, send] of [
    ["the function failed", async () => ({ FunctionError: "Unhandled" })],
    [
      "the invoke failed",
      async () => {
        throw new Error("socket hang up");
      },
    ],
  ]) {
    const ran = [];
    const phases = DEPLOY_PHASES.map((phase) =>
      phase.name === "public-stats"
        ? {
            ...phase,
            run: async (d) => {
              ran.push(phase.name);
              d.lambda = { send };
              d.sleep = async () => {};
              await snapshot.run(d);
            },
          }
        : {
            ...phase,
            run: async (d) => {
              ran.push(phase.name);
              if (phase.name === "lane") d.lane = "platform";
            },
          },
    );
    assert.equal(await deploy([], { phases }), 1, why);
    assert.deepEqual(
      ran.slice(ran.indexOf("public-stats")),
      [
        "public-stats",
        "card-art",
        "site",
        "invalidate",
        "prune",
        "smoke",
        "visibility",
        "acceptance",
        "clean-tree",
        "record",
      ],
      why,
    );
  }
  assert.match(errors.join("\n"), /WARNING: public statistics snapshot failed/);
  assert.match(
    errors.join("\n"),
    /deploy: live, but the public statistics snapshot failed/,
  );
});

test("deploy.mjs: a phase that crashes once production has changed says what is live", async (t) => {
  const errors = [];
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(console, "error", (line) => errors.push(String(line)));
  const crashIn = (name, changedBy) =>
    DEPLOY_PHASES.map((phase) => ({
      ...phase,
      run: async (d) => {
        if (phase.name === "lane") d.lane = "platform";
        if (phase.name === changedBy) d.changed = "the stack has switched";
        if (phase.name === name) throw new Error(`boom in ${name}`);
      },
    }));
  // Before anything changed, a crash is a crash: nothing is live.
  await assert.rejects(
    deploy([], { phases: crashIn("upload", "stack") }),
    /boom in upload/,
  );
  // After: exit 1, the phase and what is live, and how to finish.
  assert.equal(await deploy([], { phases: crashIn("site", "stack") }), 1);
  assert.match(
    errors.join("\n"),
    /STOPPED in the site phase, and the stack has switched\. .*run the deploy again/,
  );
  // The real phases set it: the stack once it has switched, the site
  // before its first upload.
  const source = (name) =>
    DEPLOY_PHASES.find((p) => p.name === name).run.toString();
  assert.match(source("stack"), /d\.changed = /);
  assert.match(
    source("site"),
    /d\.changed \?\?= [^;]+;\s+const result = await publish\(/,
  );
});

test("deploy.mjs: a phase that ends the deploy stops every phase after it", async (t) => {
  quiet(t);
  assert.deepEqual(await deployPhases([], { throwIn: "ci-gate" }), {
    code: 2,
    ran: ["worktree", "ci-gate"],
  });
  // The endpoint grant check refuses before anything is migrated or switched.
  const refused = await deployPhases([], { throwIn: "grants-check" });
  assert.equal(refused.code, 2);
  assert.equal(refused.ran.at(-1), "grants-check");
  for (const never of [
    "migrate-push",
    "migrate",
    "vocabulary",
    "stack",
    "grants",
  ])
    assert.ok(!refused.ran.includes(never), never);
  // Anything else thrown is a crash, not a refusal.
  const crash = DEPLOY_PHASES.map((phase) => ({
    ...phase,
    run: async () => {
      if (phase.name === "build") throw new Error("esbuild broke");
    },
  }));
  await assert.rejects(deploy([], { phases: crash }), /esbuild broke/);
});

test("deploy.mjs times each phase that runs, and only those", async () => {
  const clock = [0, 1000, 1000, 61_250, 61_250, 61_300];
  const d = { args: { skipWeb: true }, phases: [] };
  await runPhases(
    [
      { name: "one", run: async () => {} },
      {
        name: "skipped",
        when: (x) => !x.args.skipWeb,
        run: async () => assert.fail("ran"),
      },
      { name: "two", run: async () => {} },
      { name: "three", run: async () => {} },
    ],
    d,
    { now: () => clock.shift() },
  );
  assert.deepEqual(d.phases, [
    { name: "one", seconds: 1 },
    { name: "two", seconds: 60.3 },
    { name: "three", seconds: 0.1 },
  ]);
});

// Deploy lanes (structural assessment, Phase 4, 2026-09-29).
test("deploy lanes: a bundle is named by its content, never its zip or its mtimes", async () => {
  const a = await mkdtemp(path.join(tmpdir(), "lane-a-"));
  const b = await mkdtemp(path.join(tmpdir(), "lane-b-"));
  try {
    await writeFile(path.join(a, "index.mjs"), "export const x = 1;\n");
    await cp(path.join(a, "index.mjs"), path.join(a, "certificates-rds.pem"));
    const first = bundleFingerprint(a);
    assert.match(first, /^[0-9a-f]{16}$/);
    // The same files elsewhere, written later: the same name.
    await cp(a, b, { recursive: true });
    await utimes(path.join(b, "index.mjs"), 1, 1);
    assert.equal(bundleFingerprint(b), first);
    // One byte, or one file's name, is a different bundle.
    await writeFile(path.join(b, "index.mjs"), "export const x = 2;\n");
    assert.notEqual(bundleFingerprint(b), first);
    await rm(b, { recursive: true });
    await cp(a, b, { recursive: true });
    await cp(path.join(b, "index.mjs"), path.join(b, "other.mjs"));
    await rm(path.join(b, "index.mjs"));
    assert.notEqual(bundleFingerprint(b), first);
    assert.equal(codeKey("mcp", first), `code/mcp/${first}.zip`);
  } finally {
    await rm(a, { recursive: true, force: true });
    await rm(b, { recursive: true, force: true });
  }
});

test("deploy lanes: the live template matches with its non-ASCII stored as ?", () => {
  // Measured 2026-09-29: GetTemplate (Original) hands back every
  // section sign and dash of template.yaml as "?".
  assert.equal(sameTemplate("a \u00a7 b \u2014 c", "a ? b ? c"), true);
  assert.equal(sameTemplate("a \u00a7 b", "a \u00a7 b"), false);
  assert.equal(sameTemplate("a: 1", "a: 2"), false);
  assert.equal(sameTemplate("a: 1", undefined), false);
});

test("deploy lanes: the site lane only when nothing CloudFormation holds would change", () => {
  const codeKeys = { CodeBucket: "bucket", McpCodeKey: "code/mcp/1.zip" };
  const liveParameters = [
    { ParameterKey: "CodeBucket", ParameterValue: "bucket" },
    { ParameterKey: "McpCodeKey", ParameterValue: "code/mcp/1.zip" },
    { ParameterKey: "OpsQueueArn", ParameterValue: "arn" },
  ];
  const same = { codeKeys, liveParameters, template: "t", liveTemplate: "t" };
  assert.deepEqual(chooseLane(same), { lane: "site", changed: [] });
  assert.deepEqual(
    chooseLane({
      ...same,
      codeKeys: { ...codeKeys, McpCodeKey: "code/mcp/2.zip" },
    }),
    { lane: "platform", changed: ["McpCodeKey"] },
  );
  assert.deepEqual(chooseLane({ ...same, liveTemplate: "u" }).changed, [
    "template",
  ]);
  assert.deepEqual(chooseLane({ ...same, parameterChange: true }).changed, [
    "parameters",
  ]);
  assert.deepEqual(chooseLane({ ...same, platform: true }).changed, [
    "--platform",
  ]);
  // A stack that does not carry a key yet is a change, not a match.
  assert.equal(
    chooseLane({ ...same, liveParameters: liveParameters.slice(0, 1) }).lane,
    "platform",
  );
});

test("deploy lanes: migrations and the stack update run only in the platform lane", async (t) => {
  quiet(t);
  const head = [
    "worktree",
    "ci-gate",
    "lock",
    "account",
    "build",
    "upload",
    "assets",
  ];
  const web = ["card-art", "site", "invalidate", "prune"];
  const tail = ["smoke", "visibility", "acceptance", "clean-tree", "record"];
  // The site lane: no migrate push, no migrations, no stack update; the
  // vocabulary rides it anyway, and the grants are checked and read back.
  assert.deepEqual((await deployPhases([], { lane: "site" })).ran, [
    ...head,
    "lane",
    "grants-check",
    "vocabulary",
    "grants",
    ...web,
    ...tail,
  ]);
  // The platform lane: the endpoint grants are checked before the
  // migrate push, migrations run before the stack flips.
  assert.deepEqual((await deployPhases([], { lane: "platform" })).ran, [
    ...head,
    "lane",
    "grants-check",
    "migrate-push",
    "migrate",
    "vocabulary",
    "stack",
    "grants",
    "public-stats",
    ...web,
    ...tail,
  ]);
  // --create: no live stack to read a lane or a grant from; the stack
  // first, then its migrations.
  assert.deepEqual((await deployPhases(["--create"])).ran, [
    ...head,
    "stack",
    "grants",
    "first-migrations",
    "public-stats",
    ...web,
    ...tail,
  ]);
  // --skip-web: no card art, no site, no invalidation, no prune.
  assert.deepEqual(
    (await deployPhases(["--skip-web"], { lane: "platform" })).ran,
    [
      ...head,
      "lane",
      "grants-check",
      "migrate-push",
      "migrate",
      "vocabulary",
      "stack",
      "grants",
      "public-stats",
      ...tail,
    ],
  );
  // Both lanes name a bundle by its content.
  const source = await readFile(
    new URL("../../../infra/scripts/deploy.mjs", import.meta.url),
    "utf8",
  );
  assert.match(source, /codeKey\(name, bundleFingerprint\(dir\)\)/);
});

test("deploy lanes: the corpus's build time follows its sources, not the clock", async () => {
  const saved = process.env.SOURCE_DATE_EPOCH;
  try {
    process.env.SOURCE_DATE_EPOCH = "1790000000";
    assert.equal(sourceDateEpoch(), "1790000000");
    delete process.env.SOURCE_DATE_EPOCH;
    assert.match(sourceDateEpoch() ?? "0", /^\d+$/);
  } finally {
    if (saved === undefined) delete process.env.SOURCE_DATE_EPOCH;
    else process.env.SOURCE_DATE_EPOCH = saved;
  }
  // Every source named is a directory that exists: a renamed one would
  // quietly stop moving the date.
  for (const dir of CORPUS_SOURCES)
    assert.ok(statSync(path.join(repoRoot, dir)).isDirectory(), dir);
  const docs = await readFile(
    new URL("../../../packages/docs/build.mjs", import.meta.url),
    "utf8",
  );
  assert.match(docs, /built_at: builtAt\.toISOString\(\)/);
  const site = await readFile(
    new URL("../../../apps/site/src/_data/build.js", import.meta.url),
    "utf8",
  );
  assert.match(site, /process\.env\.SOURCE_DATE_EPOCH/);
});

// The CI gate (the PR workflow, 2026-09-26): a fake git and GitHub.
const HEAD = "a".repeat(40);
const PR_HEAD = "b".repeat(40);
const TREE = "t".repeat(40);
function gateWorld({
  main = HEAD,
  runs = {},
  pulls = [],
  trees = {},
  pullsThrow = false,
} = {}) {
  const calls = [];
  const git = (args) => {
    calls.push(args.join(" "));
    if (args[0] === "fetch") return "";
    if (args[1] === "HEAD") return HEAD;
    if (args[1] === "origin/main") return main;
    if (args[1] === "HEAD^{tree}") return TREE;
    throw new Error(`unexpected git ${args}`);
  };
  const ghApi = async (path) => {
    const check = path.match(/commits\/(\w+)\/check-runs/);
    if (check) {
      const seq = runs[check[1]];
      const run = Array.isArray(seq) ? seq.shift() : seq;
      return { check_runs: run ? [run] : [] };
    }
    if (/commits\/\w+\/pulls$/.test(path)) {
      if (pullsThrow) throw new Error("HTTP 502");
      return pulls;
    }
    const commit = path.match(/git\/commits\/(\w+)$/);
    if (commit) return { tree: { sha: trees[commit[1]] } };
    throw new Error(`unexpected gh ${path}`);
  };
  return { git, ghApi, calls };
}
const run = (ciGateWorld, opts = {}) =>
  ciGate({
    ...ciGateWorld,
    repo: "o/r",
    sleep: async () => {},
    pollMs: 1,
    ...opts,
  });
const green = { status: "completed", conclusion: "success" };
const red = { status: "completed", conclusion: "failure" };
const going = { status: "in_progress", conclusion: null };

test("ci gate: HEAD must be origin/main, fetched first", async () => {
  const w = gateWorld({ main: PR_HEAD, runs: { [HEAD]: green } });
  const r = await run(w);
  assert.equal(r.ok, false);
  assert.match(r.reason, /is not origin\/main/);
  assert.equal(w.calls[0], "fetch --quiet origin main");
});

test("ci gate: green on HEAD passes; red with nothing running refuses", async () => {
  assert.deepEqual(await run(gateWorld({ runs: { [HEAD]: green } })), {
    ok: true,
    sha: HEAD,
    via: "main",
  });
  const r = await run(gateWorld({ runs: { [HEAD]: red } }));
  assert.equal(r.ok, false);
  assert.match(r.reason, /check failed/);
});

test("ci gate: the merged PR's green head stands for HEAD only when the trees match", async () => {
  const pulls = [{ merged_at: "2026-09-26T20:00:00Z", head: { sha: PR_HEAD } }];
  const same = await run(
    gateWorld({
      pulls,
      trees: { [PR_HEAD]: TREE },
      runs: { [HEAD]: going, [PR_HEAD]: green },
    }),
  );
  assert.equal(same.ok, true);
  assert.match(same.via, /^PR head bbbbbbbb/);
  // A different tree (the branch was behind main) proves nothing about HEAD.
  const other = await run(
    gateWorld({
      pulls,
      trees: { [PR_HEAD]: "x".repeat(40) },
      runs: { [HEAD]: red, [PR_HEAD]: green },
    }),
  );
  assert.equal(other.ok, false);
  // An open PR is not a merge.
  const open = await run(
    gateWorld({
      pulls: [{ merged_at: null, head: { sha: PR_HEAD } }],
      trees: { [PR_HEAD]: TREE },
      runs: { [HEAD]: red, [PR_HEAD]: green },
    }),
  );
  assert.equal(open.ok, false);
  // The association lookup failing falls back to HEAD's own run.
  const fallback = await run(
    gateWorld({ pullsThrow: true, runs: { [HEAD]: green } }),
  );
  assert.equal(fallback.ok, true);
});

test("ci gate: a run not yet created or still going is waited for, up to the deadline", async () => {
  const w = gateWorld({ runs: { [HEAD]: [undefined, going, green] } });
  const lines = [];
  const r = await run(w, { log: (l) => lines.push(l) });
  assert.equal(r.ok, true);
  assert.equal(lines.length, 1, "announced once");
  let t = 0;
  const late = await run(gateWorld({ runs: { [HEAD]: going } }), {
    waitMs: 10,
    now: () => (t += 6),
  });
  assert.equal(late.ok, false);
  assert.match(late.reason, /did not finish/);
});

test("the failures the doors handle themselves are counted (#71)", async () => {
  const filter = resource("McpHandledFailureFilter");
  assert.match(filter, /LogGroupName: !Ref McpLogGroup/);
  assert.match(filter, /"tool_failed_unexpectedly"/);
  assert.match(filter, /"db_connect_failed"/);
  assert.doesNotMatch(filter, /^ *DefaultValue:/m);
});

/** Every alarm resource in the template, by logical id. */
function alarms() {
  return new Map(
    resources.items
      .filter(({ value }) => value.get("Type") === "AWS::CloudWatch::Alarm")
      .map(({ key, value }) => [key.value, sourceOf(value)]),
  );
}

test("the stack keeps two alarms, and each pages the ops queue (2026-11-03, 2026-11-30)", async () => {
  const all = alarms();
  // The account keeps alarms only where someone acts on them (Jamie,
  // 2026-11-03): the first two are Elixir's since then. Database free
  // storage moved to otto-ops' hourly check-cloud-metrics the same day.
  // Turnstile's dropped sign-in mail was a third from 2026-11-28 to
  // 11-30, when Jamie cut four alarms from the account ("we can do the
  // same with Dagu when it is really needed"): its metric filter stays
  // and otto-ops' check-cloud-metrics counts it. A new watch is a line
  // in that job's config, not an alarm here.
  assert.deepEqual(
    [...all.keys()],
    ["LedgerDeadJobsAlarm", "SchedulerMissingAlarm"],
  );
  assert.match(template, /^  TurnstileMailDroppedFilter:$/m);
  const names = {
    LedgerDeadJobsAlarm: "elixir-mcp-ledger-dead-jobs",
    SchedulerMissingAlarm: "elixir-mcp-scheduler-missing",
  };
  for (const [id, block] of all) {
    assert.match(block, new RegExp(`^      AlarmName: ${names[id]}$`, "m"), id);
    // Alarms reach the sysadmin queue through the topic, never email,
    // and say what missing data means.
    assert.match(block, /^      AlarmActions: \[!Ref AlarmTopic\]$/m, id);
    assert.doesNotMatch(block, /OKActions|InsufficientDataActions/, id);
    assert.match(
      block,
      /^      TreatMissingData: (notBreaching|breaching)$/m,
      id,
    );
    // CloudWatch's limits: M of N with M <= N, and N periods at most a
    // day under an hour's period, a week at an hour or more.
    const n = Number(block.match(/^      EvaluationPeriods: (\d+)$/m)?.[1]);
    const m = Number(
      block.match(/^      DatapointsToAlarm: (\d+)$/m)?.[1] ?? String(n),
    );
    const period = Number(block.match(/^ +Period: (\d+)$/m)?.[1] ?? Number.NaN);
    assert.ok(n >= 1 && m >= 1 && m <= n, id);
    assert.ok(n * period <= (period < 3600 ? 86_400 : 604_800), id);
  }
});

test("a sign-in mail Turnstile drops at the relay is counted, with no alarm of its own (2026-11-28, 2026-11-30)", async () => {
  const filter = resource("TurnstileMailDroppedFilter");
  assert.match(filter, /LogGroupName: !Ref EmailRelayLogGroup/);
  // The pattern itself is held to the relay's real lines in
  // services/email-relay/test/turnstile.test.mjs.
  assert.match(filter, /\$\.auth = "turnstile_checked"/);
  assert.match(filter, /MetricNamespace: ElixirMCP\/Turnstile\n/);
  assert.match(filter, /MetricName: MailDropped\n/);
  assert.doesNotMatch(filter, /^ *DefaultValue:/m);
  // The metric is counted each day by otto-ops' check-cloud-metrics
  // (log_metrics in its config/cloud-metrics.yaml). Its CloudWatch alarm
  // was removed on 2026-11-30 and none comes back.
  assert.equal(alarms().has("TurnstileMailDroppedAlarm"), false);
  assert.doesNotMatch(template, /elixir-mcp-turnstile-mail-dropped/);
  // Counting never changes the mode: enforce is its own decision.
  assert.equal(
    document.getIn(["Parameters", "TurnstileMode", "Default"]),
    "observe",
  );
});

test("the stack owns no CloudWatch dashboard; Grafana on Otto reads its metrics (2026-11-02)", async () => {
  assert.doesNotMatch(template, /AWS::CloudWatch::Dashboard/);
  assert.doesNotMatch(template, /^  OpsDashboard:$/m);
});

test("the distribution carries the shared edge web ACL, imported from projects-sysadmin (2026-11-02)", async () => {
  const distribution = resource("SiteDistribution");
  assert.match(
    distribution,
    /^        WebACLId: !ImportValue edge-waf-WebAclArn$/m,
  );
  // The web ACL is the edge-waf stack's; this stack owns none.
  assert.doesNotMatch(template, /AWS::WAFv2::/);
});

test("checkpoints every fifteen minutes, on the parameter group the database already has (2026-10-21)", async () => {
  const group = resource("DbParameterGroup");
  assert.match(group, /^        checkpoint_timeout: 900$/m);
  // Description and Family replace the group, and a new group reaches
  // the instance only at a reboot: neither moves with a parameter.
  assert.match(
    group,
    /^      Description: elixir-mcp postgres17 - slow statements and lock waits to the log$/m,
  );
  assert.match(group, /^      Family: postgres17$/m);
  assert.doesNotMatch(group, /DBParameterGroupName:/);
});

test("the micro's shared buffers are pinned at 128 MB, under RDS's quarter of memory (2026-12-02, #1285)", async () => {
  const group = resource("DbParameterGroup");
  // 16,384 pages of 8 kB. RDS's own value on the micro is 23,081 (180
  // MB), which left too little for six to ten new backends at once.
  assert.match(group, /^        shared_buffers: 16384$/m);
  // The pin is sized for the micro's 1 GB; a larger class drops it.
  assert.match(template, /^      DBInstanceClass: db\.t4g\.micro$/m);
});

test("CloudFront access logs reach CloudWatch for 24 months, without IP or query (2026-10-28)", async () => {
  const group = resource("WebAccessLogGroup");
  assert.match(group, /^      LogGroupName: \/elixir-mcp\/web-access$/m);
  assert.match(group, /^      RetentionInDays: 731$/m);
  const source = resource("WebAccessLogSource");
  assert.match(source, /^      LogType: ACCESS_LOGS$/m);
  assert.match(source, /distribution\/\$\{SiteDistribution\}$/m);
  const delivery = resource("WebAccessLogDelivery");
  const fields = [...delivery.matchAll(/^        - (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(fields, [
    "timestamp(ms)",
    "cs-method",
    "cs-uri-stem",
    "sc-status",
    "sc-bytes",
    "sc-range-start",
    "sc-range-end",
    "cs(User-Agent)",
    "x-edge-result-type",
  ]);
});

test("the legacy S3 edge log is retired: no client IP or query string kept (2026-10-28)", async () => {
  const distribution = resource("SiteDistribution");
  // Standard logging v2 (WebAccessLogDelivery) is the only access log;
  // the legacy Logging block wrote client IPs and query strings to S3.
  assert.match(distribution, /^        Comment: elixir\.poapkings\.com$/m);
  assert.doesNotMatch(distribution, /^        Logging:/m);
  assert.doesNotMatch(template, /EdgeLogBucket\.RegionalDomainName/);
});

test("the database connections verify the server against the bundled RDS roots (#71)", async () => {
  const urls = template.match(/!Sub "postgres:\/\/[^"]+"/g) ?? [];
  assert.equal(urls.length, 13);
  for (const url of urls) assert.match(url, /\?sslmode=verify-full"$/, url);
  assert.doesNotMatch(template, /sslmode=no-verify/);
  // Every function with a DATABASE_URL loads the bundle its package
  // carries, and only those packages carry it.
  const loads = template.match(/^          NODE_EXTRA_CA_CERTS: .+$/gm) ?? [];
  assert.equal(loads.length, 7);
  for (const line of loads)
    assert.ok(line.endsWith(`/var/task/${RDS_CA_PATH}`), line);
  assert.deepEqual(
    LAMBDAS.filter((l) => l.db).map((l) => l.name),
    [
      "web-api",
      "mcp",
      "scheduler",
      "migrate",
      "jobs",
      "collector",
      "timeline-sync",
    ],
  );
  const bundle = await readFile(
    new URL(`../../../${RDS_CA_BUNDLE}`, import.meta.url),
    "utf8",
  );
  assert.equal((bundle.match(/-----BEGIN CERTIFICATE-----/g) ?? []).length, 3);
});

test("secrets rotate without a sign-out: previous values and the epoch are wired (#71)", async () => {
  const webApi = resource("WebApiWebRevision");
  const collector = resource("CollectorWebRevision");
  const mcp = resource("McpWebRevision");
  const jobs = resource("JobsFunction");
  for (const door of [webApi, mcp]) {
    assert.match(
      door,
      /SESSION_SECRET_PREVIOUS: !If\n\s+- HasSessionSecretPrevious\n.+session_secret_previous\}\}"\n\s+- !Ref AWS::NoValue/,
    );
    assert.match(
      door,
      /ORIGIN_SECRET_PREVIOUS: !If\n\s+- HasOriginSecretPrevious\n\s+- !Ref OriginSecretPrevious\n/,
    );
  }
  for (const signer of [webApi, jobs])
    assert.match(
      signer,
      /UNSUBSCRIBE_SECRET: !If\n\s+- HasUnsubscribeKey\n.+unsubscribe_secret\}\}"/,
    );
  assert.doesNotMatch(jobs, /SESSION_SECRET_PREVIOUS/, "jobs only signs");
  // The collector door checks the origin as every door, and holds no
  // session or unsubscribe secret: it authenticates collector tokens.
  assert.match(
    collector,
    /ORIGIN_SECRET_PREVIOUS: !If\n\s+- HasOriginSecretPrevious\n\s+- !Ref OriginSecretPrevious\n/,
  );
  assert.doesNotMatch(collector, /SESSION_SECRET|UNSUBSCRIBE_SECRET/);
  // Every function holding a secret reference re-reads it when the epoch
  // moves: the seven database functions and the relay.
  assert.equal(
    (template.match(/^          SECRET_EPOCH: !Ref SecretEpoch$/gm) ?? [])
      .length,
    8,
  );
  assert.deepEqual(resourceNode("SiteDistribution").get("DependsOn").toJSON(), [
    "WebApiWebEndpoint",
    "McpWebEndpoint",
    "CollectorWebEndpoint",
  ]);
  for (const key of [
    "OriginSecretPrevious",
    "SessionSecretPreviousInSecret",
    "UnsubscribeKeyInSecret",
    "SecretEpoch",
  ]) {
    assert.ok(PRESERVED_PARAMETERS.includes(key), key);
    assert.match(template, new RegExp(`^  ${key}:$`, "m"), key);
  }
});

test("a preserved parameter's first deploy takes its default; a rotation carries the old origin secret (#71)", () => {
  const required = Object.fromEntries(
    [
      "CodeBucket",
      "WebApiCodeVersion",
      "McpCodeVersion",
      "CollectorCodeVersion",
      "WebApiBuild",
      "McpBuild",
      "CollectorBuild",
      "WebApiCodeKey",
      "McpCodeKey",
      "SchedulerCodeKey",
      "EmailRelayCodeKey",
      "MigrateCodeKey",
      "JobsCodeKey",
      "EditorCodeKey",
      "CollectorCodeKey",
      "TimelineSyncCodeKey",
    ].map((k) => [k, "x"]),
  );
  const existing = [...Object.keys(required), ...PRESERVED_PARAMETERS].filter(
    (k) => k !== "SecretEpoch",
  );
  const params = buildParameters(required, null, {}, existing);
  assert.equal(
    params.find((p) => p.ParameterKey === "SecretEpoch"),
    undefined,
    "never stored: omitted, so CloudFormation does not refuse UsePreviousValue",
  );
  assert.deepEqual(
    params.find((p) => p.ParameterKey === "OriginSecretPrevious"),
    { ParameterKey: "OriginSecretPrevious", UsePreviousValue: true },
  );
  const rotated = originRotation("old-origin");
  assert.equal(rotated.OriginSecretPrevious, "old-origin");
  assert.match(rotated.OriginSecret, /^[0-9a-f]{64}$/);
  assert.throws(() => originRotation(""), /no origin secret/);
  const withRotation = buildParameters(required, null, rotated, existing);
  assert.deepEqual(
    withRotation.find((p) => p.ParameterKey === "OriginSecret"),
    { ParameterKey: "OriginSecret", ParameterValue: rotated.OriginSecret },
  );
  assert.equal(
    parseDeployArgs(["--rotate-origin-secret"]).rotateOriginSecret,
    true,
  );
  assert.deepEqual(parseDeployArgs(["--param=OriginSecretPrevious="]).params, {
    OriginSecretPrevious: "",
  });
});

test("every stack parameter has exactly one deploy classification", async () => {
  const names = document.get("Parameters").items.map(({ key }) => key.value);
  const classified = [...REQUIRED_PARAMETERS, ...PRESERVED_PARAMETERS];
  assert.equal(new Set(classified).size, classified.length);
  assert.deepEqual(names.sort(), classified.sort());
});

test("native bundle identity changes only its own revision; shared configuration remains a dependency", async () => {
  const codeKeys = {
    "web-api": "code/web-api/one.zip",
    mcp: "code/mcp/one.zip",
    collector: "code/collector/one.zip",
  };
  const first = webBuildParameters(codeKeys);
  const doors = [
    ["WebApi", "web-api"],
    ["Mcp", "mcp"],
    ["Collector", "collector"],
  ];
  for (const [door, name] of doors) {
    assert.match(first[`${door}Build`], /^[0-9a-f]{16}$/);
    const next = webBuildParameters({
      ...codeKeys,
      [name]: `code/${name}/two.zip`,
    });
    const changed = Object.keys(first).filter(
      (key) => first[key] !== next[key],
    );
    assert.deepEqual(changed, [`${door}Build`]);
    for (const [otherDoor] of doors) {
      const revision = resource(`${otherDoor}WebRevision`);
      assert.match(revision, new RegExp(`Description: !Ref ${otherDoor}Build`));
      assert.match(revision, new RegExp(`APP_BUILD: !Ref ${otherDoor}Build`));
      assert.equal(
        changed.some((key) => revision.includes(`!Ref ${key}`)),
        otherDoor === door,
        `${door} bundle must only affect ${door}`,
      );
      assert.match(revision, /SECRET_EPOCH: !Ref SecretEpoch/);
      assert.match(revision, /ORIGIN_SECRET: !Ref OriginSecret/);
      assert.match(
        revision,
        /EgressNetworkConnectorArn: !GetAtt WebNetworkConnector.LatestVersionArn/,
      );
    }
  }
  assert.doesNotMatch(template, /!Ref WebBuild/);
  assert.throws(() => webBuildParameters({}), /missing native code key/);
  const deploy = await readFile(
    new URL("../../../infra/scripts/deploy.mjs", import.meta.url),
    "utf8",
  );
  assert.match(deploy, /\.\.\.webBuildParameters\(codeKeys\)/);
});

/** The distribution's ordered cache behaviours, as [path, block] pairs. */
function cacheBehaviours() {
  const behaviours = distributionConfig.get("CacheBehaviors");
  return behaviours.items.map((node) => [
    node.get("PathPattern"),
    sourceOf(node),
  ]);
}

test("the edge preserves no-referrer for shared HTML, API and PNG, with the usual fallback", async () => {
  const security = resource("SecurityHeadersPolicy");
  const match =
    /ReferrerPolicy:\n\s+Override: (true|false)\n\s+ReferrerPolicy: (\S+)/.exec(
      security,
    );
  assert.ok(match, "the response policy declares its override and fallback");
  const override = match[1] === "true";
  const fallback = match[2];
  assert.equal(fallback, "strict-origin-when-cross-origin");
  // CloudFront's documented contract: the configured value wins when
  // Override is true or the origin did not supply this header.
  // https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-properties-cloudfront-responseheaderspolicy-referrerpolicy.html
  const edgeHeader = (originHeader) =>
    override || !originHeader ? fallback : originHeader;
  const behaviours = cacheBehaviours();
  for (const path of [
    "/share/abcdefghijklmnopqrstuvwx",
    "/share/abcdefghijklmnopqrstuvwx.png",
    "/api/public/shared-items/abcdefghijklmnopqrstuvwx",
  ]) {
    const first = behaviours.find(([pattern]) =>
      new RegExp(`^${pattern.replace(/\*/g, ".*")}$`).test(path),
    );
    assert.ok(first, `an edge behavior owns ${path}`);
    assert.match(
      first[1],
      /ResponseHeadersPolicyId: !Ref SecurityHeadersPolicy\n/,
      path,
    );
    assert.equal(edgeHeader("no-referrer"), "no-referrer", path);
    assert.equal(
      edgeHeader(null),
      "strict-origin-when-cross-origin",
      `${path}: headerless origin keeps the fallback`,
    );
  }
  // Referrer policy ownership must not relax the other security controls.
  assert.match(security, /ContentSecurityPolicy:\n\s+Override: false/);
  assert.match(security, /ContentTypeOptions:\n\s+Override: true/);
  assert.match(security, /Header: Permissions-Policy\n\s+Override: true/);
  assert.match(
    security,
    /FrameOptions:\n\s+Override: true\n\s+FrameOption: DENY/,
  );
  assert.match(
    security,
    /StrictTransportSecurity:\n\s+Override: true\n\s+AccessControlMaxAgeSec: 63072000\n\s+IncludeSubdomains: true\n\s+Preload: false/,
  );
});

const CACHING_OPTIMIZED = "658327ea-f89d-4fab-a63d-7e88639e58f6";

test("the static router only resolves documents; native app behaviors bypass it", async () => {
  const { runInNewContext } = await import("node:vm");
  const router = resource("SpaRouter");
  assert.match(router, /Name: elixir-mcp-spa-router/);
  assert.doesNotMatch(router, /app\.html|key === '\/(?:console|clan|ladder)'/);
  const source = resourceNode("SpaRouter").getIn([
    "Properties",
    "FunctionCode",
  ]);
  const handler = runInNewContext(`${source}\nhandler`);
  for (const [uri, document] of [
    ["/", "/index.html"],
    ["/docs", "/docs/index.html"],
    ["/docs/", "/docs/index.html"],
    ["/clans", "/clans/index.html"],
    ["/assets/site.css", "/assets/site.css"],
  ]) {
    const request = { uri };
    assert.equal(handler({ request }), request);
    assert.equal(request.uri, document);
  }
  const behaviors = cacheBehaviours();
  for (const root of ["home", "timeline", "settings", "clan"])
    for (const pattern of [`/${root}`, `/${root}/*`]) {
      const behavior = behaviors.find(([path]) => path === pattern)?.[1];
      assert.ok(behavior, pattern);
      assert.match(behavior, /TargetOriginId: api/);
      assert.match(behavior, /CachePolicyId: !Ref WebPrivateCachePolicy/);
      assert.doesNotMatch(behavior, /GetAtt SpaRouter/);
    }
  // The folded Console, Ladder and service page left the app on
  // 2026-11-13: their addresses fall to the default behaviour's 404.
  for (const pattern of [
    "/console",
    "/console/*",
    "/ladder",
    "/ladder/*",
    "/data/service",
  ])
    assert.ok(
      !behaviors.some(([path]) => path === pattern),
      `${pattern} is routed again`,
    );
});

test("the static router answers scanner paths 404 itself; documents and files pass (#451)", async () => {
  const { runInNewContext } = await import("node:vm");
  const source = resourceNode("SpaRouter").getIn([
    "Properties",
    "FunctionCode",
  ]);
  const handler = runInNewContext(`${source}\nhandler`);
  // Read off the web API's 404s for the week to 10-21.
  for (const uri of [
    "/.env",
    "/.env.production",
    "/public/.env",
    "/.git/config",
    "/.git/logs/HEAD",
    "/.aws/credentials",
    "/.npmrc",
    "/.claude/settings.json",
    "/.github/workflows/deploy.yml",
    "/wp-login.php",
    "/wp-content/debug.log",
    "/wp-json/gravitysmtp/v1/tests/mock-data",
    "/wordpress",
    "/wp",
    "/phpinfo",
    "/phpinfo.php",
    "/api/phpinfo.php",
    "/_profiler/phpinfo",
    "/wp-config.php.bak",
    "/config.php",
    "/config.env",
    "/config.yaml",
    "/config/aws.yml",
    "/docker-compose.yml",
    "/Dockerfile",
    "/database.sql",
    "/credentials.ini",
    "/credentials",
    "/server/settings.py",
    "/temporal.toml",
    "/vendor/composer/installed.json",
    "/env.js",
    "/__env.js",
    "/env.json",
    "/config.js",
    "/config.json",
    "/app.config.js",
    "/runtime-config.js",
    "/globalConfig.js",
    "/server-config.json",
    "/assets/config.js",
    "/appsettings.json",
    "/appsettings.Development.json",
    "/credentials.json",
    "/secrets.json",
    "/settings.json",
    "/aws-exports.js",
    "/composer.json",
    "/auth.json",
  ]) {
    const answer = handler({ request: { uri } });
    assert.equal(answer.statusCode, 404, uri);
    assert.equal(answer.uri, undefined, uri);
  }
  // Documents, files and honest misses keep going to the bucket. A built
  // chunk is name-hash.js, so a word in its name never matches; the site
  // tests walk the whole built tree.
  for (const [uri, document] of [
    ["/docs/connections", "/docs/connections/index.html"],
    ["/cards/Inferno%20Dragon", "/cards/Inferno%20Dragon/index.html"],
    ["/assets/config-B3k9xQ2a.js", "/assets/config-B3k9xQ2a.js"],
    ["/assets/Settings-Cq1ZpK0e.js", "/assets/Settings-Cq1ZpK0e.js"],
    ["/assets/env-a1b2c3d4.js", "/assets/env-a1b2c3d4.js"],
    ["/assets/not-a-real-file.js", "/assets/not-a-real-file.js"],
    ["/docs/integration-api.json", "/docs/integration-api.json"],
    ["/llms.txt", "/llms.txt"],
    ["/feed.xml", "/feed.xml"],
    ["/favicon.ico", "/favicon.ico"],
    ["/environment", "/environment/index.html"],
    ["/wpa", "/wpa/index.html"],
  ]) {
    const request = { uri };
    assert.equal(handler({ request }), request, uri);
    assert.equal(request.uri, document);
  }
});

test("every behaviour compresses; only identical-for-everyone reads are cached (2026-10-21)", async () => {
  const behaviours = cacheBehaviours();
  for (const [path, block] of behaviours)
    assert.match(block, /\n\s+Compress: true\n/, `${path} compresses`);
  const cached = behaviours.filter(([, block]) =>
    block.includes(`CachePolicyId: ${CACHING_OPTIMIZED}\n`),
  );
  assert.deepEqual(
    cached.map(([path]) => path),
    ["/api/public/*", "/.well-known/*"],
  );
  for (const [path, block] of cached) {
    // Nothing but the path reaches the origin, so one cached object is
    // right for every caller; and nothing but a read is allowed.
    assert.doesNotMatch(block, /OriginRequestPolicyId/, path);
    assert.match(block, /AllowedMethods: \[GET, HEAD\]\n/, path);
  }
  // The one other cached behaviour is the private RSS link, keyed by its
  // own path (the token) and pinned in its own test below.
  for (const [path, block] of behaviours)
    if (!cached.some(([p]) => p === path))
      assert.match(
        block,
        path === "/api/rss/*"
          ? /CachePolicyId: !Ref RssFeedCachePolicy\n/
          : /CachePolicyId: !Ref WebPrivateCachePolicy\n/,
        `${path} is private`,
      );
  const [, metadata] = cached.find(([path]) => path === "/.well-known/*");
  assert.match(metadata, /TargetOriginId: mcpapi\n/);
});

test("every public read is cached at the edge by one /api/public/* behaviour (#73)", async () => {
  const behaviours = cacheBehaviours();
  const paths = behaviours.map(([p]) => p);
  // CloudFront takes the FIRST pattern that matches, so the public
  // behaviour must come before the CachingDisabled /api/v1/* and /api/*.
  assert.equal(paths[0], "/api/public/shared-items/*");
  assert.ok(
    paths.indexOf("/api/public/shared-items/*") <
      paths.indexOf("/api/public/*"),
  );
  assert.ok(paths.indexOf("/api/public/*") < paths.indexOf("/api/v1/*"));
  assert.ok(paths.indexOf("/api/v1/*") < paths.indexOf("/api/*"));
  // It replaces the two specific behaviours (#23): nothing else under it.
  assert.deepEqual(
    paths.filter((p) => p.startsWith("/api/public")),
    ["/api/public/shared-items/*", "/api/public/*"],
  );
  const [, block] = behaviours.find(([p]) => p === "/api/public/*");
  assert.match(block, /TargetOriginId: api\n/);
  assert.match(block, /AllowedMethods: \[GET, HEAD\]\n/);
  assert.ok(block.includes(`CachePolicyId: ${CACHING_OPTIMIZED}\n`));
  // No origin request policy: no cookie, header or query string reaches
  // the origin, so one cached object serves every caller.
  assert.doesNotMatch(block, /OriginRequestPolicyId/);
});

test("Clan always uses the shared account door and never falls back to the retired runtime", async () => {
  const behaviours = cacheBehaviours();
  const paths = behaviours.map(([p]) => p);
  // Clan is part of Elixir: /api/clan/* is the site API's own /api/*
  // behaviour, with no behaviour of its own and none before /api/* that
  // would take it instead.
  assert.ok(!paths.some((p) => p.startsWith("/api/clan")));
  const toClan = (p) =>
    new RegExp(`^${p.replace(/\*/g, ".*")}$`).test("/api/clan/me");
  const first = behaviours.find(([p]) => toClan(p));
  assert.equal(first?.[0], "/api/*");
  const [, block] = first;
  assert.match(block, /TargetOriginId: api\n/);
  assert.match(block, /OriginRequestPolicyId: !Ref SiteApiOriginRequestPolicy/);
  assert.doesNotMatch(
    template,
    /ClanApiOriginRequestPolicy|ClanApiDomain|Id: clanapi|Id: clanweb/,
  );
  // Clan's own feedback lane retired into the one system (0204).
  assert.doesNotMatch(template, /ClanMaintainerTags|CLAN_MAINTAINER_TAGS/);
  const shared = resource("SiteApiOriginRequestPolicy");
  assert.match(shared, /CookiesConfig: \{ CookieBehavior: all \}/);
  assert.match(shared, /x-elixir-client/);
  const external = resource("McpOriginRequestPolicy");
  assert.match(external, /CookieBehavior: none/);
  // The app takes two patterns, never /clan*, which would take /clans.
  assert.deepEqual(
    paths.filter((p) => p.startsWith("/clan")),
    ["/clan", "/clan/*"],
  );
});

// Cross-site request defence (2026-11-23): the consent POST and the web
// API's cookie writes read Origin and Sec-Fetch-Site, so both doors that
// see the session cookie must be sent them. An origin request policy is
// not part of the cache key; the one cache policy these behaviours use
// keys on Authorization alone, so the new headers split no cache.
test("both cookie doors are sent origin and sec-fetch-site, within CloudFront's ten", async () => {
  for (const policy of [
    "SiteApiOriginRequestPolicy",
    "OauthAuthorizeOriginRequestPolicy",
  ]) {
    const block = resource(policy);
    const list = /Headers:\s*\[([^\]]*)\]/.exec(block);
    assert.ok(list, policy);
    const headers = list[1]
      .split(",")
      .map((h) => h.trim())
      .filter(Boolean);
    assert.ok(headers.includes("origin"), `${policy}: origin`);
    assert.ok(headers.includes("sec-fetch-site"), `${policy}: sec-fetch-site`);
    assert.ok(headers.length <= 10, `${policy}: ${headers.length} headers`);
  }
  const cache = resource("WebPrivateCachePolicy");
  assert.match(cache, /Headers: \[Authorization\]/);
  assert.doesNotMatch(cache, /\b(origin|sec-fetch-site)\b/i);
  const behaviours = cacheBehaviours();
  for (const [path, block] of behaviours) {
    if (
      !/OriginRequestPolicyId: !Ref (SiteApi|OauthAuthorize)OriginRequestPolicy/.test(
        block,
      )
    )
      continue;
    assert.match(
      block,
      /CachePolicyId: !Ref WebPrivateCachePolicy/,
      `${path} keys its cache on Authorization alone`,
    );
  }
});

function functionsContaining(pattern) {
  return resources.items
    .filter(
      ({ value }) =>
        ["AWS::Lambda::Function", "AWS::Lambda::WebFunctionRevision"].includes(
          value.get("Type"),
        ) && pattern.test(sourceOf(value)),
    )
    .map(({ key }) => key.value);
}

// The jobs Lambda joined on 2026-10-10: the morning run posts a clan's
// Actions to its Discord, through a webhook sealed under this secret. It
// already holds the session secret, so no stronger key came with it.
// The timeline sync joined the same day: a clan's activity rewritten by
// the clan's own model goes through Clan's model bridge, whose request
// it seals. It holds the database password already, and logs no key.
test("the private sealing secret is limited to the web API, the morning run, the timeline sync and the egress relay", async () => {
  const consumers = functionsContaining(/CLAN_MODEL_SECRET:/);
  assert.deepEqual(consumers, [
    "WebApiWebRevision",
    "EmailRelayFunction",
    "TimelineSyncFunction",
    "JobsFunction",
  ]);
  assert.equal((template.match(/CLAN_MODEL_SECRET:/g) ?? []).length, 4);
  assert.equal(
    (
      template.match(/\$\{AppSecretName\}:SecretString:clan_sealing_secret/g) ??
      []
    ).length,
    4,
  );
});

test("the stored Timeline has no switch left, and its sweep has a rule of its own", async () => {
  // Every reader reads the stored stories and every clan is written
  // (2026-11-28): no TimelineStory parameter, variable or classing.
  assert.doesNotMatch(template, /TimelineStory|TIMELINE_STORY/);
  assert.ok(!PRESERVED_PARAMETERS.some((p) => p.startsWith("TimelineStory")));
  // The jobs' five-minute story sweep, by its own name.
  assert.match(
    template,
    /^  StorySweepRule:\n(?: {4}.*\n)*? {10}Input: '\{"story_sweep": true\}'$/m,
  );
  assert.doesNotMatch(template, /home_feeds|HomeFeeds/);
});

test("Turnstile: only the relay holds the secret, only once the app secret carries it; the doors and relay share one mode", async () => {
  // The doors reach only the NAT-free VPC; the relay is the one function
  // that can ask Cloudflare, so it alone holds the secret.
  assert.deepEqual(functionsContaining(/TURNSTILE_SECRET_KEY:/), [
    "EmailRelayFunction",
  ]);
  assert.match(
    template,
    /TURNSTILE_SECRET_KEY: !If\n\s+- HasTurnstileKey\n.+turnstile_secret_key\}\}"\n\s+- !Ref AWS::NoValue/,
  );
  assert.match(
    template,
    /^  HasTurnstileKey: !Equals \[!Ref TurnstileKeyInSecret, "true"\]$/m,
  );
  assert.deepEqual(functionsContaining(/TURNSTILE_MODE: !Ref TurnstileMode/), [
    "WebApiWebRevision",
    "McpWebRevision",
    "EmailRelayFunction",
  ]);
  assert.match(
    template,
    /^  TurnstileMode:\n {4}Type: String\n {4}Default: observe$/m,
  );
  for (const key of ["TurnstileKeyInSecret", "TurnstileMode"])
    assert.ok(PRESERVED_PARAMETERS.includes(key), key);
  // The relay keeps verdicts under its own prefix, and nothing else.
  const relayRole = resource("EmailRelayRole");
  assert.match(relayRole, /mail-delivery\/turnstile\/\*/);
  // The site's CSP lets the console load Cloudflare's script and frame.
  assert.match(
    template,
    /script-src 'self' https:\/\/tinylytics\.app https:\/\/challenges\.cloudflare\.com;\n\s+frame-src https:\/\/challenges\.cloudflare\.com;/,
  );
});

test("every /api/public route is a GET that states its own freshness (#73)", async () => {
  // Cached under CachingOptimized, a response without Cache-Control
  // would live a DAY at the edge (the policy's default TTL), and a
  // write under /api/public would be refused by the GET/HEAD behaviour.
  const source = await readFile(
    new URL("../../web-api/src/routes/public.mjs", import.meta.url),
    "utf8",
  );
  const routes = [
    ...source.matchAll(/^ {4}"([A-Z]+) (\/api\/public[^"]*)":/gm),
  ];
  assert.ok(routes.length >= 5, "the public routes are found");
  for (let i = 0; i < routes.length; i += 1) {
    const [, method, route] = routes[i];
    assert.equal(method, "GET", route);
    const handler = source.slice(routes[i].index, routes[i + 1]?.index);
    assert.match(
      handler,
      /"cache-control": "public, max-age=\d+"/,
      `${route} states its max-age`,
    );
  }
});

// Publishing the site (#73, 2026-10-21): services/mcp/test/site-publish.test.mjs.

test("CI builds the site once per job (#73)", async () => {
  // The test runner (infra/scripts/test.mjs) builds the merged tree once
  // when the site workspace is among its units, so no test shard builds
  // it in a step of its own; each e2e shard runs on a runner of its own
  // and builds it once for the Playwright webServer.
  const workflow = await readFile(
    new URL("../../../.github/workflows/validate.yml", import.meta.url),
    "utf8",
  );
  const job = (name) =>
    workflow
      .split(/^ {2}(?=[a-z][\w-]*:\s*$)/m)
      .find((block) => block.startsWith(`${name}:`)) ?? "";
  const builds = /^\s*- run: .*build-site\.mjs/gm;
  assert.equal(job("test").match(builds)?.length ?? 0, 0);
  assert.equal(job("static").match(builds)?.length ?? 0, 0);
  assert.equal(job("e2e").match(builds)?.length ?? 0, 1);
  assert.equal(workflow.match(builds)?.length ?? 0, 1);
  const playwright = await readFile(
    new URL("../../../apps/web/playwright.config.ts", import.meta.url),
    "utf8",
  );
  assert.match(playwright, /process\.env\.CI\s*\?\s*serve/);
  const site = JSON.parse(
    await readFile(
      new URL("../../../apps/site/package.json", import.meta.url),
      "utf8",
    ),
  );
  // A focused `npm test -w @elixir-mcp/site` builds it in pretest; the
  // runner runs only the test script (unitCommand), never pretest,
  // because it built it first.
  assert.match(site.scripts.pretest, /build-site\.mjs/);
  assert.doesNotMatch(site.scripts.test, /build/);
  const runner = await readFile(
    new URL("../../../infra/scripts/test.mjs", import.meta.url),
    "utf8",
  );
  assert.match(runner, /"infra\/scripts\/build-site\.mjs", "--skip-stats"/);
});

test("the one-minute mail rule also drains answers to feedback (0204)", async () => {
  assert.match(
    resource("CollectorUpgradeRule"),
    // With web push off (its switch, 2026-11-16) the rule's input is this.
    /- '\{"collector_upgrades": true, "feedback_answers": true\}'/,
  );
});

test("web push (2026-11-16): one stack switch, the relay alone reads the one secret, and the lanes it uses", async () => {
  // The minute rule drains web push only while the switch is on.
  assert.match(
    resource("CollectorUpgradeRule"),
    /Input: !If\n\s+- WebPushOn\n\s+- '\{"collector_upgrades": true, "feedback_answers": true, "web_push": true\}'/,
  );
  assert.match(template, /WebPushOn: !Equals \[!Ref WebPush, "on"\]/);
  // GetSecretValue appears twice, both in the relay's role: this secret
  // and the moderation key's (below).
  const reads = [...template.matchAll(/secretsmanager:GetSecretValue/g)];
  assert.equal(reads.length, 2);
  const relay = resource("EmailRelayRole");
  assert.match(relay, /secretsmanager:GetSecretValue/);
  assert.match(
    relay,
    /arn:aws:secretsmanager:\$\{AWS::Region\}:\$\{AWS::AccountId\}:secret:elixir-mcp\/web-push-\?\?\?\?\?\?/,
  );
  // The private key is never an environment variable: the relay gets the
  // secret's name, the web API only the public key's dynamic reference.
  assert.doesNotMatch(template, /vapid_private_key/);
  assert.match(
    template,
    /VAPID_PUBLIC_KEY: !If\n\s+- WebPushOn\n\s+- "\{\{resolve:secretsmanager:elixir-mcp\/web-push:SecretString:vapid_public_key\}\}"/,
  );
  assert.match(template, /Value: web-push\/ \}/);
  assert.match(template, /Value: push-receipt\/ \}/);
});

test("comments' moderation key (2026-11-17): its own secret, read by the relay at runtime, never an environment variable", async () => {
  // No environment variable carries the key or a reference to it.
  assert.doesNotMatch(template, /MODERATION_API_KEY/);
  assert.doesNotMatch(template, /moderation_api_key\}\}/);
  assert.doesNotMatch(template, /SecretString:moderation_api_key/);
  // The relay gets the secret's name, only while comments are on.
  const fn = resource("EmailRelayFunction");
  assert.match(
    fn,
    /MODERATION_SECRET_ID:\n\s+!If \[HasComments, elixir-mcp\/moderation, !Ref AWS::NoValue\]/,
  );
  // Its role reads that one secret, under the same switch.
  const relay = resource("EmailRelayRole");
  assert.match(
    relay,
    /- !If\n\s+- HasComments\n\s+- Effect: Allow\n\s+Action: secretsmanager:GetSecretValue\n\s+Resource: !Sub arn:aws:secretsmanager:\$\{AWS::Region\}:\$\{AWS::AccountId\}:secret:elixir-mcp\/moderation-\?\?\?\?\?\?\n\s+- !Ref AWS::NoValue/,
  );
  // No other function is granted it.
  const grants = [...template.matchAll(/secret:elixir-mcp\/moderation-/g)];
  assert.equal(grants.length, 1);
});

test("posts (2026-11-17): off by default, effective only with comments on, preserved across deploys, no new secret or grant", async () => {
  assert.match(
    template,
    /  PostsEnabled:\n\s+Type: String\n\s+Default: "false"\n\s+AllowedValues: \["true", "false"\]/,
  );
  assert.match(
    template,
    /HasPosts: !And\n\s+- !Condition HasComments\n\s+- !Equals \[!Ref PostsEnabled, "true"\]/,
  );
  // The web API, digest and person-scoped MCP share the same combined switch.
  const env = [
    ...template.matchAll(
      /POSTS_ENABLED: !If \[HasPosts, "true", !Ref AWS::NoValue\]/g,
    ),
  ];
  assert.equal(env.length, 3);
  assert.equal([...template.matchAll(/POSTS_ENABLED/g)].length, 3);
  assert.match(
    resource("McpWebRevision"),
    /POSTS_ENABLED: !If \[HasPosts, "true", !Ref AWS::NoValue\]/,
  );
  assert.match(
    resource("JobsFunction"),
    /POSTS_ENABLED: !If \[HasPosts, "true", !Ref AWS::NoValue\]/,
  );
  const { PRESERVED_PARAMETERS } =
    await import("../../../infra/scripts/parameters.mjs");
  assert.ok(PRESERVED_PARAMETERS.includes("PostsEnabled"));
});

test("a site miss fails over to the site's 404 page, on the site behaviour alone", async () => {
  // The default (site) behaviour targets the group: the bucket first,
  // then the web API, which answers 404.html with a true 404.
  const group = sourceOf(distributionConfig.get("OriginGroups"));
  assert.match(group, /- Id: site-or-miss\n/);
  assert.match(group, /Items: \[403, 404\]/);
  assert.match(group, /- OriginId: site\n\s+- OriginId: api\n/);
  const defaults = sourceOf(distributionConfig.get("DefaultCacheBehavior"));
  assert.match(defaults, /TargetOriginId: site-or-miss\n/);
  // No other behaviour fails over: the API, MCP and OAuth doors keep
  // their own refusals, and CustomErrorResponses, which are
  // distribution-wide, stay out.
  for (const [p, block] of cacheBehaviours())
    assert.doesNotMatch(
      block,
      /TargetOriginId: site-or-miss/,
      `${p} fails over`,
    );
  assert.doesNotMatch(template, /^\s+CustomErrorResponses:/m);
  // The web API may read the page it serves, and nothing else new.
  assert.match(
    template,
    /arn:aws:s3:::elixir-mcp-site-\$\{AWS::AccountId\}\/404\.html/,
  );
});

test("Discord posts refused or lost across every webhook are counted from the relay's log", async () => {
  const filter = resource("DiscordUndeliveredFilter");
  assert.match(filter, /LogGroupName: !Ref EmailRelayLogGroup/);
  assert.match(filter, /FilterPattern: '"discord_undelivered"'/);
  assert.match(filter, /MetricName: Undelivered\n/);
  assert.doesNotMatch(template, /^  DiscordUndeliveredAlarm:$/m);
});

test("OAuth form spaces normalize before origin signing without changing literal pluses or repeats", async () => {
  const { runInNewContext } = await import("node:vm");
  const source = resourceNode("OauthQueryNormalizer").getIn([
    "Properties",
    "FunctionCode",
  ]);
  const handler = runInNewContext(`${source}\nhandler`);
  const request = {
    querystring: {
      scope: {
        value: "openid+players%3Aread",
        multiValue: [
          { value: "openid+players%3Aread" },
          { value: "literal%2Bplus" },
        ],
      },
      state: { value: "a%2Bb+c" },
    },
  };
  assert.equal(handler({ request }), request);
  assert.equal(request.querystring.scope.value, "openid%20players%3Aread");
  assert.deepEqual(
    request.querystring.scope.multiValue.map((p) => p.value),
    ["openid%20players%3Aread", "literal%2Bplus"],
  );
  assert.equal(request.querystring.state.value, "a%2Bb%20c");
  // What URLSearchParams writes for a search with a space (Clan's roster
  // find, 2026-10-16: the edge's own 403 HTML until this ran there).
  const find = { querystring: { find: { value: "King+Thing" } } };
  handler({ request: find });
  assert.equal(find.querystring.find.value, "King%20Thing");
  assert.equal(
    new URLSearchParams(`find=${find.querystring.find.value}`).get("find"),
    new URLSearchParams("find=King+Thing").get("find"),
    "the doors read both spellings as the same space",
  );
});

test("the RSS link's behaviour forwards no cookie, so a reader's If-None-Match reaches the origin", async () => {
  // CloudFront does not support If-None-Match or If-Modified-Since on a
  // behaviour that forwards cookies ("Conditional requests",
  // https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/RequestAndResponseBehaviorCustomOrigin.html).
  // On /api/*, which forwards them all, five reader polls in a row were
  // 200s of one size and none a 304 (2026-11-22). The link's token is in
  // its path, so its own behaviour forwards none.
  const behaviours = cacheBehaviours();
  const paths = behaviours.map(([p]) => p);
  const takes = (pattern, path) =>
    new RegExp(`^${pattern.replace(/\*/g, ".*")}$`).test(path);
  const first = behaviours.find(([p]) => takes(p, "/api/rss/a-token.xml"));
  assert.equal(first?.[0], "/api/rss/*");
  assert.ok(paths.indexOf("/api/rss/*") < paths.indexOf("/api/*"));
  const [, block] = first;
  assert.match(block, /TargetOriginId: api\n/);
  assert.match(block, /AllowedMethods: \[GET, HEAD\]\n/);
  assert.match(block, /CachePolicyId: !Ref RssFeedCachePolicy\n/);
  assert.match(block, /OriginRequestPolicyId: !Ref McpOriginRequestPolicy\n/);
  const forwarded = resource("McpOriginRequestPolicy");
  assert.match(forwarded, /CookiesConfig: \{ CookieBehavior: none \}/);
  // The link's own settings need the session and stay on the site API's
  // door.
  assert.equal(
    behaviours.find(([p]) => takes(p, "/api/me/rss"))?.[0],
    "/api/*",
  );
});

test("the edge keeps each RSS link's feed for at most an hour, keyed by its path alone (2026-11-23)", async () => {
  // The owner asked for the feed to be cached per user; one hour bounds
  // how long a reset, a turned-off link, a closed account, a removed post
  // or a block can linger at the edge, with no invalidation and no IAM.
  const policy = resource("RssFeedCachePolicy");
  assert.match(policy, /Type: AWS::CloudFront::CachePolicy\n/);
  assert.match(policy, /Name: elixir-mcp-rss-feed\n/);
  assert.match(policy, /\n\s+MinTTL: 0\n/);
  assert.match(policy, /\n\s+DefaultTTL: 0\n/);
  assert.match(policy, /\n\s+MaxTTL: 3600\n/);
  // The token is the path, so the path is the whole key: one copy per
  // link, never one shared across links, and nothing a reader sends
  // splits it.
  assert.match(policy, /HeadersConfig: \{ HeaderBehavior: none \}/);
  assert.match(policy, /CookiesConfig: \{ CookieBehavior: none \}/);
  assert.match(policy, /QueryStringsConfig: \{ QueryStringBehavior: none \}/);
  assert.match(policy, /EnableAcceptEncodingGzip: true\n/);
  assert.match(policy, /EnableAcceptEncodingBrotli: true\n/);
  assert.doesNotMatch(policy, /Authorization/);

  const behaviours = cacheBehaviours();
  const rss = behaviours.find(([p]) => p === "/api/rss/*")?.[1];
  assert.match(rss, /CachePolicyId: !Ref RssFeedCachePolicy\n/);
  // The policy is the feed's alone.
  assert.deepEqual(
    behaviours
      .filter(([, block]) => block.includes("!Ref RssFeedCachePolicy"))
      .map(([p]) => p),
    ["/api/rss/*"],
  );
  // Every other site API is unchanged: private, with the session.
  const api = behaviours.find(([p]) => p === "/api/*")?.[1];
  assert.match(api, /CachePolicyId: !Ref WebPrivateCachePolicy\n/);
  assert.match(api, /OriginRequestPolicyId: !Ref SiteApiOriginRequestPolicy\n/);
  const priv = resource("WebPrivateCachePolicy");
  assert.match(priv, /\n\s+MaxTTL: 1\n/);
  assert.match(priv, /Headers: \[Authorization\]/);
});

test("every behaviour that reaches a Web Function normalizes the query before signing", async () => {
  // The origin access control signs every origin request, and a raw '+'
  // in a forwarded query breaks the signature (2026-10-16: /clan/*,
  // /console, /api/*, /api/v1/*, /api/public/*, /mcp, /oauth/* all
  // answered CloudFront's 403). A behaviour takes one function per event
  // type, so each carries exactly one viewer-request association.
  const behaviours = cacheBehaviours();
  const doors = behaviours.filter(([, block]) =>
    /TargetOriginId: (?:api|mcpapi|collector)\n/.test(block),
  );
  assert.ok(doors.length >= 17, `${doors.length} door behaviours`);
  assert.equal(doors.length, behaviours.length, "every behaviour is a door's");
  for (const [path, block] of doors) {
    assert.equal(
      block.match(/EventType: viewer-request/g)?.length,
      1,
      `${path}: one viewer-request function`,
    );
    assert.match(
      block,
      /FunctionAssociations:\n\s+- EventType: viewer-request\n\s+FunctionARN: !GetAtt OauthQueryNormalizer\.FunctionMetadata\.FunctionARN/,
      path,
    );
  }
  const fallback = sourceOf(distributionConfig.get("DefaultCacheBehavior"));
  assert.match(fallback, /FunctionARN: !GetAtt SpaRouter/);
  assert.doesNotMatch(fallback, /OauthQueryNormalizer/);
});

test("native doors cap the private database pools and pin IAM HomeRegion revisions", async () => {
  for (const [door, pool, environments] of [
    ["WebApi", 4, 2],
    ["Collector", 2, 2],
    ["Mcp", 4, 4],
  ]) {
    const revision = resource(`${door}WebRevision`);
    const endpoint = resource(`${door}WebEndpoint`);
    assert.match(
      revision,
      /EgressNetworkConnectorArn: !GetAtt WebNetworkConnector.LatestVersionArn/,
    );
    assert.match(revision, new RegExp(`DB_POOL_MAX: "${pool}"`));
    assert.match(endpoint, /EndpointType: HomeRegion/);
    assert.match(endpoint, /AuthType: IamAuth/);
    assert.match(
      endpoint,
      new RegExp(`RevisionId: !GetAtt ${door}WebRevision.RevisionId`),
    );
    assert.match(endpoint, new RegExp(`MaxEnvironments: ${environments} \\}`));
    assert.match(endpoint, /RateLimit: 100/);
  }
  assert.match(template, /SigningBehavior: always-amz-auth/);
  assert.match(template, /Headers: \[Authorization\]/);
});

// The card mirror is the browser boundary, including Verify and collector art.
test("the image policy cannot hotlink Supercell card art", async () => {
  assert.ok(!template.includes("https://api-assets.clashroyale.com"));
});

test("the migrate role reads the archive and writes nothing to S3", async () => {
  // 2026-11-13: the clan-migration/v1 and right-sizing/v1 grants
  // outlived the code that used them. The ops read payloads/ (series
  // backfills, receipt diagnostics) and calls/ (the capture censuses).
  const role = resource("MigrateRole");
  assert.match(role, /RoleName: elixir-mcp-migrate/);
  assert.doesNotMatch(role, /s3:PutObject|s3:DeleteObject/);
  assert.doesNotMatch(role, /clan-migration|right-sizing/);
  const prefixes = [...role.matchAll(/\$\{Arn\}\/([^\s]+)/g)].map((m) => m[1]);
  assert.deepEqual(prefixes.sort(), ["calls/*", "payloads/*"]);
});

test("the web-api lists only the outbox keys it reads, and nothing in the archive", () => {
  const role = resource("WebApiRole");
  // Every list is on the outbox and names its prefixes.
  const lists = [
    ...role.matchAll(
      /Action: s3:ListBucket\n\s+Resource: ([^\n]+)\n\s+(Condition:)?/g,
    ),
  ];
  assert.ok(lists.length >= 2);
  for (const m of lists) {
    assert.match(m[1], /elixir-mcp-outbox-\$\{AWS::AccountId\}$/);
    assert.equal(m[2], "Condition:");
  }
  // The stuck-mail count pages through the mail lane alone.
  assert.match(
    role,
    /Action: s3:ListBucket\n\s+Resource: [^\n]+\n\s+Condition:\n\s+StringLike:\n\s+s3:prefix:\n\s+- email\/\*\n(?!\s+- )/,
  );
  // Everything else is one exact key at a time.
  assert.match(
    role,
    /- timeline-discord-state\/\*\n(?:\s+#[^\n]*\n)*\s+- clan-model\/reply\/\*\n\s+- clan-discord\/reply\/\*\n\s+NumericLessThanEquals:\n\s+s3:max-keys: "1"/,
  );
});

test("the web-api deletes only sent-mail bodies from the archive", async () => {
  // 2026-11-23: deleting an account deletes its sent mail's bodies
  // (services/web-api/src/account-removal.mjs). Nothing else in the
  // archive is the web-api's to delete.
  const role = resource("WebApiRole");
  const deletes = [
    ...role.matchAll(
      /Action: s3:DeleteObject\n\s+Resource: !Sub\n\s+- \$\{Arn\}\/([^\s]+)\n\s+- Arn: !GetAtt (\w+)\.Arn/g,
    ),
  ].map((m) => `${m[2]}:${m[1]}`);
  assert.deepEqual(deletes, ["ArchiveBucket:mail/sent/*"]);
  assert.equal(role.match(/s3:DeleteObject/g)?.length, 1);
});

test("runtime database keys reach only their own group and migrate", () => {
  const groups = {
    app: ["WebApiWebRevision", "McpWebRevision"],
    collector: ["CollectorWebRevision"],
    worker: ["TimelineSyncFunction", "SchedulerFunction", "JobsFunction"],
  };
  for (const [kind, ids] of Object.entries(groups)) {
    const key = "db_" + kind + "_password";
    assert.equal(template.split(":" + key + "}}").length - 1, ids.length + 1);
    assert.ok(resource("MigrateFunction").includes(":" + key + "}}"));
    for (const id of ids) {
      const block = resource(id);
      assert.ok(block.includes("elixir_runtime_" + kind + "@"));
      assert.doesNotMatch(block, /postgres:\/\/elixir_runtime_\w+:/);
      const condition = kind[0].toUpperCase() + kind.slice(1) + "Login";
      const [url, password] = block.split("PGPASSWORD: !If");
      assert.ok(url.includes("DATABASE_URL: !If\n            - " + condition));
      assert.ok(password?.includes("- " + condition));
      assert.ok(password.includes(":" + key + "}}"));
      assert.ok(password.includes("!Ref AWS::NoValue"));
      assert.ok(block.includes(":" + key + "}}"));
      assert.ok(block.includes(":db_password}}"));
    }
  }
});
