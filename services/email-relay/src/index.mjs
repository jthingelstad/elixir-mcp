import { createModelWorker } from "@elixir-mcp/clan/model-bridge.mjs";
import { modelStorage } from "@elixir-mcp/clan/model-storage.mjs";
import { createAnthropicClient } from "@elixir-mcp/clan/anthropic.mjs";
import { createDiscordWorker } from "@elixir-mcp/clan/discord-bridge.mjs";
import { createDiscordWebhook } from "@elixir-mcp/clan/discord-webhook.mjs";
import { createBox } from "@elixir-mcp/clan/sealed.mjs";
import {
  createDiscordLoginWorker,
  DISCORD_LOGIN_PURPOSE,
} from "@elixir-mcp/auth/discord";
import { createTimelineDiscordWorker } from "@elixir-mcp/syndication/relay";
import {
  clanActivitySeal,
  webhookSeal,
  CLAN_ACTIVITY_PURPOSE,
  WEBHOOK_PURPOSE,
} from "@elixir-mcp/syndication/seal";
import { isClanDiscordKind } from "@elixir-mcp/contracts";
import { timelineDiscordStore } from "@elixir-mcp/syndication/store";
/** Lambda entrypoint: the non-VPC relay — sends mail over SES from the
 *  outbox, enrolls opted-in sign-ins with Buttondown, and makes the
 *  clan model's calls, Clan's Discord posts and the timeline's Discord
 *  posts the VPC cannot. */

import { createHash } from "node:crypto";
import { isIP } from "node:net";
import {
  S3Client,
  GetObjectCommand,
  DeleteObjectCommand,
  PutObjectCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { SQSClient, ChangeMessageVisibilityCommand } from "@aws-sdk/client-sqs";
import { upgradeDeliveryStore } from "./upgrade-delivery.mjs";
import { makeSesSender, makeSuppressionCheck } from "./ses.mjs";
import { makeHandler, queueUrlOf } from "./handler.mjs";
import { makeTurnstileCheck, turnstileVerdictStore } from "./turnstile.mjs";
import {
  createWebPushWorker,
  pushObjectReader,
  pushReceiptKey,
  vapidFromSecret,
} from "./web-push.mjs";
import { moderationKeyFromSecret } from "./moderation-key.mjs";

/** Buttondown answers 400 for both "you already have this address" and
 *  "this request is wrong". Treating the whole status as success (as we
 *  did) made a validation error or a schema change look like a healthy
 *  enrollment, and nothing anywhere would say otherwise. Read the code:
 *  an existing address is the benign one, everything else throws so it
 *  lands in the log. Unrecognised shapes throw too — a mystery 400 is
 *  worth a log line, and enrollment is best-effort either way. */
const BUTTONDOWN_EXISTS_CODES = new Set([
  "email_already_exists",
  "subscriber_already_exists",
  "duplicate",
]);

async function buttondownExists(res) {
  let body;
  try {
    body = await res.json();
  } catch {
    return false;
  }
  const code = String(body?.code ?? "");
  if (BUTTONDOWN_EXISTS_CODES.has(code)) return true;
  // Buttondown has moved this wording before; the code is the contract
  // and this is only a backstop for a renamed one.
  return /already\s+(exists|subscribed)/i.test(`${code} ${body?.detail ?? ""}`);
}

/** Buttondown enrollment (Jamie, 2026-09-05 — Drop's mailing-list
 *  model, written fresh with services/api/src/buttondown.ts open):
 *  idempotent POST. An EXISTING address — including an unsubscribed one
 *  — is left untouched, so an unsubscribe is never overridden. Only a
 *  login whose account opted in ever reaches here (issue #27).
 *  Newsletter selection rides the token (set BUTTONDOWN_NEWSLETTER_ID
 *  only for a multi-newsletter key). */
export function makeButtondownEnroller({
  token,
  newsletterId = null,
  fetchImpl = fetch,
}) {
  if (!token) return null;
  return async (email, ipAddress = null) => {
    const idem = createHash("sha256").update(email.toLowerCase()).digest("hex");
    const res = await fetchImpl("https://api.buttondown.com/v1/subscribers", {
      method: "POST",
      headers: {
        Authorization: `Token ${token}`,
        "Content-Type": "application/json",
        "User-Agent": "elixir-mcp-relay",
        "X-Idempotency-Key": `elixir-mcp-login-${idem}`,
        ...(newsletterId ? { "Buttondown-Context": newsletterId } : {}),
      },
      body: JSON.stringify({
        email_address: email,
        ...(typeof ipAddress === "string" && isIP(ipAddress)
          ? { ip_address: ipAddress }
          : {}),
        type: "regular",
        metadata: { source: "elixir-mcp-login" },
      }),
      signal: AbortSignal.timeout(3_000),
    });
    if (res.ok) return;
    if (res.status === 400 && (await buttondownExists(res))) return;
    throw new Error(`buttondown ${res.status}`);
  };
}

/** Removing one address from the list (2026-11-23), for a deleted
 *  account: `DELETE /v1/subscribers/{email}`. Gone already (404) is
 *  done, as is any 2xx; anything else throws `buttondown <status>` for
 *  the relay's line, which never names the address. */
export function makeButtondownRemover({
  token,
  newsletterId = null,
  fetchImpl = fetch,
}) {
  if (!token) return null;
  return async (email) => {
    const res = await fetchImpl(
      `https://api.buttondown.com/v1/subscribers/${encodeURIComponent(email)}`,
      {
        method: "DELETE",
        headers: {
          Authorization: `Token ${token}`,
          "User-Agent": "elixir-mcp-relay",
          ...(newsletterId ? { "Buttondown-Context": newsletterId } : {}),
        },
        signal: AbortSignal.timeout(3_000),
      },
    );
    if (res.ok || res.status === 404) return;
    throw new Error(`buttondown ${res.status}`);
  };
}

const s3 = new S3Client({});
const sqs = new SQSClient({});

const modelWorker =
  process.env.CLAN_MODEL_SECRET && process.env.OUTBOX_BUCKET
    ? createModelWorker({
        secret: process.env.CLAN_MODEL_SECRET,
        storage: modelStorage(process.env.OUTBOX_BUCKET, s3),
        provider: createAnthropicClient(),
        // Comments' check: Elixir's own key, read from its own secret at
        // runtime and kept in memory (2026-11-17), never an environment
        // variable. The stack names the secret only while CommentsEnabled
        // is true; no secret named, every check answers moderation_off.
        moderationKey: process.env.MODERATION_SECRET_ID
          ? moderationKeyFromSecret(async () => {
              const { SecretsManagerClient, GetSecretValueCommand } =
                await import("@aws-sdk/client-secrets-manager");
              const out = await new SecretsManagerClient({}).send(
                new GetSecretValueCommand({
                  SecretId: process.env.MODERATION_SECRET_ID,
                }),
              );
              return out.SecretString;
            })
          : null,
      })
    : null;

const discordWorker =
  process.env.CLAN_MODEL_SECRET && process.env.OUTBOX_BUCKET
    ? createDiscordWorker({
        secret: process.env.CLAN_MODEL_SECRET,
        storage: modelStorage(process.env.OUTBOX_BUCKET, s3),
        discord: createDiscordWebhook(),
      })
    : null;

// The timeline's Discord posts (2026-10-10), and a clan's activity in
// its own channel: the webhook arrives sealed under the same secret for
// each use only, and is opened only here.
const timelineSeal = process.env.CLAN_MODEL_SECRET
  ? webhookSeal(createBox(process.env.CLAN_MODEL_SECRET, WEBHOOK_PURPOSE))
  : null;
const clanSeal = process.env.CLAN_MODEL_SECRET
  ? clanActivitySeal(
      createBox(process.env.CLAN_MODEL_SECRET, CLAN_ACTIVITY_PURPOSE),
    )
  : null;
const timelineDiscordRecords =
  process.env.CLAN_MODEL_SECRET && process.env.OUTBOX_BUCKET
    ? timelineDiscordStore(process.env.OUTBOX_BUCKET, s3)
    : null;
const timelineDiscordWorker = timelineDiscordRecords
  ? createTimelineDiscordWorker({
      discord: createDiscordWebhook({
        userAgent: "Elixir (https://elixir.poapkings.com, 1)",
      }),
      store: timelineDiscordRecords,
      open: (sealed, id, kind) =>
        (isClanDiscordKind(kind) ? clanSeal : timelineSeal).open(sealed, id),
      // What Discord answered, for the quality ledger (0222).
      receipt: (body) => timelineDiscordRecords.receipt(body),
    })
  : null;

// Linking and signing in with Discord (#531): the code the web API
// sealed, traded here for who the user is; the token is revoked at once.
const discordLoginWorker =
  process.env.CLAN_MODEL_SECRET &&
  process.env.OUTBOX_BUCKET &&
  process.env.DISCORD_CLIENT_ID &&
  process.env.DISCORD_CLIENT_SECRET
    ? createDiscordLoginWorker({
        box: createBox(process.env.CLAN_MODEL_SECRET, DISCORD_LOGIN_PURPOSE),
        storage: modelStorage(process.env.OUTBOX_BUCKET, s3),
        clientId: process.env.DISCORD_CLIENT_ID,
        clientSecret: process.env.DISCORD_CLIENT_SECRET,
      })
    : null;

// Web push (2026-11-16): the VAPID pair is read from its own secret at
// runtime and kept in memory (never an environment variable). WEB_PUSH
// off, or no secret named, drops every notice unsent.
const webPushWorker = process.env.OUTBOX_BUCKET
  ? createWebPushWorker({
      enabled:
        process.env.WEB_PUSH === "on" &&
        Boolean(process.env.WEB_PUSH_SECRET_ID),
      signer: vapidFromSecret(async () => {
        const { SecretsManagerClient, GetSecretValueCommand } =
          await import("@aws-sdk/client-secrets-manager");
        const out = await new SecretsManagerClient({}).send(
          new GetSecretValueCommand({
            SecretId: process.env.WEB_PUSH_SECRET_ID,
          }),
        );
        return out.SecretString;
      }),
      subject: "https://elixir.poapkings.com",
      readObject: pushObjectReader({
        bucket: process.env.OUTBOX_BUCKET,
        get: async (key) => {
          const out = await s3.send(
            new GetObjectCommand({
              Bucket: process.env.OUTBOX_BUCKET,
              Key: key,
            }),
          );
          return await out.Body.transformToString();
        },
        list: (key) =>
          s3.send(
            new ListObjectsV2Command({
              Bucket: process.env.OUTBOX_BUCKET,
              Prefix: key,
              MaxKeys: 1,
            }),
          ),
      }),
      deleteObject: ({ bucket, key }) =>
        s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })),
      receipt: (body) =>
        s3.send(
          new PutObjectCommand({
            Bucket: process.env.OUTBOX_BUCKET,
            Key: pushReceiptKey(),
            ContentType: "application/json",
            Body: JSON.stringify(body),
          }),
        ),
    })
  : null;

export const handler = makeHandler({
  webPushObject: webPushWorker,
  timelineDiscordObject: timelineDiscordWorker,
  discordLoginObject: discordLoginWorker
    ? async ({ bucket, key }) => {
        if (bucket !== process.env.OUTBOX_BUCKET)
          throw new Error("unsupported discord login bucket");
        await discordLoginWorker(key);
      }
    : null,
  // A Discord lane's record held back until Discord's limit resets.
  defer: async (record, seconds) => {
    const QueueUrl = queueUrlOf(record.eventSourceARN);
    if (!QueueUrl) throw new Error("unknown queue");
    await sqs.send(
      new ChangeMessageVisibilityCommand({
        QueueUrl,
        ReceiptHandle: record.receiptHandle,
        VisibilityTimeout: seconds,
      }),
    );
  },
  discordMaxReceives: Number(process.env.DISCORD_MAX_RECEIVES) || 5,
  discordObject: discordWorker
    ? async ({ bucket, key }) => {
        if (bucket !== process.env.OUTBOX_BUCKET)
          throw new Error("unsupported private discord bucket");
        await discordWorker(key);
      }
    : null,
  upgradeDelivery: upgradeDeliveryStore(process.env.OUTBOX_BUCKET, s3),
  feedbackDelivery: upgradeDeliveryStore(
    process.env.OUTBOX_BUCKET,
    s3,
    "feedback-answer",
  ),
  modelObject: modelWorker
    ? async ({ bucket, key }) => {
        if (bucket !== process.env.OUTBOX_BUCKET)
          throw new Error("unsupported private model bucket");
        await modelWorker(key);
      }
    : null,
  send: makeSesSender({
    fromEmail: process.env.FROM_EMAIL ?? "elixir@poapkings.com",
    configurationSet: process.env.SES_CONFIGURATION_SET ?? "elixir-mcp",
  }),
  suppressed: makeSuppressionCheck(),
  readObject: async ({ bucket, key }) => {
    try {
      const out = await s3.send(
        new GetObjectCommand({ Bucket: bucket, Key: key }),
      );
      return await out.Body.transformToString();
    } catch (err) {
      if (err?.name === "NoSuchKey") return null;
      throw err;
    }
  },
  deleteObject: ({ bucket, key }) =>
    s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })),
  // Sign-in mail's Turnstile check. Without the secret (TurnstileKeyInSecret
  // false) every check is "unconfigured" and the mail goes.
  turnstile: makeTurnstileCheck({
    secret: process.env.TURNSTILE_SECRET_KEY || null,
    store: process.env.OUTBOX_BUCKET
      ? turnstileVerdictStore(process.env.OUTBOX_BUCKET, s3)
      : null,
  }),
  enroll: makeButtondownEnroller({
    token: process.env.BUTTONDOWN_API_TOKEN,
    newsletterId: process.env.BUTTONDOWN_NEWSLETTER_ID || null,
  }),
  unenroll: makeButtondownRemover({
    token: process.env.BUTTONDOWN_API_TOKEN,
    newsletterId: process.env.BUTTONDOWN_NEWSLETTER_ID || null,
  }),
});
