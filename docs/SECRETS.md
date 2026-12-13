# Rotating a secret

What each secret is, where it lives, and how to change it without signing
anybody out or breaking a link already sent. No value ever enters this repo, a log, or an agent's context:
the steps that need a value are Jamie's, in the Secrets Manager console.

| Secret | Lives in | Read by | Rotation below |
| --- | --- | --- | --- |
| `session_secret` | app secret `elixir-mcp/app` | web-api, mcp (sessions); jobs (older unsubscribe links) | Session secret |
| `session_secret_previous` | app secret, only during a rotation | web-api, mcp, when `SessionSecretPreviousInSecret=true` | Session secret |
| `unsubscribe_secret` | app secret | web-api, jobs, when `UnsubscribeKeyInSecret=true` | Unsubscribe key |
| `db_password` | app secret; the RDS master password | migrate and the `Database` resource, plus functions still on the legacy login | Database password |
| `db_app_password`, `db_collector_password`, `db_worker_password` | app secret | migrate and each respective runtime group, staged with `DatabaseAccess` | Runtime database logins |
| `buttondown_api_token` | app secret | email-relay | Any other app-secret key |
| `clan_sealing_secret` | app secret | web-api, email-relay, jobs, timeline-sync (`CLAN_MODEL_SECRET`): seals Clan's stored model keys and Discord webhooks, the timeline's Discord webhooks, and the outbox requests that carry them | Clan sealing secret |
| `moderation_api_key` | its own secret `elixir-mcp/moderation` (2026-11-17); an Anthropic API key of Elixir's own, for comment checks | email-relay reads it at runtime and keeps it in memory, only when `CommentsEnabled=true` (never an environment variable) | Moderation key |
| `turnstile_secret_key` | app secret; the secret of Cloudflare Turnstile widget "Elixir sign-in" | email-relay, when `TurnstileKeyInSecret=true` | Turnstile secret key |
| `vapid_public_key`, `vapid_private_key` | their own secret `elixir-mcp/web-push` (2026-11-16) | email-relay reads the pair at runtime and keeps it in memory (a `GetSecretValue` on this one secret); the web-api gets only the public key, by a dynamic reference | Web push key pair |
| `OriginSecret` | a NoEcho stack parameter | CloudFront sends it; web-api, mcp and collector require it | Origin secret |

**CloudFormation reads a secret only when the resource holding the
reference changes.** Editing a value in Secrets Manager changes nothing
live until a deploy updates the function. `--param=SecretEpoch=<date>`
changes an environment variable on all eight functions that hold a
reference, so every reference is read again.

**CloudFormation also re-reads the previous template's references on a
rollback.** Remove a key from the app secret only after a deploy that no
longer references it has succeeded.

Every deploy below runs from an up-to-date, green `main`:
`AWS_PROFILE=cloud-engineer node infra/scripts/deploy.mjs --skip-web ...`.

## Unsubscribe key (once)

Unsubscribe links were signed with the session secret, so rotating it
broke every link already sent. A link signed with its own key carries the
key id `u1.`, and a link with no key id is checked against the session
secrets.

1. Jamie, in the console: `elixir-mcp/app`, Retrieve secret value, Edit.
   Add the key `unsubscribe_secret` with a new value (`openssl rand -hex 32`).
2. Deploy with `--param=UnsubscribeKeyInSecret=true`.
3. Check: the next mail's unsubscribe link starts `t=u1.`, and an older
   link still opens its page.

Do this before the first session rotation. The links sent before it stay
tied to the session secret until that secret's previous value is dropped.

## Turnstile secret key (once)

The email relay verifies each sign-in email's Turnstile token with
Cloudflare (docs/EMAIL.md). Until it holds the widget's secret, every
check is recorded as `unconfigured` and the mail is sent.

1. Jamie, in the Cloudflare dashboard: Turnstile, widget "Elixir
   sign-in" (sitekey `0x4AAAAAAFW0ZICrZblLsqht`), Settings: copy the
   secret key.
2. Jamie, in the AWS console (us-east-1): Secrets Manager,
   `elixir-mcp/app`, Retrieve secret value, Edit. Add the key
   `turnstile_secret_key` with that value, Save.
3. Deploy with `--param=TurnstileKeyInSecret=true`.
4. Check: the relay's next `turnstile_checked` line has a `result` other
   than `unconfigured` (docs/OPERATIONS.md).

To rotate it, rotate the secret in Cloudflare, put the new value in the
same key, and deploy with `--param=SecretEpoch=<YYYY-MM-DD>`. Checks made
between the two fail as `error` (Cloudflare refuses the old secret), and
`error` never refuses a mail.

## Discord client secret (once)

Linking and signing in with Discord (#531) stay off until the stack
knows the Discord application. Only the relay holds its secret: it
alone can reach Discord.

1. Jamie, at discord.com/developers/applications: New Application,
   named "Elixir". Under OAuth2, add the redirect
   `https://elixir.poapkings.com/api/auth/discord/callback`, then copy
   the Client ID and Reset Secret to copy the client secret.
2. Jamie, in the AWS console (us-east-1): Secrets Manager,
   `elixir-mcp/app`, Retrieve secret value, Edit. Add the key
   `discord_client_secret` with that value, Save.
3. Deploy with `--param=DiscordClientId=<the client id>
   --param=DiscordSecretInSecret=true` (the id is public).
4. Check: `/api/me` says `features.discord_login: true`, and Profile
   offers Connect Discord.

To rotate it, reset the secret in Discord, put the new value in the
same key, and deploy with `--param=SecretEpoch=<YYYY-MM-DD>`. Round
trips between the two answer `?discord=failed`.

## Session secret

Tokens are signed with `SESSION_SECRET` and verified against it and
`SESSION_SECRET_PREVIOUS`. The database session row stays the sign-out
authority throughout.

1. Jamie, in the console: `elixir-mcp/app`, Edit. Add
   `session_secret_previous` with the current `session_secret` value,
   then set `session_secret` to a new value (`openssl rand -hex 32`).
2. Deploy with `--param=SessionSecretPreviousInSecret=true --param=SecretEpoch=<YYYY-MM-DD>`.
3. Check: a browser that was signed in before step 1 is still signed in,
   and signing in again works.
4. Later, drop the previous value. After a leak, drop it at once. After a
   routine rotation, drop it after 90 days, the token cap: a token signed
   with the old value is refused from then on. Deploy with
   `--param=SessionSecretPreviousInSecret=false`. Only after that deploy
   succeeds, remove `session_secret_previous` in the console.

`packages/auth/test/auth.test.mjs` rehearses the whole sequence against
a scratch database ("a session-secret rotation signs nobody out").

## Origin secret

The deploy owns this value; nobody types it.

1. Deploy with `--rotate-origin-secret`. The deploy reads the current value
   from the deployed web door, mints a new one, and sets both
   `OriginSecret` and `OriginSecretPrevious`. The template makes
   CloudFront wait for all three doors (web-api, mcp, collector), so they accept the new value
   before any edge sends it. The edges that still send the old value are
   served while the distribution deploys.
2. Once that deploy has finished, deploy with `--param=OriginSecretPrevious=`
   (empty). Until you do, the next `--rotate-origin-secret` refuses to run.

## Runtime database logins

1. Jamie adds three distinct randomly generated passwords of at least 40 printable ASCII characters without spaces to the app secret in the console, one for each key in the table above. Keep the master key. Punctuation is fine. The runtime functions receive their passwords separately through `PGPASSWORD`. Existing 64-character random hex strings work too.
2. Deploy with `--param=DatabaseAccess=prepare`. This installs the keys on migrate. Traffic stays on the existing login. The next platform deploy runs the migration hook with these keys.
3. Deploy with `--param=DatabaseAccess=collector`. Look for `runtimeReady` in the migration result. All three logins are verified on fresh connections before the stack changes. Check the collector status, successful lease and submit activity and normal queue depth from existing traffic.
4. Deploy with `--param=DatabaseAccess=app --acceptance`. Check the signed-in pages, MCP and error logs. Then deploy with `--param=DatabaseAccess=isolated` and check the scheduler, jobs and Timeline sync. At this stage only migrate uses the owner login. Keep the keys for rollback.
5. If runtime permissions fail, deploy the previous stage and fix the allowlists in `services/migrate/src/runtime-access.mjs` before trying again. The runner reapplies grants under the migration lock on each platform deploy. Add new tables there in the same change as their migration.

If preparation reports invalid keys, no traffic switches. Correct the keys, deploy with `--param=DatabaseAccess=legacy` to clear the stale preparation, then repeat steps 2–4. The runner checks the previous environment before the stack update.

For rotation, first deploy `--param=DatabaseAccess=legacy` and wait for traffic to move. Jamie replaces the three runtime keys. Repeat steps 2–4. Never edit the live keys between preparation and switching traffic.

## Database password

RDS has one master password, so for a few minutes the functions and the
database disagree. Choose a quiet hour.

1. Jamie, in the console: `elixir-mcp/app`, Edit. Set `db_password` to a
   new URL-safe value (`openssl rand -hex 24`). Nothing changes live yet.
2. Deploy with `--param=SecretEpoch=<YYYY-MM-DD>`. The deploy's migration
   step still runs on the old password, which is still the database's.
   The stack update then re-reads `db_password` into migrate and any functions
   still on the legacy login. Until step 3 those functions cannot connect.
   In the isolated stage public smoke can stay green while migrate is offline.
3. Jamie, in the RDS console: `elixir-mcp-enc`, Modify, set the master
   password to the same new value, Apply immediately. The instance does
   not reboot.
4. Check the owner connection with the read-only
   `AWS_PROFILE=cloud-engineer npm run op -- '{"visibility_check":true}'`.
   Also run `AWS_PROFILE=cloud-engineer node infra/scripts/smoke.mjs` to check the public services.

The `Database` resource keeps its reference to `db_password`.
CloudFormation re-reads its `MasterUserPassword` only when that resource
itself changes. By then step 3 has already set the database to the same
value.

## Clan sealing secret

Not rotated. It seals the model keys Clan stores, so a new value would
leave every sealed key unreadable. Its value moves between secrets
unchanged, and the derivation (HKDF salt `elixir-clan`, per-purpose info)
and AAD must not change with code or storage moves; a new value waits for
a reviewed rotation that re-seals every stored key.

It was the `session_secret` key of `elixir-clan/app`, the old standalone
Clan app's secret, until it moved into the app secret as
`clan_sealing_secret` (2026-10-08). Delete `elixir-clan/app` only after a
deploy that reads `clan_sealing_secret` has succeeded.

## Moderation key (once)

Comments are checked by Claude on a key of Elixir's own, never a clan's
(`docs/notes/2026-11-16-comments.md`). It lives in its own secret,
`elixir-mcp/moderation` (us-east-1), a JSON string
`{"moderation_api_key": "<key>"}`, never in the app secret and never in an
environment variable (`docs/notes/2026-11-17-moderation-secret.md`). Only
the email relay reads it: one `GetSecretValue` on first use, kept in
memory, never logged. The web API never holds it. While the secret is
missing, unreadable or malformed, every check answers `moderation_off`,
nothing posts, and the relay logs `moderation_key_unavailable` with the
cause once.

1. Jamie, in the Anthropic Console: make an API key for Elixir comment
   checks (a workspace spend limit of its own is a good second cap).
2. Jamie, in the AWS console (us-east-1): Secrets Manager,
   `elixir-mcp/moderation`, Retrieve secret value, Edit. Set
   `moderation_api_key` to that value, Save.
3. Deploy with `--param=CommentsEnabled=true` (and
   `--param=CommentsMonthlyCapUsd=<dollars>` for a cap other than 10).
   That names the secret to the relay and grants its role
   `secretsmanager:GetSecretValue` on that one secret.
4. Check: Admin, Comments shows checks this month with verdicts other
   than `error`.

To rotate it, put the new value in the same key of `elixir-mcp/moderation`
and wait: the relay reads the key again an hour after it last read it,
and within five minutes of Anthropic refusing the old one as
unauthenticated, so revoke the old key once the new one is saved. To pick
it up at once, redeploy with `--param=SecretEpoch=<YYYY-MM-DD>`, which
replaces the relay's containers. A failed read is tried again after five
minutes, so a fixed secret also turns checks back on without a deploy.

To turn comments off, deploy with `--param=CommentsEnabled=false`: the
relay is no longer told the secret's name and its role loses the read.
Leave the secret in place; delete it only after that deploy has
succeeded.

## Web push key pair

The VAPID pair web push signs with (2026-11-16): `elixir-mcp/web-push`, a
JSON string with `vapid_public_key` (an uncompressed P-256 point, 65
bytes, base64url) and `vapid_private_key` (32 bytes, base64url). It was
made on the host and written without being shown. The private key is
never an environment variable: the email relay reads the secret when it
first sends and keeps the pair in memory, and refuses to send if the two
halves do not match. The web-api's `VAPID_PUBLIC_KEY` is a dynamic
reference to the public half, read at deploy.

Changing the pair turns off every device that subscribed under the old
public key: browsers refuse a push signed by another key, and each
device's next tap of **Turn on notifications** subscribes again. So a
rotation is for a leak only: write the new pair in the console, then
deploy with `--param=SecretEpoch=<YYYY-MM-DD>` so the web-api reads the
new public key; the relay picks the pair up as its containers recycle.
`--param=WebPush=off` stops every push without touching the secret.

## Any other app-secret key

Edit the key in the console, then deploy with
`--param=SecretEpoch=<YYYY-MM-DD>`.

## The database's certificate

Every `DATABASE_URL` says `sslmode=verify-full`. Each database function's
package carries the us-east-1 RDS root CAs
(`infra/certificates/rds-us-east-1-bundle.pem`, loaded through
`NODE_EXTRA_CA_CERTS`). The bundle holds the roots only: the server sends
its intermediate, and RDS asks that no intermediate be pinned. The bundle
covers `rds-ca-rsa2048-g1` (the instance's CA) and the rsa4096 and ecc384
roots, which all expire in 2061 or later. A move to another CA needs no
code change unless that CA is a new one outside this bundle.
