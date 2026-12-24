# AGENTS.md

Elixir is the missing social layer of Clash Royale: a timeline of the
players you follow, built on a recorder of players and their clans (the
official API is current-state only), served on one origin,
`elixir.poapkings.com`:

| Path | What | Code |
| --- | --- | --- |
| `/`, `/docs`, `/updates` | the site and the public docs | `apps/site` (Eleventy) |
| `/timeline` | the Timeline: one feed beside your week and clan; `/home` 301s here for good | `apps/web/src/home` |
| `/home/*` | Find (`/home/find`) and Profile (`/home/you`); a player's page (`/home/player/<tag>`, its Record tab the game record); where signing in lands | `apps/web/src/home` |
| `/signin` | signing in | `apps/web` |
| `/settings` | Settings: your account and connections, with its left rail; Admin (`/settings/admin/*`) for staff | `apps/web` |
| `/console`, `/ladder`, `/data/service` | nothing: the Console folded on 2026-11-12 and its old addresses stopped forwarding on 2026-11-13 (Jamie: "It is fine to break url support"); CloudFront has no behaviour for them, so they are the site's 404 | none |
| `/home/you/stats` | Stats (Ladder until 2026-11-12): your season, read back, a tab of its own since 2026-11-22 | `apps/web/src/stats` |
| `/clan`, `/api/clan` | Clan, a part of Elixir: running a clan on its policy | `packages/clan*` |
| `/battle/<id>` | a member battle page; anonymous reads 404 | `services/web-api` |
| `/share/<id>` | one public-safe Timeline item through an opaque capability | `services/web-api` |
| `/mcp`, `/oauth/*`, `/.well-known/*` | the MCP door (one endpoint, every connection a person's) and OAuth | `services/mcp`, `packages/tools` |
| `/api/v1` | `GET /api/v1/me` alone, for Sign in with Elixir | `services/web-api` |

Node 24 native HTTP Web Functions and asynchronous Event Functions, RDS
PostgreSQL, S3 and CloudFront in one CloudFormation stack. `CLAUDE.md` is a symlink to this file; do not fork them.
`../AGENTS.md` covers the sibling repos; `~/Projects/AGENTS.md` covers AWS
and secret safety everywhere.

## Scope

Elixir is the missing social layer of Clash Royale (`VISION.md`, the
root): a timeline of the players you follow, built on the personal and
clan recorder, with MCP for a person's own AI client kept core. Never built:
elite or pro tracking and a deck builder. Not part of Elixir: global
leaderboards, corpus recording, game-wide meta statistics,
recommendations in Elixir's own outputs, recording Collections or player
ratings. Do not build them, even over a smaller population. A person's own AI may coach from Elixir's facts;
that is theirs, not Elixir's. The Ultimate Champions and Card of the
Week mail are retired. A retired name still in code or docs is cleanup,
not a feature to preserve.

## What to read

- **Product behaviour:** the public docs, `apps/site/src/docs/` (served at
  `/docs`, and to agents by `elixir_docs`). They are the only description
  of what the service does; do not write a second one here.
- **`docs/product/`:** one brief per surface, rewritten to the social
  layer, read and agreed by Jamie on 2026-11-13: what it is for, who it
  serves, its principles, what it never does, what is open. Intent, not
  behaviour. Where a brief and `VISION.md` disagree, VISION wins, and a
  dated banner at a brief's top names what later direction overtook. Read
  the brief for its principles, list the product questions a change
  raises in its design note, and take the brief's and VISION's direction
  mid-build (tagged `[engineering]`, listed in the pull request) rather
  than asking one question at a time.
- **`docs/DECISIONS.md`:** where things stand, one line each, each tagged
  with where it came from. It is a working record, not a rulebook: a
  **[Jamie]** line is product direction as of its date, which you build
  to and update when the direction has moved; an **[engineering]** line
  is a default you may change with evidence. The few firm lines (privacy,
  secrets, who is sent what, what is charged) say so. A line says no more
  than its answer: cite it, never restate it wider.
- **`docs/ENGINEERING.md`:** the build invariants (rate budget, migrations,
  the tool contract, ingest, packages, deploy).
- **`docs/notes/`:** one note per change, written in its pull request
  (`docs/notes/README.md`); `docs/NOTES.md` is the frozen archive to
  2026-10-10. A new decision gets its note and its DECISIONS line in the
  same change. Open items and asks for Jamie are GitHub issues
  (`needs-jamie`, `engineering`, `parked`).
- **`docs/OPERATIONS.md`:** how production is operated: the health reads,
  dead jobs and letters, the collector fleet, feedback, record truth, the
  security sweep and the incident ops' bounds.
- **`README.md`:** the workspace map.
- **Area guides**, read the one for the code you are in:

| Area | Guide |
| --- | --- |
| the Timeline, Settings, Admin and the shared web shell | `apps/web/AGENTS.md` |
| Stats | `apps/web/src/stats/AGENTS.md` |
| Clan | `packages/clan/AGENTS.md` (engine, state and views: their own short guides) |
| MCP tools | `packages/tools/AGENTS.md` |
| The site and public docs | `apps/site/AGENTS.md` |
| Infrastructure and deploy | `infra/AGENTS.md` |
| Mail, and the sign-in forms' Turnstile widget | `docs/EMAIL.md` ("Turnstile on sign-in mail") |
| Collector releases | `docs/RELEASING-COLLECTOR.md`, `docs/COLLECTOR-ZERO-TRUST.md` |
| Secrets | `docs/SECRETS.md` |

- **Skills** (`.claude/skills/`), the procedures for recurring work; read
  the one that fits first: `ship` (a change to production), `tool-change`
  (adding or changing an MCP tool), `migration` (a schema change or
  backfill), `ops` (live diagnostics and every migrate op), `consistency`
  (a decision reaching every surface), `gym` (adversarial tool testing),
  `reference-audit` (the payload archive against cr-agent-api-docs),
  `discord-review` (judging the Discord posts Elixir cannot see).

## Golden rules

Skills and tests cite these by number; keep the numbering.

1. **This repo is PUBLIC; secrets never enter it or agent context.** Local
   `.env` files only (mode 0600; canonical CR variable `CR_API_TOKEN`),
   never read or printed; name them. Check tracking with `git ls-files`,
   never `.gitignore` alone. `asm-exec` resolves nothing on this host:
   queue a secret edit for Jamie (`docs/SECRETS.md`).
2. **Only collectors call the Clash Royale API at runtime.** CR tokens live
   on allowlisted operator machines, never in CI, a Lambda or a browser
   (`npm run cr` and acceptance `ground` are local maintainer checks).
3. **One global rate budget.** More collectors add redundancy, never
   quota: Supercell ToS posture, not an optimization.
4. **CR tags are the only IDs for game entities.** One shared normalizer,
   no surrogate keys; accounts touch game data only through a claim.
5. **Contracts live in `packages/contracts`** (response meta, errors,
   groups, collector contract,
   `integration-api.openapi.json`); tool declarations and output schemas
   sit with their handlers in `packages/tools`. MCP has no version
   number: `serverInfo.version` and `meta.contract_version` are one
   fingerprint of the declarations (`tools.<12 hex>`), and it moves by
   itself. A breaking tool change is Jamie's call, asked up front and
   stated in the pull request. `/api/v1` (`GET /api/v1/me` alone) keeps
   ordinary semver of its own, guarded by its pin, and mirrors no tool.
6. **Schema changes are ordered migrations in `db/migrations`**, applied
   only by the migrate Lambda during a deploy, never at handler start or
   by hand. Expand and contract; applied files are immutable
   (`db/migrations.sha256`); canonical tables are lossless.
7. **Never copy-paste code between repos.** Write fresh with the pattern
   open.
8. **`../cr-agent-api-docs` is Clash Royale API truth**, standalone and
   public; never vendor it. Patch it by PR when the live API surprises us:
   facts that hold for any caller (endpoint shapes, field semantics,
   nullability, reset timing), never clan material, tags or raw payloads.
   `npm run cr` checks a claim first; the `reference-audit` skill diffs
   the payload archive against it.
9. **Tests run on scratch databases** made per run (brew `postgresql@17`
   running, no Docker; `PG_ADMIN_URL` overrides the admin URL), cloned
   from a template migrated once (`createScratch`/`scratchDb` in
   `infra/test-support/scratch-db.mjs`). Several sessions share that one
   server, so a run holds at most ten at once and a pool keeps two
   connections (`infra/scripts/test.mjs`). Live data: reads and refusal
   paths only, never a verifying write.
10. **The unofficiality disclaimer** is on every user-visible surface,
    including tool response metadata and this repo's README.

## Boundaries

- Store UTC everywhere; a time zone is display only. Report times to
  Jamie in US Central.
- An MCP token never authenticates at `/api/v1`, nor the reverse.
- Clan is a set of features inside Elixir, never a separate product or
  an integration (Jamie, 2026-11-12). Private Clan state (leader notes,
  exceptions, decisions) reaches only those the clan's policy allows and never
  MCP or public tools. The one exception, `clans_my_view` (a person's own view), reads through
  `@elixir-mcp/auth/clan-context` (pinned by
  `services/web-api/test/clan-boundary.test.mjs`); `clans_context`
  retired in 12.0.0. The clan directory (`clans_directory` and Clan's own
  web API) reads only the policy's public part through the same seam
  (`readClanDirectory`), pinned there too.
- Canonical game facts enter only through collectors.
- Services share through packages, never each other
  (`packages/record/test/boundary.test.mjs`).

## Voice

Every word a player reads (the site, the docs' player pages, the app, mail,
the timeline's lines, Discord posts) sounds like Clash Royale, written for
a player on their phone ("Player-facing words sound like the game",
DECISIONS):

- **Short and friendly.** Short sentences and short paragraphs; "you" and
  contractions; lists over long paragraphs. Say "tap", not "click".
- **The game's words, capitalized as the game does:** player tag,
  clanmates, battle, deck, Arena, league, trophies, River Race, Clan Wars,
  Leader, Co-Leader, Elder. "Follow", never "track".
- **True first.** Promise only what the code does; a playful line is
  still a claim. No em dashes, no buzzwords, no version history in
  product pages.
- **Players are often kids.** Keep it warm and plain, and never name a
  real player in examples except King Thing #20JJJ2CCRU and POAP KINGS
  #J2RGCRVG.
- **The front-door sentence is fixed:** "Elixir is the missing social
  layer of Clash Royale: follow your friends and your clan, see how they
  play, and cheer them on."

Developer and agent pages (protocol, tools, Sign in with Elixir, operators) stay
plain and precise rather than playful. Legal lines (the unofficiality
notice, privacy, terms) change only with Jamie's word.

## Real tags

No real player's tag or name in code, tests, fixtures, docs or pull
requests, except King Thing #20JJJ2CCRU and POAP KINGS #J2RGCRVG: many
players are minors. Invent one over the alphabet `0289PYLQGRJCUV`,
starting `#0`, and add it to `docs/invented-tags.json`.
`docs/no-real-tags.test.mjs` fails on any file holding a tag that is
none of these; only the two sha256-pinned migrations (0208, 0210) keep
theirs, at a fixed count. A new capture (a bite, a fixture) goes through
`node infra/scripts/anonymize-fixtures.mjs <path>` before it is
committed, and acceptance names any other player or clan by placeholder,
resolved at run time (`acceptance/README.md`, Subjects).

## Working style

- **A session is one worktree, one branch, one pull request.** The main
  checkout stays on a clean `main`. Make a worktree at a fresh
  `origin/main` and run `scripts/worktree-setup.sh` in it. On Jamie's
  machine the domain's `scripts/session-start` does both and
  `session-finish` cleans up (`../AGENTS.md`, `../WORKFLOW.md`);
  there is no lease. Open a draft pull request at the first
  push (`gh pr create --draft --fill`): the open list is how sessions see
  each other.
- **`main` takes only pull requests:** `gh pr ready`, then
  `gh pr merge --auto --rebase --delete-branch`; merged on a green
  `validate` check, no bypass, Jamie's account included.
- **`npm run verify`** before every push: prettier, oxlint, knip and
  typecheck (`verify:static`), every workspace test (`npm test`, which is
  `infra/scripts/test.mjs`: one build, then the workspaces side by side),
  and the Lambda bundles (`build.mjs`). `npm run format` fixes style.
  When `git diff --name-only origin/main...HEAD | sh
  infra/scripts/e2e-needed.sh` prints `true`, run `npm run e2e` (the
  Playwright journeys) as well; CI will. Node is 24 (`.node-version`),
  and the test runner says so loudly on any other. After touching
  `.github/workflows/`, `sh infra/scripts/test-workflows.sh`.
- **Docs ship with the change, as files of their own:** user-visible
  behaviour updates `apps/site/src/docs/` in the same commit, and a change
  worth telling (tools included) adds a What's new entry in
  `apps/site/src/_data/updates/`, marked for everyone's Timeline only by
  the rule in `apps/site/AGENTS.md` ("Updates"); a change note goes in
  `docs/notes/`.
  Two pull requests never edit one shared file for these. `/docs/tools` is
  generated from the registry, never hand-edited.
- **Commits are small and message-first;** stage named paths, never
  `git add -A`; assert HEAD moved.
- **Deploying is part of done.** From a detached, freshly fetched
  `origin/main`: `AWS_PROFILE=cloud-engineer node infra/scripts/deploy.mjs`
  (`--acceptance=<family>` when that family's tools changed), then read
  the change back live. The deploy takes the production lock and comments
  on each pull request it shipped. Ops-lambda writes go through
  `npm run op`, which takes the same lock. A held lock is a wait; never
  clear another holder's. `--break-glass` only when GitHub itself is
  down. `/ship` has the rest.
- **Ask Jamie up front** for product calls (who sees what, what is
  promised), a breaking tool change, an `/api/v1` major, IAM edits outside a deploy and
  deleting production rows. Steps only Jamie can do (Supercell keys,
  secret values, approving a mail DNS record) are one exact ask in a `needs-jamie` issue.

## AWS

- Profile `cloud-engineer`, `us-east-1`; hobby-account sizing; no em
  dashes in resource names or descriptions.
- One stack, `infra/template.yaml`; every parameter is classed in
  `infra/scripts/parameters.mjs`. An unclassed one resets to its default.
- Alarms publish to SNS `elixir-mcp-alarms` for the sysadmin
  `projects-ops-alerts` queue; no email. Two, ledger dead jobs and
  scheduler missing, since 2026-11-03, and add none (Jamie,
  2026-11-30): database free storage, the dead-letter queues and
  Turnstile's dropped sign-in mail are otto-ops' `check-cloud-metrics`
  Dagu job's, and a new watch is a line in its config. The custom
  metrics the removed alarms read stay for Grafana. The stack owns no
  dashboard: Elixir's are in Grafana on Otto (`otto-ops`), and add none.
- The distribution carries projects-sysadmin's shared `edge` AWS WAF web
  ACL (`!ImportValue edge-waf-WebAclArn`, count mode); the stack owns none.
- `deploy.mjs` tags the stack (`awsApplication`, `Application=Elixir`,
  `Project=elixir-mcp`, `Environment`, `ManagedBy`, `Repository`);
  CloudFormation propagates them.

## Collectors

The collector is `../elixir-mcp-collector` (Go). Its merges publish signed
candidates; one reaches the fleet only when named from this repo
(`docs/RELEASING-COLLECTOR.md`), and rollback is naming the previous
release. The collector contract (`config`, `lease`, `submit`) stays
canonical in `packages/contracts`, and changes land server-side first.

---

*This material is unofficial and is not endorsed by Supercell. For more
information see Supercell's Fan Content Policy:
www.supercell.com/fan-content-policy.*
