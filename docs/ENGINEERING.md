# Engineering invariants

The rules that constrain how Elixir is built. What the service *does* is on
the site (`apps/site/src/docs/`, <https://elixir.poapkings.com/docs>);
writing product behaviour here makes a second copy that drifts. What stands
as a decision is `docs/DECISIONS.md`. This file is build invariants only.

---

## The rate budget is a ToS position, not an optimisation

**One conservative global budget, regardless of how many collectors exist.**
The fleet is redundancy (a collector dying, an IP soft-blocked), never quota
multiplication, and collectors never pool. Budget state is a Postgres row
settled each scheduler tick, not process memory, because a Lambda that
ticks every few minutes (`SchedulerTickMinutes`, 5 by default) has nowhere
to keep it.

**Every minted fetch is charged, once.** The tick charges the bucket for
the rows it actually inserted (a subject already queued is not charged
twice) and plans against `min(tokens, capacity - queued bulk)` of the bulk
share, so work queued through a fleet outage cannot stack past what the
bucket allows. The plan is sized from an unlocked read, so the tick then
takes its tokens in one floored statement (`grantBulk` in
`packages/ledger/src/plan.mjs`: `least(asked, floor(tokens x bulk
share))` of the row as it stands, under `for update`) and enqueues only
what was granted: a live mint during planning shrinks the plan, and the
bucket never goes below zero (#448). Every new live row (the live lane, a card first seen in a
deck) takes one token atomically
(`takeLiveToken` in `packages/ledger/src/ledger.mjs`); with none left it
queues nothing, charges nothing (not even the account's live quota) and
answers at the next tick. `budget_charge` records the charges by hour and
lane, and the public status reports them as `charged_24h`. The status
headline is fetches in 24 hours against the bulk share of a day,
rate x 86,400 x (1 - live_reserve).

Only collectors call the Clash Royale API at runtime. The key lives solely
on allowlisted operator machines: never in CI, a Lambda or a browser.

**403 is also what rate-limit overage looks like.** This is the CR API's
most surprising documented behaviour and it is encoded, not assumed.
Consecutive 403s open a per-collector breaker and drain it.

## What gets recorded

- **Recording follows a follow.** `packages/claims` decides who is recorded
  and why: a person's players and the players and clans they follow, in
  one set of slots per person. Nothing is recorded
  for its own sake.
- **A clan nobody follows keeps only its followed players.** A roster poll of
  such a clan writes membership, role and roster rows only for the followed
  players on it, plus the clan's name, and no clan day row
  (`rosterRecords` in `packages/ingest/src/roster.mjs`). A retained battle
  keeps every participant, so a later-followed opponent's history is whole.
- **Retired endpoints are refused at every boundary.** Board and other
  retired recording endpoints are listed in
  `packages/contracts/src/recording-policy.ts` (`RETIRED_RECORDING_ENDPOINTS`)
  and refused by the plan, the lease, the collector door and ingest.
- **Admission holds a shared advisory lock.** A bulk submission with a
  server-stamped job id holds the ledger's shared session advisory lock
  through error receipts, archive writes and projection, released in
  `finally` (`packages/ingest/src/pipeline.mjs`). Anything that changes
  recording authority takes the matching exclusive lock, and a waiting
  submission rechecks authority after acquiring it. Historical replay
  without a job id keeps its own authority.

## The database only moves forward

- Ordered SQL in `db/migrations/NNNN_name.sql`, applied by the **migrate
  Lambda only**, at deploy. Never at handler start. Never by hand.
  Concurrent Lambdas racing migrations is a self-inflicted outage.
- **Expand and contract.** Additive first: nullable columns, new tables, an
  index in its own migration once its column is filled (a plain `create
  index`: every migration runs in a transaction, which refuses
  `CONCURRENTLY`). Drops and renames land only once no deployed code reads
  the old shape.
- **A migration never rewrites a large table.** The migrate Lambda has
  300 s, a migration is one transaction, and `ALTER TABLE` holds an ACCESS
  EXCLUSIVE lock to its end; an orphaned backend keeps that lock until
  every connection queues behind it. The shape: the migration adds the
  nullable column (no default that rewrites); a keyset-batched migrate op
  fills it in short transactions; index builds follow in their own
  migration. More than a few seconds of lock is an op.
  `services/migrate/test/migration-rules.test.mjs` enforces it: `NOT VALID`,
  `VALIDATE` and `SET NOT NULL` never share a file; no column type changes
  in place, no primary-key re-key, no stored generated column added to an
  existing table; a migration that locks a table it did not create sets
  `lock_timeout` first. `migration-lock.test.mjs` pins every shipped file's
  sha256 (`db/migrations.sha256`), so an edit fails verify, not the deploy.
- **A backfill that does not vacuum is not finished.** A hot backfill
  or a VACUUM FULL leaves the visibility map empty (`relallvisible = 0`)
  and every index-only scan falls back to the heap; autovacuum looks away,
  because pruned updates leave no dead tuples and a VACUUM FULL is not a
  vacuum to the insert trigger. So the write vacuums what it touched:
  a migration that bulk-writes or rewrites a table names it in
  `-- vacuum after: <table>, ...` and the ladder runs VACUUM (ANALYZE)
  on it after the last commit, inside the Lambda's time
  (`services/migrate/src/vacuum-after.mjs`, enforced from 0263 by
  `vacuum-after.test.mjs`); `{rewrite_table}` and `{read_facts_backfill}`
  vacuum their tables when they finish; any other backfill ends with the
  `{vacuum}` op. The deploy reads `{visibility_check}` after smoke and
  warns, naming the `{vacuum}` to run, for any table still behind. Never
  run a backfill and a deploy together: migrate has reserved concurrency
  1, so the deploy's migration step gets a 429 and the deploy stops.
- **Live diagnostics only through migrate ops.** No psql path reaches the
  private database; the ops (`{explain_*}`, `{vacuum}`, the census ops) are
  the read path, and an EXPLAIN runs the exact SQL the tool serves. Only
  `{}` migrates; an unknown op key is refused. The catalogue is the `ops`
  skill.
- **The fingerprint test** applies the whole ladder to a fresh scratch
  database and compares its schema with the committed
  `db/schema.fingerprint`. Re-pin it from a fresh scratch database, never a
  dev one.

## The canonical record and the archive

- **Canonical tables are lossless for what Elixir retains.** Battles,
  snapshots and the read facts are the system of record and never need a
  rebuild. Receipts are an operational log kept 28 days: a reader that needs a read older than
  that reads the fact kept for it
  (`admitted_read_day`, `battlelog_read_gap`; 0259,
  `packages/record/src/read-facts.mjs`), and
  `services/jobs/test/receipt-readers.test.mjs` pins every receipt reader
  with how far back it looks; projections rebuild from the S3 payload archive. History leaves
  only through a reviewed, Jamie-approved manifest run as bounded migrate
  ops, which also deletes the selected archive object versions (a delete
  marker is not deletion).
- **Retention is one declared list, run daily.** Jamie, 2026-11-13: a
  year for what Elixir records, 28 days for operational logs
  (DECISIONS.md). `packages/record/src/retention.mjs` names every table
  once: `TRIMMED` (table, time column, window, and any rows that stay
  whatever their age), `OWN_TRIMS` (a shorter sweep elsewhere),
  `CHILDREN` (going with a trimmed parent) or `KEPT` (current state,
  with its reason); `services/jobs/test/retention.test.mjs` fails on a
  table in none of them, so a new table states its window in the same
  change. The jobs Lambda runs `{retention_trim}` at 04:40Z: batches of
  2,000 rows (200 battles), each its own transaction under a 20 s
  statement and 5 s lock timeout, at most 50 batches a table, 300 a run
  and 120 s, so it never holds the jobs function long; what is left goes
  the next day. Each batch selects through the time column's index where
  there is one, and a child goes before its parent (a battle's events,
  rounds and participants, then the battle; a war week's rows, then the
  week). Decks are canonical identity and stay. An entry marked `held` is
  declared and counted but not run, and its reason names the reader that
  still needs older rows. `{retention_dry_run}` (migrate) counts what the
  trim would take today. This age trim is the rule's mechanism; any other
  removal of history still goes through the manifest above.
- **The archive is write-once and content-addressed:** `payloads/` objects
  are written with `If-None-Match: *` (`packages/ingest/src/handler.mjs`)
  in a versioned bucket with `DeletionPolicy: Retain`. They expire a year
  after they are archived (`payloads-to-ia` and `payloads-purge-expired`
  in `infra/template.yaml`), so a rebuild from the archive reaches back a
  year. An unchanged payload is not rewritten, so its object goes a year
  after it was first archived even if the same content is still fetched.
- **Tools never read `api_payload`.** Its JSON column is a cache for a
  reader waiting on that exact payload (`live_fetch`, on the live lane,
  within seconds), and only live-lane payloads carry it. `live_fetch`'s
  own fetch-only results (`job.record = false`, 0209) skip the record
  altogether: they wait in `live_fetch_result` (an hour at most) with no
  receipt, payload row, archive object, projection or freshness. Every
  product-facing datum has a projection: the card catalog is `card`, a
  player's collection is `player_card`.
- **Cards played ride the row that owns them (0255, 0256).** 0091 made
  per-card rows to traverse cards across the corpus; Jamie, 2026-11-13:
  "All of that has come off the table, so we really need to refactor the
  database for the current vision for Elixir", and "the same way that
  you own the code base, you own the database". 0256 dropped those
  tables. `battle_participant` carries `cards`, `card_forms`,
  `card_levels` and `card_stars`, parallel and indexed by slot (a slot
  with no card is a NULL element; `'{}'` is a tower troop alone; NULL is
  a duel or no deck), with the tower troop in `tower_troop_id`,
  `tower_form`, `tower_level` and `tower_star`; a duel's rounds carry the
  same arrays plus `cards_used` on `battle_participant_round`; `deck`
  carries `card_ids` and `card_forms` in canonical (card_id, form) order.
  Every field the API sends for a card lands there, so the canonical
  tables stay lossless. Ingest builds the arrays from the payload
  (`participantArrays`, `roundArrays` and the deck identity in
  `packages/ingest/src/deck-cards.mjs`) and writes them in the statement
  that writes the row, so a participant has one row version, not a
  second for its cards; a re-ingest fills an array still NULL and never
  rewrites one already set. Every reader reads the arrays:
  `playedCardsSql`, `gameCardsSql` and `holdsCardsSql` in
  `packages/tools/src/tools/shared.mjs` unnest them with the slot as the
  ordinality, and a deck's cards are `deck.card_ids` with its forms.
  Reads are scoped to one player, clan, battle or deck, so no index over
  an array's elements exists or is needed. Tests that seed a battle by
  hand write the arrays through `packages/tools/test/deck-rows.mjs`. A
  card seen before the daily catalog poll gets a stub `card` row
  (`catalog_seen_at` null) and queues a live catalog fetch; ingest never
  waits on catalog integrity. No index leads with
  `battle_participant.deck_hash` since 0256 (no reader filtered on it
  alone): a future purge that deletes `deck` rows adds one first, or each
  delete scans `battle_participant` for the foreign key.

## One client is one connection, so one query at a time

Every HTTP request exclusively leases a `pg.Client` from its process-local
pool (`packages/http`); Event Functions open a client. Each is a single
connection, and pg serializes
whatever you send it. `Promise.all([db.query(a), db.query(b)])` buys no
parallelism, only a `DeprecationWarning` per overlap (an error in pg 9).
**Await database queries one at a time.**
`services/mcp/test/pg-usage.test.mjs` fails on a `Promise.all` that wraps
`db.query`. Concurrent database work needs a second connection, which is a
capacity decision about a `db.t4g.micro`, not something to reach for
inside a request. Non-database work (S3 calls) still parallelises.

## Read budgets

- Each Lambda's `statement_timeout` is set through `PGOPTIONS` in
  `infra/template.yaml`, a ceiling just under that function's Lambda kill.
- The jobs Lambda opens every connection through
  `services/jobs/src/db.mjs` and runs every op through its `runJob`:
  a 10 s connect timeout, keepalive, the op's own `statement_timeout`
  with a client `query_timeout` 5 s past it, and a run deadline of at
  most 600 s. A lost connection, an unanswered query or the deadline
  fails the run with `jobs_db_aborted` and destroys its connections, so
  a stuck run never holds the function's one reserved slot (#814).
  `services/jobs/test/jobs-db.test.mjs` fails on a bare `pg.Client`
  there.
- A read-only tool waits at most 5 s for a lock and answers
  `query_timeout` with a request id when its deadline passes, on every door
  (MCP, the app's tool bridge `POST /api/me/tool`)
  (`packages/tools/src/invoker.mjs`). Writes never
  race a deadline.
- An MCP result over `MCP_RESULT_MAX_CHARS`
  (`packages/tools/src/result-text.mjs`) is `result_too_large`, with its
  price, never a silent clip.

## The tool contract has clients that never update

- `packages/contracts` is the single source of truth for tool schemas, the
  error enum, `deck_hash` and the `meta` envelope. **MCP has no version
  number** (2026-11-23). Clients reason from the current declaration,
  schema and notes; an absent field means no claim. A change that breaks a
  caller is Jamie's call, asked up front and stated in the pull request.
- **The JSON API is versioned separately, on ordinary semver.** It is
  Sign in with Elixir's `GET /api/v1/me` alone (5.0.0) and mirrors no
  tool, so an MCP change never moves it; a removed or renamed field of
  `/me` is a major of `integration-api.openapi.json`'s `info.version`
  (`services/web-api/test/sign-in-api-contract.test.mjs` pins the path set
  and shape). The path stays `/api/v1`: it is also the OAuth audience.
- **Clients cache `tools/list` forever.** `serverInfo.version` is the
  tool fingerprint, `tools.<12 hex>`: a hash of every declaration and of
  the tools each kind is shown (`toolsVersion` in
  `packages/tools/src/tools.mjs`), one string for every connection, so it
  moves by itself whenever a name, description, schema or surface does, and a cache can be busted;
  a stateless server can never push `listChanged`. Every response's
  `meta.contract_version` carries the same string. Nobody writes a
  version, and nothing has to be bumped. What's new (`/updates`,
  `elixir_updates`) tells the changes worth telling.
- **Never hand-mirror the tool list** into another repo or a doc. The
  published `/tools.json` and the docs reference are generated from the
  registry at build time.

## Tool conventions

The registry tests (`services/mcp/test/tool-conventions.test.mjs`,
`packages/tools/test/tool-schema-lint.test.mjs`) enforce the mechanical
ones. The product meaning of each is on the site (`protocol.md`, "Argument
conventions"; `choosing-a-tool.md`); this list is what a new tool must do.

- **Names.** `<domain>_<noun>` for reads; `<domain>_<verb>_<noun>` only for
  writes. `*_tag` is one tag, `*_tags` an array.
- **Defaults by family.** Player-shaped tools default `player_tag` to the
  caller (`subject()`); clan tools default `clan_tag` to the recorded clan
  (`entitledClan()`). Every read names a player or a clan; there is no
  population or corpus read (the `segment` family retired in 13.0.0, and
  a tool that wants one is a product call). The first sentence of
  the description says which, in the fixed phrase. Nothing to default to
  is `no_subject`, never a guess.
- **Windows.** `from`/`to` (`WINDOW_ARGS`) on every windowed tool, `days` /
  `weeks` as sugar, and `season` (`SEASON_ARG_SCHEMA`), resolved once by
  `resolveSeasonWindow()` in `tools/shared.mjs`; date-only bounds in
  `zoneFor()`'s zone, which the per-call `timezone` argument overrides.
  The session zone is UTC, pinned on the database itself, so a bare
  `::date` or `current_date` over a timestamptz is a UTC day on every
  connection. A caller's zone is applied in SQL (`at time zone`), never by
  setting the session.
- **One `applied` block** per response (`appliedBlock()`): `window` with its
  `source`, plus `limit`, `sort`, `mode`, `verbosity` as used.
  Never `filters_applied`, `window_*`, `limit_applied`.
- **Size.** `verbosity: full | compact` (`VERBOSITY(compactDesc)`) is the
  only size control. No `summary`, `include_*` or `detail` flags.
- **Prose.** `notes: string[]` of one-sentence caveats (`notes()`),
  `methodology{}` where a formula applies, and `docs: docsRef(page,
  section)`. Formulas live on the docs page the pointer names, not in a
  note. No top-level key matching `/_note$/` outside
  `meta.completeness_note`.
- **Errors.** The closed set in `packages/contracts/src/errors.ts`; every
  `ToolFailure` hint names one executable next step (a tool and its
  arguments). `no_subject` for nothing to answer about; `result_too_large`
  for a cap breach, raised by the protocol layer and by `live_fetch` for a
  battle log.
- **Annotations** (`packages/contracts/src/tool-groups.ts`): `readOnly`
  true unless account state visible to others changes (the events cursor
  is a bookmark); `destructive` true if any action removes or replaces;
  `openWorld` true if any path, including a `live: true` flag, reaches the
  CR API.
- **Declarations.** Description at most 600 characters; shared schemas by
  reference (`TAG_SCHEMA`, `WINDOW_ARGS`,
  `MODE_SCHEMA`, `TIMEZONE_SCHEMA`), never re-typed;
  `limit` carries a `maximum`; every tool declares an `outputSchema`
  (`packages/tools/src/output-schemas.mjs`) that the registry validates
  responses against.
- **Every docs pointer resolves.** `packages/tools/test/docs-pointers.test.mjs`
  scans the tool modules for `docsRef(...)` and `*_DOCS` literals and fails
  when the page or H2 section is not in the built corpus. Add the section
  before the pointer; never bend a pointer to a heading that says
  something else.
- **Every tool is in a group** that exists in `GROUP_ORDER`, and the tool
  reference (`apps/site/src/docs/tools/<group>.njk`) has one page per group.

## Ingest invariants

- Ingest is the admission boundary: validate identity fields and must-have
  keys before anything mutates durable state. Optional CR fields stay
  optional, so additive API evolution never stops the recorder.
- **Freshness advances only on admission, never on HTTP 200.** A rejected
  payload must not burn its subject's polling window.
- Idempotent by construction, so at-least-once delivery and retries are
  free. **Idempotent is not the same as free of writes:** an upsert whose
  `ON CONFLICT DO UPDATE` has no `WHERE` writes a new tuple version for
  every conflicting row even when nothing changes, and a battlelog is 25
  battles resubmitted on every poll. Guard every enrich upsert with
  `where (current) is distinct from (resolved)`, and derive follow-on work
  (rollups) from what was actually written, not from the payload.
- **A live battlelog poll touches only what is new.** `battlelog_high_water`
  holds the newest `battle_time` each observer's own log has delivered;
  ingest drops everything at or before it before any table is probed. The
  same row is the capture audit (a full log whose oldest battle is newer
  than the mark has rolled past battles we never saw) and the coverage
  question. Replayed history (a fetch older than 24h) neither consults nor
  moves the mark; keep it that way or an import silently discards
  everything older than the present.
- **The mark rides the lease, so duplicates never cross the wire.** A
  bulk-lane battlelog lease carries `filter.battles_after` (the mark, in
  the API's own `battleTime` spelling, at the end of its second because
  the API sends milliseconds and we store seconds: collectors compare strings, never
  parse dates); the collector submits the API's array minus everything at
  or before it, plus `observed`/`filtered` counts. The hub's own mark
  filter still runs underneath. Never on the live lane: `live_fetch` hands
  the agent the whole log. The archived S3 object is that filtered array.
- Collectors gzip every response body; a post-compression overflow is
  rejected loudly, because it means the CR response shape changed.
- **Collectors check in; the door never waits.** `/lease` answers at once
  with a job or `empty` and `next_check_in_s` (0 while work remains; when
  idle, the seconds to the caller's own slot in the 15 s cycle, slots
  evenly spaced by rank among collectors heard from in the last 5 minutes,
  so a fleet of N idles one check-in every 15/N s; `phasedCheckIn` in the
  door). Every collector serves the live lane first. There is no live
  channel and no long-poll. Ledger settlement runs on the scheduler tick,
  not per call.
- **`live: true` is asynchronous.** Fresh if a receipt inside the API's own
  `max-age` is in hand (whichever lane fetched it), else one priority job
  is minted (charged once, at the mint; a second ask while it is open is
  the same ask) and the record answers now with `live_status.pending`.
  Nothing polls Postgres inside an MCP call (`packages/tools/src/live.mjs`).
- **Your own battles on opening the app go through the same lane.**
  `POST /api/me/refresh` (`services/web-api/src/own-refresh.mjs`) asks
  `liveFetch` for a recording battle-log read of the person's own verified
  players (primary first, three at most), skipping a log read in the last
  two minutes. The once-per-five-minutes floor is one conditional `update`
  of `account.own_refresh_at`, so concurrent tabs and devices pass it once.
  Each mint takes a global token and then one from `refreshday#<account>`
  (its own day bucket, sized like the live quota), refunded if the mint
  joined an open job. `GET /api/me/refresh` is the page's poll; once a read
  has landed after a player's stories were written it wakes that player's
  write (`story_player` with `since`), so the rows catch up; the feed's
  read builds what they lack meanwhile. With `player_tag` (a player page's
  button) it is one recording read of that player, never a recording:
  a two-minute slot row per account and player in `rate_limit` inserted
  once, then the global token, `refreshother#<account>` (10 an hour) and
  `liveday#<account>`, each given back on a refusal (`refreshPlayer`).
- **The shape of every admitted payload is known, and a change is a work
  item.** Every endpoint's projector carries a field manifest
  (`packages/ingest/src/payload-keys.mjs`): for each field the API sends,
  at the top level and inside each array's elements, the table and column
  it lands in, or `derived: <from>`, or `dropped: <reason>`. A test walks
  every fixture payload and fails on a field the manifest does not name,
  and on an entry with no disposition. The nightly shape census
  (`{shape_census}` in the jobs Lambda, 05:05Z) samples the day's archived
  objects per endpoint and reports fields absent from the manifest (the API
  added something) and manifest fields absent for seven days (the API
  retired something; `payload_shape_seen` is its memory). Each finding is
  filed once into `feedback` under the owner account (`category:
  data_quality`, `surface: recorder`), deduplicated on `(endpoint, path)`
  while open, to be turned into the change (the
  manifest entry and projection, the docs, the
  `cr-agent-api-docs` entry). Collectors stay dumb: they gzip bytes and
  never parse.
- **A receipt says what the fetch was worth:** `new_facts` is the
  projection's own count of rows inserted or changed, `ingest_ms` the
  transaction's wall time, `api_bytes` what the collector read before any
  filter. Points reward `new_facts > 0` only. Every projector returns
  `facts`; a new one must.

## Grammar in code, vocabulary in data

A deck's archetype (`archetype` on every deck object) is a pure function in
`packages/contracts/src/archetypes.ts`: the priority order of win
conditions, the bait-package and bridge-partner tests, the cycle bound, how
a label is composed. It runs over a vocabulary that is DATA: which cards are
win conditions (and at which tier), bait units, bridge partners, and cards
that name a deck without being its win condition. The vocabulary lives in
`cr-agent-api-docs` (`data/card-roles.json`, `data/deck-aliases.json`), one
public URL per entry, validated by that repo's build. It is imported into `card_role` /
`deck_alias` / `card_role_version` at every deploy
(`infra/scripts/import-card-roles.mjs`, from the sibling checkout: the
Lambdas have no internet), and its commit time rides every archetype as
`roles_version` beside the grammar's own version. Never write a card's role
into code, and never edit the vocabulary here.

The archetype is stamped on `deck` as a cache of that function with its
version; the nightly re-stamps every row behind the current grammar and
vocabulary, so history is relabelled on purpose when the vocabulary
improves, and readers classify at read time for any row the nightly has
not reached. No matchup table, expected advantage or quality claim rides a
label.

## Mail

Every email kind in `packages/contracts` (`EMAIL_KIND_CLASS`) is classified
**transactional** or **bulk**, and the classification is the whole mail
policy. Adding a kind without classifying it fails to typecheck.

- A **transactional** message is one a person asked for (a sign-in code) or
  the direct consequence of their own or the operator's action. It carries
  **no `List-Unsubscribe`**; the body says "if you did not request this,
  ignore it" instead.
- A **bulk** message goes to many people on a schedule. It MUST carry
  `unsubscribe.url` (https); the relay adds `List-Unsubscribe` and
  `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058) from it,
  and the validator refuses a bulk message without it and a transactional
  one with it. The eight active product kinds are bulk; the three retired
  kinds remain only so sent history and old unsubscribe links
  resolve (`docs/EMAIL.md`).

SES's own open and click tracking are never enabled: no link is rewritten
through Amazon. Mail carries the site's Tinylytics instead, from
`packages/mail`: a pixel whose path names the mail (`/mail/<kind>/<period>`,
`/mail/login`, `/mail/welcome`; the owner's own notifications carry none)
and `utm_` tags on links into the site. Counts per mail, never per reader.

**Product identifiers versus measurement.** *Product records* are per
account and shown to the account: call audit, email sends, account events,
feedback, connections. Their identifiers (request ids, send ids, tags) may
appear anywhere the product needs them, including links inside mail; they
point at records the holder can open and are not tracking identifiers.
*Measurement* is Tinylytics: per page, per mail issue, per campaign, never
per account or recipient. The analytics bridge (`apps/web/src/analytics.js`)
reports a record page as its kind for report hygiene. The one URL that
skips analytics entirely carries a credential (`/signin`). No
per-recipient open or click tracking, engagement scoring, or automation on
read state.

## Network posture

The HTTP Web Functions (web-api, collector, mcp) reach the NAT-free VPC
through a versioned network connector, on HomeRegion endpoints in us-east-1.
The Event Functions (scheduler, migrate, jobs, timeline-sync) run in that VPC and never call another Lambda. Work
that needs the internet (mail through SES, a clan's model call, a Discord
post) is handed to the non-VPC email relay by writing one object to the
outbox bucket (`email/`, `clan-model/`, `clan-discord/`,
`timeline-discord/`) through the S3 gateway endpoint; S3 notifies SQS,
which holds retries and the dead-letter queue. The collector wakes the
timeline sync the same way (`timeline-sync/`, held a minute so a burst is
one sync). The timeline's Discord lines ride a queue of their own at batch
size 1, so a busy channel never holds up sign-in mail. The relay answers
back the same way: its receipts for the Discord quality ledger
(`discord-receipt/`) wake the timeline sync, which reads them into the
database. Metrics ride the EMF log line; a custom metric exists
only to back an alarm, a dashboard or a Dagu check. Since 2026-11-03 the
stack keeps two alarms, database storage and the dead-letter queues are
otto-ops' hourly `check-cloud-metrics`, and the metrics the removed alarms
read stay for Grafana (DECISIONS.md).

## Native HTTP runtime

CloudFront signs origin requests to three IAM-protected Lambda Web Function
endpoints with `always-amz-auth`. Private cache behaviors carry Authorization
in the cache policy, forward their existing cookie/header allowlists, and use
zero default/minimum TTL; every private response says `no-store`. Public
reads (`/api/public/*` except shared items, and the OAuth metadata at
`/.well-known/*`) are cached by URL alone, with no origin request policy, so
a response there must be the same for every caller. Every behavior
compresses. API Gateway is absent. The collector has an origin of its own
and precedes `/api/*`. The static router answers scanner paths (dot-files,
server-side code and configuration, secret file names) 404 at the edge; the
site tests walk the built tree so that no real file matches.

Each endpoint pins one immutable revision at 100%, with automatic deployment
disabled. Revisions pin both an S3 object version and a connector version.
Each door's description and `APP_BUILD` identify its own bundle, so changing
one door's code does not replace the others' revisions. Shared configuration
such as secret epochs and connector versions still updates every affected door.
The code bucket is versioned and referenced source versions must remain.
`deploy.mjs` owns the exact CloudFront endpoint grants under its production
lock because the registry's ResourcePolicy type does not support these ARNs.
Before it migrates or switches anything it checks, read-only, that each live
door carries exactly its own grant, and refuses the deploy when one is
missing or foreign; after the switch it writes a missing grant and verifies
policy/routing read-back. It publishes immutable browser assets before
switching revisions. HTML and server rendering ride the web bundle
as a chunk of their own, read on the first page, so a cold start that serves
only JSON never parses them.

Web-api/MCP pools allow four connections per process; the collector allows
two. Two environments for web-api and the collector and four for MCP cap the
combined pool capacity at twenty-eight connections. An idle connection is kept 120 s, under its 300 s lifetime,
with TCP keepalive. Cleanup rolls back a transaction the server reports open
(never otherwise, so Postgres logs no warning) and discards all session
state; a failed, unfinished or prepared query destroys its client instead of
returning it. A lease expiring while waiting cannot acquire a usable client
afterward. On MCP and web-api a connection that cannot be had answers 503
with `Retry-After` in the door's own shape (MCP `live_unavailable`,
`/api/v1` `temporarily_unavailable`, the site API `unavailable` with a
message). The collector door answers its generic 503 with no
`Retry-After`; the collector retries a 5xx on its own backoff and reads
`Retry-After` only on a retryable 4xx.
SIGTERM has one second; durable work still goes through the outbox/ledger.

Home, Settings and Clan use request-local React/router/query state. The
server resolves the session once, renders the initial screen and embeds a
safely escaped, non-executable JSON bootstrap. The browser hydrates that
session without a second initial `/api/me` fetch. Fragment login tokens
remain browser-only and complete through the shared auth routes. No session
keys, cookie names, OAuth audiences, redirect addresses or grants change.

Request timing is structured under `message` in native logs, counted in
`AWS/Lambda/Web` HTTP 5XX metrics and duration filters (no alarm on them
since 2026-11-03). Both
central and local log groups have retention. Public corpus statistics use an
hourly jobs snapshot (`public_stats_cache`, migration 0226), with `as_of`;
a missing or stale snapshot computes the answer directly.

## Services share through packages, never each other

A service is a Lambda's door: its entry, its handler, its routes, and
nothing another Lambda needs. What more than one Lambda runs is a package,
imported by name.

| Package | Owns |
| --- | --- |
| `http` | native Hono HTTP server, request deadlines and exclusive PostgreSQL pool leases |
| `contracts` | response meta, errors, groups, modes, archetypes, the collector contract, the OpenAPI document |
| `timeline` | shared story reads, grouping, evidence and presentation for tools, Home, notifications and syndication. Start at `entries.mjs` for live windows and `story-store.mjs` for stored ones. It cannot depend on tools. |
| `tools` | the tool registry and everything around a call (invoker, quota, identity, live fetch, capture); MCP and web-api are its doors |
| `record` | the record's data functions and clocks, the SQL a tool and a job both read, attested facts |
| `claims` | who is recorded and why: claims, tracking reasons, pooled slot quotas |
| `ingest` | the admission boundary, payload to rows; run inline by the collector door |
| `ledger` | the job ledger and its plan; the scheduler runs it, the door and the web app enqueue through it |
| `collector-door` | collectors' `config`, `lease`, `submit` and the release-signature state |
| `auth` | sessions, OAuth, tokens, the `clans_my_view` and clan directory readers |
| `mail`, `outbox` | rendering, the send ledger and archive, delivery; the S3 outbox |
| `syndication` | the timeline cross-posted to Discord and a clan's activity channel: the setting, the wake, the sync, its lines, the relay's worker and the quality ledger (`quality.mjs`) |
| `clan-engine`, `clan`, `clan-state` | Clan, a set of features inside Elixir (`packages/clan/AGENTS.md`) |
| `docs` | the public docs as a corpus the MCP door serves |
| `feedback` | the one feedback record every door files into and every answer goes through |
| `posts` | member posts: one audience, read and normalization for the app and digest |
| `sharing` | opaque single-item share capabilities and the public projection |
| `stamps` | Passports and Stamps: the catalog, eligibility and the store the web API calls |
| `design`, `ui` | the web kit (`apps/web/AGENTS.md`); the app's data layer is `apps/web/src/client/` |

| Service (Lambda) | Serves |
| --- | --- |
| `web-api` | the site's API, `GET /api/v1/me`, `/api/clan`, the app's tool bridge (`/api/me/tool`), `/battle/*` (member), `/share/*` (opaque one-item capability), OAuth consent |
| `mcp` | the MCP and OAuth doors |
| `collector` | the collector door |
| `scheduler` | the ledger tick |
| `jobs` | the nightly and hourly jobs, mail builds, Clan's morning run |
| `email-relay` | the outbox: mail over SES, Clan model calls, Discord posts (Clan's and the timeline's) |
| `timeline-sync` | a woken account's timeline, as lines for its Discord channel |
| `migrate` | migrations at deploy and every op |

A package is bundled into each Lambda by esbuild, so adding one needs no
infrastructure; its `package.json` names what it exports and depends on, and
knip holds both honest. `packages/record/test/boundary.test.mjs` holds the
line over `src`: no package imports a service; no service's `src` leaves its
own directory by a relative path; no service imports another by name. Tests
are exempt. Two doors over one fact read one function.

## The JSON API

`/api/v1` answers exactly `GET /api/v1/me`, Sign in with Elixir's one
request ("Elixir has people, not agents", DECISIONS). It is
defined by `packages/contracts/integration-api.openapi.json`, served by
`services/web-api/src/sign-in-api.mjs` and documented on
`apps/site/src/docs/sign-in-with-elixir.md`. It runs in web-api behind a
no-cookie CloudFront behavior (the only door route that sees the session
cookie is `/oauth/authorize`, the consent page, on its own behavior).

- One caller: a person's OAuth grant with audience `/api/v1` (an `eat_`
  token). Any other path or method is the unknown operation's 404 before
  a credential is read; `sign-in-api-contract.test.mjs` pins the path set.
- First-party clients (a provisioned `family_oauth_client`, every redirect
  URI on a family origin) are not metered; others are, 600 per person per
  hour. Calls are audited with `surface=rest`.
- Every account is a person (0317). The signed-in app is the OAuth
  client, never an account of its own, and Clan's computed facts carry no
  attester.

## Clan inside Elixir

Clan is a set of features inside Elixir, never a separate product or an
integration (Jamie, 2026-11-12). `packages/clan/AGENTS.md` is the guide.
The invariants:

- Private Clan state (`clan_state`, `packages/clan-state`) reaches only
  those the clan's policy allows, and is never imported by MCP, the tools or any public game package. The one exception is
  `clans_my_view` (and the directory's public part, `clans_directory`), through
  `@elixir-mcp/auth/clan-context`, pinned by
  `services/web-api/test/clan-boundary.test.mjs`.
- The Postgres adapter receives the request's connected client; the caller
  owns transactions and the serialization of multi-item changes.
- Clan's request path receives only the resolved Elixir person and the
  connected client, and reads the record in process; it holds no OAuth
  grant or key of its own. Its reads are the tools every door answers
  from, through `makeRecordReader` (`@elixir-mcp/tools/invoker`): the
  same budget, deadline and timeouts as the audited invoker, and no
  audit row, call capture or client name, because Clan is not a caller.
  The web path reads as the signed-in person; the morning run as
  Elixir itself (`SYSTEM_READER`, no account). Who may see what is
  Clan's own checks: the gate, `RUN_READS` and the roles, the role's
  freshness, the leader checks
  (`services/web-api/test/clan-record-access.test.mjs`).
- Clan's routes are entries in the web API's route table
  (`services/web-api/src/routes/clan.mjs`), at the addresses mail links
  to: the same sign-in, deadline, thrown-error handling and one line per
  request as every route. A clan's own pages are one family,
  `/api/clan/clans/**`, which Clan's handler dispatches and names in that
  line (`GET /api/clan/clans/*/week`) beside its record reads, table
  operations and lock wait. Clan writes no line of its own.
- Award absence evidence reads `@elixir-mcp/record/war-membership`:
  canonical membership intervals and admitted roster observations bracket
  the whole week, with recording active before it. Finish presence or a
  current rejoin alone cannot prove absence.
- Model calls go through the outbox `clan-model/` lane with separate
  request, claim and reply prefixes (only the request prefix notifies the
  queue), sealed with their own HKDF domain; the immutable claim is written
  before the provider is contacted, so an interrupted claim is never spent
  again. No key, prompt or answer is logged. The sealed model key keeps its
  original derivation and AAD.
- A draft is one request and one tool call; the activity channel's
  editor (`clan-engine/editor.mjs`) is up to three requests of one run,
  its read-only lookups offered as strict tools beside its answer, in
  parallel when the model asks for several, each round's turn sent back
  as it came. Either way nothing model-specific is sent: no
  temperature, top_p, top_k, thinking setting or assistant prefill (the
  Claude 5 models, Haiku 5.5 included, answer a 400 to each). The use's
  `effort` (`output_config.effort`: drafts `medium`, the Discord editor
  `low`) and a strict tool are sent as the engine sets them, whatever
  the model. The system prompt is the use's instructions, then the
  clan's context from `clan-engine/context.mjs` as the cached block; the
  packet (what happened, the member by name) is the user turn. Never in
  a packet: tags, ids, a note saved on an Action (anyone's), holds, a removal's
  rationale or inactivity numbers, fame per member
  (`clan-engine/test/context.test.mjs`); an answer's number or name not
  in it is warned on a draft and refused on a post (`inventedNumbers`,
  `unknownNames`). The tool
  is offered with `tool_choice: auto` (a draft's one tool; the editor
  may call its lookups in parallel) and a system
  line that asks for it, not forced: Opus 5.6 answers a 400 to a forced
  `tool_choice`. Opus 5.6 always thinks and its thinking counts toward
  `max_tokens`, so the transport adds `THINKING_ROOM` to the engine's
  word budget. The answer is the `tool_use` block by type; an answer
  without one is `no_answer`. A `refusal` or `max_tokens` stop is an
  error (`model_refused`, `model_cut_off`), and so is a
  `schema_enforcement_failed` stop (`model_failed`), even with a tool call in it,
  never a draft: the engine fills missing words with its plain template.
- Which model a use runs on is `modelFor(purpose, ids)` over the one
  constant `MODEL_FOR` (`packages/clan-engine/src/words.mjs`), against
  the key item's stored `models` list; leaders never choose it, and a
  `model` field left in a key item from before 2026-10-11 is never read.
  Nothing reachable is `model_unavailable` before any reservation.
- The key's model list refreshes through `refreshModels`, the key-add
  read (`keyModels`), at most once in `MODELS_REFRESH_MS` per clan (the
  attempt is recorded before the read), asked for by the Settings page
  after it draws, and due at once after a 404, which also drops that
  model from the stored list so the next use takes the next in
  `MODEL_FOR`. It merges only the list fields into the key item re-read
  after the call (same key compared by its sealed bytes, never by object
  identity). 401/403 sets `refused_at`; any other failure keeps the list
  and records `models_refresh_error`.
- Spend: `prices.mjs` prices a use from the tokens it recorded
  (`costOfUse`; update `PRICES_AS_OF` and the table when Anthropic's list
  changes). `spendNow` sums the UTC month's recorded uses against the key
  item's `spend_cap_usd`; `write` refuses `model_spend_cap` before it
  reserves a use. Every use recorded with `addModelCall` counts, whatever
  path made it.
- Repair is the IAM-only `{clan_maintenance}` migrate op: bounded reads,
  digest-checked feedback responses, and an audited system withdrawal of
  one pending removal under incident authority. Sealed key items have no
  maintenance read path.

## Deploying

The whole loop is the `ship` skill; `infra/AGENTS.md` has the stack. The
invariants:

- `node infra/scripts/deploy.mjs` with `AWS_PROFILE=cloud-engineer` **in
  the environment** (the CLI profile flag alone does not satisfy the SDK's
  provider chain). It refuses uncommitted changes to tracked files, an
  unknown flag, and a HEAD that is not `origin/main` with a green
  `validate` check (`infra/scripts/lib/ci-gate.mjs`).
- Deploys are cumulative: never deploy past a commit whose infrastructure
  or access change is blocked. IAM ships with the stack through a deploy;
  an IAM change outside a deploy needs Jamie's action-specific approval.
- A bundle is named by its content, so the same source must build the same
  bytes: nothing a Lambda carries reads the clock at build time (the docs
  corpus takes `SOURCE_DATE_EPOCH` from its sources' last commit).
- The doors' bundles are split (`infra/scripts/build.mjs`): what a cold
  start does not need (server rendering, the docs corpus) is a
  content-named chunk beside `index.mjs`, loaded by a dynamic import on
  first use. Only web-api, MCP and migrate (its `profile_tool` op) carry
  the docs corpus; in every other bundle a docs read fails with
  `docs_corpus_not_bundled`.
- The vocabulary import refuses an uncommitted reference checkout; a
  release that must not change reference content uses
  `--verify-reference-seed`, which compares the live tables with the seed
  read-only before migrations and stops on a mismatch.
- The deploy is `DEPLOY_PHASES`, an exported ordered list of named phases
  with the condition each runs on; tests assert the list and each lane's
  sequence, never offsets in the script's source. A new step is a phase
  (or part of one) in its place. The deploy record carries each phase's
  seconds and the CI gate's wait, so a slow deploy names its slow phase.
- The site publishes only what changed (`infra/scripts/lib/site-publish.mjs`):
  a file is uploaded when its MD5 differs from the object's ETag or its
  headers from the last publish's record, with Content-Type from one
  table the site build also checks. An old asset is pruned only when no
  deploy in the last 14 days shipped it, read from the per-deploy
  manifests, never from upload times.

## Verification follows the boundaries

`npm run verify` is the pre-push gate and CI's `validate` check (which also
builds the site and runs the Playwright journeys): formatting, lint, knip,
the TypeScript check over the web app and the kit, all workspace tests and
the Lambda bundles. CI splits it across parallel jobs (`static`, three
`test` shards, three `e2e` shards); `validate` passes only when each one
it needed did. The test runner (`infra/scripts/test.mjs`) builds the
shared outputs once and then runs workspaces concurrently, so a test only
reads built output, and anything two test processes share (a database, a
port, a file) is named per process. Knip entries name
actual executable roots per workspace; remove obsolete entries instead of
suppressing hints. Account journeys use the real web API and per-run scratch
Postgres databases. A scratch database is a clone of a template migrated
once, and one run holds at most ten at a time (`--db-slots`), each file's
pools at two connections, so four sessions verifying at once stay under
the local server's 100 connections
(`docs/notes/2026-11-13-test-db-slots.md`).

A pass counts only tests that reported. Every `node --test` unit runs
with `infra/scripts/lib/every-file-reported.mjs` beside `spec`: each test
file must deliver its own end-of-file summary, and the results read from
it must number the tests that summary says it ran, or the unit fails; a
node unit that never printed the check's line fails too. No hand-kept
counts. So a workspace's test script is `node --test` followed by its
test files' glob (`'**/*.test.mjs'`, never a bare `node --test`, which
also runs helpers under `test/` as empty files), or `vitest run`; and no
script uses `--test-force-exit`, which let a file's process exit before
its last results were read (`docs/notes/2026-11-14-test-count-integrity.md`).
A test file ends when its handles close.

A journey that asserts a calendar word ("today", "yesterday", "tonight",
"this week", a weekday or a date the app derives from "now") pins the
page's clock with `page.clock.setFixedTime` and seeds its fixture times
from that same instant, never from the real clock: the reader's zone is
the fixture account's (`ME.timezone`, America/Chicago), and CI runs at
every hour (`docs/notes/2026-11-15-e2e-reader-clock.md`, which also has
the harness that runs the journeys at any instant).

**The acceptance suite** (`acceptance/`, layers in `acceptance/README.md`)
reads the deployed door at `/mcp` as a test account (a person with no
address, holding one operator-minted key with its own ceiling and daily
quota: `docs/notes/2026-11-23-test-identities-are-people.md`), and asserts invariants, never values that change daily. It runs
after the smoke gate when a deploy asks (`--acceptance`,
`--acceptance=<family>`; paced, at most once per deploy train, behind
the database headroom preflight in `infra/scripts/lib/db-headroom.mjs`)
and any time with `npm run acceptance`; it never
writes and never passes `live: true`. A Gym finding's criterion goes under
its feedback id in `acceptance/checks/gym.mjs`; that suite is the Gym's
regression pass, run in a Gym session with `node acceptance/run.mjs --gym`
and never by a deploy.

Metadata rules live in `packages/contracts/src/meta.ts`; producers validate
there and at the registry boundary, and a new metadata field needs its type
and runtime rule together.

## Where the patterns live

- **CR API truth:** `cr-agent-api-docs`, standalone, never vendored. Read
  it in place, and write to it when the live API surprises us.
- **Infra style:** `drop.poapkings.com/infra/`, including the
  parameter-wipe guard.
