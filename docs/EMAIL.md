# Recorder email engineering

The kinds and delivery behavior are documented publicly at `/docs/email`;
this file is the design, not the description (AGENTS.md). Composition is
structured from recorded facts, without model generation.

Eight product kinds are active (`ACTIVE_PRODUCT_EMAIL_KINDS` in
`packages/contracts/src/queue.ts`): four scheduled (the three digests,
`DIGEST_EMAIL_KINDS`: `digest_daily` the daily brief, `tracking_report`
the weekly recap and `digest_season` the season recap, each its own
switch since 2026-11-26; and `collector_activity` weekly, only for
collector operators) and three that
come when something happens (`clan_actions_waiting`, `feedback_answer`,
and since 2026-11-16 `activity_today`, the activity mail), and one sent
once by hand: `year_recap_ready`, "Your 2026 is ready" (2026-12-06; below).
The collector upgrade notice is part of `collector_activity`. The digests
are the scheduled mail to members; `collector_activity` (to the
people running a collector) and `clan_actions_waiting` (to leaders with
an Action waiting, at most once a day per clan) are operational mail to
a role and stand outside it (DECISIONS "The digest is the one scheduled
mail; leaders' Actions mail stays apart"). Sign-in codes, the welcome
and staff notices are transactional, from the relay.

Retired (`RETIRED_EMAIL_KINDS`) since 2026-11-12: `clan_report`,
`arena_week` and `milestone`, folded into the digest (Jamie: "One digest
email and merging clan and those you follow is really needed";
`docs/notes/2026-11-12-one-email.md`). They stay in
`PRODUCT_EMAIL_KINDS` because the digest reads two of their switches
(`foldedOff`); generation, `deliver`, the relay and `PUT /api/me/email`
(enabling one answers 410) refuse them before I/O, and Settings no
longer lists them.

Removed (2026-11-14, Jamie: "Remove those email kinds."): `top_100`
(Ultimate Champions) and `card_of_week`. No code knows either name; the
send paths refuse any kind that is not active (`isActiveEmailKind`,
reason `unknown_kind`), and the relay treats one as a bad message.
Migration 0267 deleted their switches. Their sent records stay and
open, labelled "Retired email" (`send-record.mjs`), until the retention
trim takes them; an old unsubscribe link naming one gets the "This
email has ended" page and writes nothing, and a mail client's one-click
POST still gets its `ok`. The rule for any link whose kind has no
switch is the same: the ended page, never an error.

## The shared foundation

### Phone-first mail styling

The shared shell uses the app's neutral dark palette, violet primary
actions, gold brand and verified-name marks, 8 px corners, Clash Royale
main titles and Rubik text. Optional self-hosted `@font-face` rules in the
head enhance clients that support them. Those rules are hidden from
Outlook's Word renderer; inline Arial Black title and Trebuchet MS / Arial
body fallbacks keep unsupported or blocked-font mail readable. Layout
styles remain inline and no external stylesheet or font CDN is used.
`FontCors` adds cross-origin access only to successful GET/HEAD responses
for public font files, on the static behavior. API and app responses never
receive it. This lets supporting mail clients and sandboxed send records
load the same fonts without a font CDN.

Digest people have a full-width name and highlights, then their record, rather than competing name and number columns. All facts and
links remain; mail adds no new notifications or interactive controls.

`buildDigest` batches the canonical `verifiedPlayerIdentities` ownership
read for the shown people, primary and alts. Clan action lines carry their
subject tag from the engine; `sendActionsMail` batches the same proof read
before rendering their names. The shared query lives in auth so neither
mail nor the website owns a second proof rule. The render input carries
`player_verifications` booleans. The renderer marks linked names only for
explicit `true`; missing metadata in older facts produces no claim.
No avatar is added to mail, so verification needs no image to load.
The email-safe text check has an accessible Verified player label.
Sent HTML remains archived as sent.

### Newsletter enrollment

Website and OAuth sign-in mail for an opted-in account, and a verified
signup's welcome, carry `ip_address` through the outbox to Buttondown's
`POST /v1/subscribers`. The address comes from `viewerIp(event)`, after
the door's origin check: CloudFront's viewer header without its port,
never the socket peer, forwarded-for header or request body. The relay
includes only a valid IPv4 or IPv6 address. It is enrollment metadata,
never rendered in mail or logged.

Imports (`newsletter_sync`), operator welcomes and older queued messages
have no live viewer address; they omit the field. Enrollment remains
best-effort and an existing address, including an unsubscribe, is left
alone. See [Buttondown's subscriber API](https://docs.buttondown.com/api-subscribers-create).

### Turnstile on sign-in mail

The two doors that mail an address someone typed (`POST /api/auth` and
the OAuth door's email step) take a Cloudflare Turnstile token, against
subscription bombing (Jamie, 2026-10-14). The other mail is safe without
it: welcome goes only after a proved code, and every report goes to an
account's own verified address. The doors cannot reach Cloudflare from the
NAT-free VPC, so a login message carries `turnstile: { surface, token }`
(`packages/contracts/src/queue.ts`) and the relay, the one function with
internet, calls siteverify before it sends.

- **Modes** (`packages/auth/src/turnstile.mjs`, `TURNSTILE_MODE` from
  the `TurnstileMode` parameter on all three functions): `observe`
  records and refuses nothing; `enforce` refuses a missing token at the
  door, before the mail ceilings count it (the website's answers 403
  `turnstile_failed`; the OAuth email step answers 303 to its own GET
  with `turnstile=refused`, which shows the sentence, so a reload keeps
  the request), and
  drops a `fail` at the relay (acknowledged as sent, so never retried;
  a `missing` that got past a door is dropped there too, and each drop
  is counted into the morning digest, docs/OPERATIONS.md);
  `off`. `error` and `unconfigured` always send.
- **One token, one address, five minutes, three sends.** Tokens are
  single-use at Cloudflare and "Send another email" resends with the
  token the page last sent (past the page's 270 seconds or three sends
  it goes back to the form, whose widget gives a new one), so the first verdict is kept at
  `mail-delivery/turnstile/<sha256 of token>.json` in the outbox bucket
  with the address's hash and its sends (conditional writes; a lost
  race takes the first verdict). A queue retry of one outbox object is
  the same send, and siteverify is asked with that send's own
  `idempotency_key` (a UUID derived from the outbox key and the token's
  hash), so a retry after a verdict that could not be kept is not told
  `timeout-or-duplicate`. A store failure is logged and never blocks.
- **A pass is for this site and this door.** A success whose `hostname`
  is not `elixir.poapkings.com`, or whose `action` is not the one the
  door's page draws (`signin` on the website, `oauth-signin` on the
  OAuth page: `TURNSTILE_ACTIONS`), is a `fail` with
  `hostname-mismatch` or `action-mismatch` (2026-11-28). The kept
  verdict holds the result after that check and the action, so a resend
  through the other door fails too.
- **Pages** (since 2026-12-02, Cloudflare's own guide for a sign-in
  form, as Road Sign Math's): the website's form
  (`apps/web/src/turnstile.js`) and the OAuth email step (one inline
  script allowed by its hash in that page's own CSP) draw the widget as
  the form is drawn, explicitly, managed, **always shown**
  (`appearance: "always"`, `size: "flexible"`). **The button follows the
  widget, not a clock:** held, with "Checking your browser…" under the
  widget ("Check the box above to continue." while Cloudflare shows a
  checkbox), until the widget gives a token; a press then sends at once.
  An expired token holds it again until the widget's refresh. A retryable
  error leaves Cloudflare's own retry (`retry: "auto"`, `retry-interval`
  2000 ms, `TURNSTILE_RETRY_INTERVAL_MS`) to run with the button held.
  **A check that can't run is said before any press** (the sentences are
  `TURNSTILE_BLOCKED`, `TURNSTILE_UNSUPPORTED` and `TURNSTILE_STUCK` in
  `packages/auth/src/turnstile.mjs`; changing them is Jamie's call): a
  script that didn't load, came empty or never arrived; a browser
  Cloudflare won't run in; a code Cloudflare never retries; nothing in
  15 seconds (`TURNSTILE_GIVE_UP_MS`, never while a checkbox shows). Then
  the mode decides: in `observe` the button comes free ("You can still
  sign in.") and the send says why; in `enforce` it stays held and the
  sentence is an error. A token that comes later frees it either way.
  The website learns the mode from `GET /api/me` (`features.turnstile`);
  the OAuth page draws it on the widget's slot (`data-hold` in enforce).
  In `off` neither draws a widget. One press is one request: a send
  spends its token, so the widget is reset (the OAuth page does it on a
  return from the browser's cache) and the button held until the next.
  Without scripts the OAuth form posts as drawn (`no-script`). A send
  without a token says why (`turnstile_reason`) and every send how long
  the widget held the button (`turnstile_wait_ms`), for the door's log
  only (docs/OPERATIONS.md, "Sign-in Turnstile"). The edge CSP allows
  `challenges.cloudflare.com` in `script-src` and `frame-src`.
- **The record** is `turnstile_checked` in the relay's log, one line per
  sign-in mail; reading it is in docs/OPERATIONS.md, "Sign-in
  Turnstile". The secret is `turnstile_secret_key` (docs/SECRETS.md).
- **Tests** never load Cloudflare: vitest's `test/setup-turnstile.js`
  and Playwright's `stubTurnstile` (in `mockApi`) answer for it.

### One-click unsubscribe

The validator refuses a bulk message without `unsubscribe.url`.

- `POST /api/email/unsubscribe?t=<token>`: the RFC 8058 one-click path.
  Gmail and Yahoo POST it with no cookie, so the token is the credential:
  HMAC over `(account_id, kind, issued_at)` (`packages/mail/src/unsubscribe.mjs`);
  long-lived (the header is read weeks later), revoked only by rotation.
  A `u1.` token is signed with the unsubscribe key of its own
  (`UNSUBSCRIBE_SECRET`); a token with no key id is the older kind,
  checked against the session secrets.
- The footer link is a **GET to `/api/email/unsubscribe?t=` that shows a
  page with a button** that POSTs. Link scanners pre-fetch GETs; a GET
  that changed state would unsubscribe people who never clicked.
- The page is the site's `email-page.html` with the step written into its
  `data-email-page` section (`services/web-api/src/routes/email.mjs`); a
  plain inline page when the bucket cannot be read. The POST answers a
  bare `ok` only to the RFC 8058 body (`List-Unsubscribe=One-Click`); the
  button sends no body and gets the page. Never key this on `Accept`: the
  edge does not forward it to `/api/*`.
- `all` is a valid kind in the token: one click off everything.
- Complaints and bounces reach the ops queue through the configuration
  set, and SES's account-level suppression list takes a complainer or a
  hard bounce regardless of our flag. The relay reads that list
  (`ses:ListSuppressedDestinations`, once per environment every five
  minutes) and skips a listed address with `mail_suppressed <kind>
  <send_id> <issue_key> <reason>` in its log, never the address. A
  failed read keeps the last list; with none, the mail sends as before.
  No cross-system write-back: the account's switches are untouched, and
  the address is mailed again once it leaves the list.

### Preferences

`account_email_pref (account_id, kind, enabled, changed_at, via)` with
`via ∈ {profile, one_click, ops}`; an absent row is the kind's default
(`emailKindDefault`: on, but `digest_daily` off). The `cadence` column
(0242) is retired since 0320, which moved each choice onto the three
digest switches (Weekly: weekly and season on; Daily: daily and season
on, weekly off; Off: all three off); nothing reads or writes it, and a
later contract migration drops it. `PUT /api/me/email` takes
`{kind, enabled}`, and `{clan_part}` alone for the digests' clan news
(the `clan_report` row, read by all three). Every change
writes an `account_event`. Person principals only: agents have
no inbox. The ops op is the test path; there is no
"send me this now" button. `collector_activity` can be flipped only by an
account with a collector, and `clan_actions_waiting` only by one with a
verified player in a clan (`applies`). `PUT /api/me/email` takes kind
`"all"` for the page's Every email switch, the same `setPref` an "all"
unsubscribe token makes.

### Feedback answer retries

One answer revision uses the same send UUID and first composition day
on every producer attempt. For this lane the ledger timestamp anchors
the logical attempt and the archive key. The relay claims that UUID
under `mail-delivery/feedback-answer/` before one provider attempt.
Only a definite rejection releases the claim. Inspect
`feedback_delivery_uncertain`, the send UUID and provider evidence
before deciding how to handle a pending receipt. A new answer revision
gets a new UUID. Other kinds keep their existing resend rules.

### Ledger and idempotency

`email_issue (kind, period_key, subject_key, status, composed_at)` and
`email_send (issue_id, account_id, enqueued_at)`. `subject_key` is the
account id (one issue per account); the retired `clan_report` keyed by
clan tag (one issue per clan per week, N sends), and its rows remain.

Personal render inputs stay out of issue storage. Only the legacy
tracking cadence discriminator is needed for the digest window.
Feedback issues use the feedback ID and collector upgrades use the
gateway ID. Account removal resolves these before removing feedback
and clears private issues with no remaining recipient. Clan action
issues retain their shared source metadata and other recipients.

A run asks the ledger first: one query drops the recipients already
sent for the period, and an issue some
recipients already have is sent as stored, never recomposed. It then
composes, writes each message to the outbox, and inserts the send row
**after** a successful write (the outbox object is the durable point). A
re-run, a manual invoke, or a rule firing twice sends only what the
ledger lacks. S3 notifications and SQS can both redeliver; the relay
deletes each object once sent, and the rare duplicate (a redelivery
racing the delete) is accepted rather than giving the relay a database.

The run logs `{sent, already_sent, remaining, ms}` on its `{email: ...}`
line. With 90 s left (`STOP_MARGIN_MS`) it stops taking recipients and
the handler fails the invocation (`email_run_incomplete`), so the retry
resumes from the ledger, and the jobs Lambda's `Errors` metric says a run
has outgrown one invocation. A scheduled run that lost a mail on the way
(`failed` above zero) fails the same way (`email_run_failed_for_some`),
and the retry sends only the missing ones; a forced run or an ops run for
one account never does, nor one where a mail left but could not be
recorded (`unrecorded`), since the retry would send that one twice. `JobsInvokeConfig` allows two retries inside an hour.

### Composition and rendering

`packages/mail` takes a facts object and returns `{subject, text, html}`:
table layout, inline styles from the design tokens, a plain-text
alternative always, **a Tinylytics pixel whose path names the mail and
`utm_` tags on links into the site** (counts per mail, never per reader;
SES's own tracking stays off, no redirector). The jobs Lambda renders;
the message carries the rendered body; the relay's `templates.mjs` owns
transactional mail. The message is an object in the outbox, so SQS's
256 KB cap does not bound it: the queue carries only S3's notification.

Facts come from the readers the tools use, never re-derived
(`elixir_timeline`, `battles_performance`, `battles_opponents`,
`battles_decks`, `clans_series`, `clans_members_series`,
`clans_roster`, `war_history`, `elixir_collectors`, `elixir_coverage`).
Every report carries the coverage caveat; the numbers are honest only
with the note.

Links go to the paths that serve the page: a player's page at
`/home/player/<tag>` for every reader, a clan at `/clan/<tag>/feed` (Clan
for a reader in the clan; Clan sends anyone else to the clan
directory), Settings
under `/settings`, battles at
`/battle/<short id>`, cards at `/cards/<id>`. The manage link is
`/settings/emails`. A bulk mail never carries a magic link.

### Schedule and plumbing

EventBridge rules invoke the jobs Lambda (reserved concurrency one):
`collector_activity` on Sundays at 14:00 UTC, `digest_daily` every day
at 11:00 UTC, and `tracking_report` and `digest_season` on Mondays at
11:00 UTC (`MAIL_SCHEDULE` in `packages/mail/src/shell.mjs`, pinned to
the crons by test), and the collector upgrade and feedback-answer drain
every minute. The clan report, Arena week and milestone rules were
removed on 2026-11-12. `clan_actions_waiting`
is sent from Clan's morning run. Composers write to the email outbox; the
relay sends over SES. No editorial queue, model or brief-build rule exists.

## Per kind

### Retired 2026-11-12: `clan_report`, `arena_week`, `milestone`

The Monday clan report, Tuesday "Your week in the Arena" and the hourly
milestone note have no rule and no send path in `services/jobs/src/email/index.mjs`.
What they told that the digest keeps: a clan's finished race, joins,
departures and role changes (its clan part), the big firsts of the
reader and their alts, and card and badge counts (the reader's part).
What it does not: the war decks-used trend, per-member performance, the
Arena form line, opponents and decks; those are on Clan and Stats.
Their builders, renderers, specimens and the `clan_report_preview` op
went on 2026-11-13: a sent one's record shows the HTML archived when it
was sent (`mail/sent/`), so nothing renders a retired kind again. The
kind names stay in the label tables, `RETIRED_EMAIL_KINDS` and
`foldedOff()`; the `email_milestone*` tables went in migration 0256.

### The three digests: `digest_daily`, `tracking_report`, `digest_season`

The digest of the people you follow replaced the friends mail on
2026-11-12 (social slice 9, #767; Jamie's ruling is quoted in
`docs/DECISIONS.md`, "The digest is the one scheduled mail; leaders'
Actions mail stays apart"). On 2026-11-26 it became three emails at three
frequencies, each its own kind and switch (Jamie: "it is actually three
unique emails at three different frequencies ... I should be able to
select all or none of them"; `docs/notes/2026-11-26-three-digest-emails.md`):
the daily brief ("Daily brief", off by default), the weekly recap
("Weekly recap", the old digest's key, so its switch, opt-outs and old
unsubscribe links carry over; the HMAC covers the kind) and the season
recap ("Season recap"). One builder and one renderer serve all three;
the kind sets the span, title, footer and why-line.

**When** (`digestSlot` in `services/jobs/src/email/index.mjs`). Each kind
has its own EventBridge rule at 11:00 UTC, an hour after the game's
10:00 UTC reset (Jamie, 2026-11-13: "right after the weekly reset"; a
river race closes about 09:40 UTC, before it):

- `digest_daily`: every day; period key the UTC date.
- `tracking_report`: Mondays; a scheduled run on another UTC day sends
  nothing. Period key the UTC date.
- `digest_season`: its rule fires every Monday, and a scheduled run sends
  only within a day of a season's start (`seasonFromDate`,
  `@elixir-mcp/record/war-clock`: the first Monday at 10:00 UTC). Period
  key `S<id>` of the season that just closed.

An ops run for one account, or a forced one, ignores the day. The ledger
allows one issue per kind per period per account (`~m<ms>` on a manual
send, as elsewhere). On a rollover Monday a reader with all three on gets
all three: intended.

**The window** (`digestWindow` in `services/jobs/src/email/build-digest.mjs`)
is the day or week before the run, or the closed season from its start,
starting no earlier than that kind's last scheduled send
(`email_send.enqueued_at`, manual sends excluded; `lastDigests` per
kind), so no email tells an item twice. The three kinds are independent:
the weekly recap tells what the daily brief told.

**What it reads.** `buildTimeline` in-process over the reader's subjects
(`subjectsFor`: claims and clans with notify on), basis `observed` (what
the record learned since the last digest, so a battle captured late is
told once, never skipped), filtered before the cap to `DIGEST_KINDS`: the sittings
(`battle_session`, `session_standout`, 2026-11-16), `battle_highlight`,
the big firsts (`BIG_FIRST_KINDS`), clan moves and returns. Its cap is
`DIGEST_TIMELINE_CAP` (2000), not MCP's 150, so a busy week of sittings
never pushes a highlight out of the read. Card unlocks and badges stay a count (`progress`), as the
friends mail counted them. Attested facts never enter
(`services/jobs/test/digest-mail.test.mjs`).

**Plain posts and questions (2026-11-17).** When the existing combined
PostsEnabled/CommentsEnabled gate is on, Jobs reads `@elixir-mcp/posts`
with `visibleOnly`, `plainOnly` and `createdOnly`, then merges those items
with the recorded timeline before the existing per-person/people/byte
caps. This is the same canonical audience, two-way blocks, open reports
and attachment normalization as the app. Only posts created in `[from,to)`
enter; an older post edited in that window is not sent again. Battle posts
remain on the existing `battle_highlight` path and are not duplicated.
An account-only follow can contribute a bare post author without adding
that player to the game-record subjects. The digest does not infer Clan
membership as a new mail audience.

Stored post facts contain id, words, question and canonical cards/deck,
never comments, permissions or public-share tokens. New post and game
update facts retain `member_path`, built by the shared item-link helper:
an authenticated exact item destination whose read rechecks its current
audience. Every such item shows its original local day and time. Stored
facts lacking that path keep their existing post/battle link. No public
capability is created.
Deleted/hidden/reported/blocked posts are omitted at composition time.
As for existing mail, rendering, archive and outbox persist a snapshot;
queued or delivered HTML cannot be retracted by later moderation or
changes. Cadence, switches, ledger, no-empty rule and relay are unchanged.
Regression: `services/jobs/test/digest-posts.test.mjs`.

**What it says.**
- **From people you follow:** friends first, then whoever has the most
  to tell, then the busiest, at most twelve (`PEOPLE_CAP`), the rest
  counted. Each has their sittings, battles and record, their trophies,
  and up to three items (`ITEMS_PER_PERSON`), plain/battle posts first: a
  highlight is the timeline's sentence with the words carried apart and
  drawn as a quote; each item links the battle's public page when the
  record knows the battle. A highlight's share link is never carried.
- **Sittings (2026-11-16, `docs/notes/2026-11-16-digest-sessions.md`).**
  Each person's own sittings (`facts.player_tag`), the three with the
  most battles (`SITTINGS_PER_PERSON`, ties to the newest), told newest
  first, `more_sittings` counting the rest. The issue stores each as
  `{kind, at, facts, scores, deck, path}` (`digestSitting`: the facts the
  words are made from, never the timeline's sentence or a nickname), and
  the render says it with `@elixir-mcp/ui/session-story`, the module the
  web's session card uses: `sessionHeadline` linked to `path` (the
  session page, `sessionPathOf`; `sittingUrl` accepts only that shape),
  the figures, `sessionChips` and `modeChips`, and `deckCaption`. One or
  two battles (`compactSitting`) is one line. The deck's eight cards are
  drawn once a person, on their biggest sitting with a deck, from the
  mirrored art (`cardImg`, never altered). The reader's own sittings are
  not retold under You. A budget over the whole message (`digestPeople`,
  `DIGEST_BUDGET`, Codex on #1084) keeps a twelve-person digest under
  Gmail's ~102 KB clip: people are drawn in order, their sittings full
  (art for the first three) while the people drawn stay under 40 KB, one
  line each under 60 KB, then a count linking their page; past 75 KB a
  person's items are counted on the timeline too. Sizes are UTF-8 bytes,
  as Gmail counts them (Codex on #1085).
- **Each player once (2026-11-12).** Following a whole clan is common,
  so people are told only under themselves: a followed clanmate carries
  `clanmate: {tag, name}` ("In <clan>"), and a `clan_joined`/`clan_left`
  item whose clan has a clan part is told there, not again under the
  person.
- **Your clan:** each followed clan with news of its own (`clanNews`): a
  resolved race (place and fame, Colosseum named), joins, departures and
  role changes, as a headline and three bullets with the rest counted.
  A clan's battle count and gone-quiet are members' play and are not
  repeated here. An account made after 0205 follows its primary player's
  clan automatically (`followPrimaryClan`), so a new member gets it.
- **You:** your items and progress, and each alt that played or has a
  first, with its items and progress.
- **Never empty:** null (no mail) when no one followed played or posted,
  the reader has nothing, and no clan part would send. A clan part alone
  sends a weekly or season recap; a daily brief only when a race finished.
- **The fold (`foldedOff`).** A reader who had turned `clan_report` off
  never gets a digest for clan news alone; one who had turned
  `arena_week` off gets alts as a name and battle count, as before. No
  one gets more mail than before the merge; a digest off stays off. The
  clan news switch is one for all three digests.
- Names link to the player page (`playerDoor`, `/home/player/<tag>`),
  for every reader.
- Everything a person typed (names, nicknames, words) is escaped at the
  render (`packages/mail/test/hostile-names.test.mjs`).

The subject names no one: "Your week in Elixir: 3 people you follow, 41
battles"; with only clan news it names the first clan. The preheader leads with the first highlight's words.

`packages/tools/src/friends-week.mjs` still builds Home's Friends; the
mail no longer reads it.

### `collector_activity`: Sunday, plus upgrade notices

Only accounts with a collector. The week is `lastCollectorWeek`
(`services/jobs/src/email/week.mjs`): Saturday 00:00Z to Saturday 00:00Z,
sent Sunday 14:00Z (`MAIL_SCHEDULE`); key `<ISO week of the Saturday>c`;
label Saturday to Friday (`docs/notes/2026-10-12-w3-collector-week.md`).
`buildCollector` reads the collector ledger for it: fetches, bytes,
check-ins and quiet stretches, the fetches that added to the record
(`adding_fetches`, `new_facts > 0`) and the tier (#539; points and
credits are retired). Never empty: a silent collector is the report. It reads `RELEASE_SIGNED_SQL` and `signatureState` from the
collector-door package for each collector's release and signature state.

**Upgrade notices** (`services/jobs/src/email/collector-upgrades.mjs`,
migration 0200) ride `collector_activity`'s preference and unsubscribe
token. The door's one statement locks the gateway, updates a door-only
version baseline and journals a changed version atomically; the first
reported version sets the baseline without an event. The minute job
`{collector_upgrades:true}` drains at most 100 pending events. Only a
strictly higher released version (`vX.Y.Z`, `isUpgrade`) sends;
downgrades and unknown or dev transitions are terminal skips, and a
re-upgrade after a rollback is a new event. Approval, person kind,
current ownership, revocation and preference are checked before
composing. An available release is never announced as installed.

**Answers to feedback** (`feedback_answer`; what the filer gets is
`/docs/email`): `runFeedbackAnswers` in
`services/jobs/src/email/feedback-answers.mjs`, on the minute rule
(`{collector_upgrades:true, feedback_answers:true}`) after the upgrade
drain. Facts: the `account_feedback_responded` item (`answerItem`,
`mailFacts`) through `accountWindowItems` and `digest`
(`services/jobs/src/email/digest.mjs`; #536 stage 2,
`docs/notes/2026-10-13-w3-feedback-item.md`). Journal:
`feedback.response_mailed_at` (0204), `markHandled`. Settle:
`SETTLE_MINUTES`. Gates: `response_seen_at`, the response's words, the
`account_email_pref` row, the account's kind, status and owner flag.
Issue key `feedback-answer/<id>/<responded_at>`. Fixture:
`feedbackFixture` (`services/jobs/test/digest-fixture.mjs`).

**Your 2026 is ready** (`year_recap_ready`, 2026-12-06;
`docs/notes/2026-12-06-year-recap-mail.md`): `runYearRecapMail` in
`services/jobs/src/email/year-recap-mail.mjs`, by hand only
(`{"year_recap_mail": {"dry_run": true|false}}`, `{preview_account}`;
docs/OPERATIONS.md, Year recap mail). Facts: `readYearReady`
(`packages/record/src/year-recap-ready.mjs`), the same read as Home's
card. One issue per account (period the year, subject the account id);
`year_recap_notice` (0327) is the sent marker and the bell's line, written
for every account with something to show, mail or not. Renderer:
`yearRecapReady` in `packages/mail/src/render.mjs`.

**Every email** writes its own row (`kind = 'all'`, 0327) beside the
kinds' rows; every recipient read goes through `emailOnSql`
(`packages/mail/src/prefs.mjs`): the kind's row, else off when `all` is
off, else `emailKindDefault`. So a kind added later starts off for a
person who turned every email off.

**The activity mail** (`activity_today`, "Cheers on your play",
2026-11-16; `docs/notes/2026-11-16-reach-you.md`): `runActivityMail` in
`services/jobs/src/email/activity-today.mjs`, on its own hourly rule
(`ActivityMailRule`, `{"activity_mail": true}`, minute 7; the stack
parameter `ActivityMail=off` disables it). Each run mails the accounts
whose local hour (`account.timezone`, UTC when unset or unknown) is
`ACTIVITY_HOUR` (18). Candidates: person accounts with the switch on
whose own verified players had another person's cheer
(`timeline_cheer.subject_tags`, 0280) or a person's friend claim in the
last day. Facts: the bell's own read, `readAwayActivity`
(`packages/tools/src/activity/bell.mjs`), with `since` the latest of
`bell_seen`, the account's last activity mail and a day ago; counts per
item and per own player, never who. A cheered sitting links its session
page (`session_path`, 2026-11-16), before any battle. Nothing new, nothing
sent. Issue:
period key the local date, subject key the account, so one a day. The
switch's default is `ACTIVITY_MAIL_DEFAULT_ON` in contracts
(`emailKindDefault`), read by the candidates' query and
`GET /api/me/email`.

`collector_release_note` stores the GitHub notes and URL from the
verifying naming script, plus an optional maintainer `--reason=`. It
describes the release's purpose, never a host's installation mechanism.

Each event keeps one send UUID. Enqueue conditionally creates that UUID's
outbox object, so an accepted enqueue followed by a failed send-ledger
write retries safely. The relay claims
`mail-delivery/collector-upgrade/<send_id>.json` before SES; a completed
receipt suppresses duplicates even when deleting the outbox fails.
Definitive SES 4xx rejections release the claim for queue retries;
ambiguous transport failures and crashes leave a pending claim and fail
closed. Only these sends make one SES SDK attempt (no hidden SDK retry
after uncertain acceptance). An uncertain claim reaches queue failure/DLQ
handling: inspect `mail_sent` by send UUID and SES events before deciding;
never blindly delete a pending claim and resend. Receipts hold only state
and the SES message ID.

The IAM-only jobs replay payload is
`{collector_upgrades:{account_email,replay:[{gateway_id|gateway_name,from_version,to_version,observed_at,evidence,release?}],apply:false}}`.
It accepts 1–10 proven historical transitions of that owner's
non-revoked collectors. Dry-run validates ownership; `apply:true` creates
labelled historical-test events without changing live collector versions,
deduplicated by collector/from/to. Optional `release` needs an exact
collector GitHub release or compare URL and stays on the test event.
Subject and body say historical test. No force bypass exists.

### `clan_actions_waiting`: on demand, after Clan's morning run

Never on a fixed day: Clan's engine (`packages/clan-engine/src/mail.mjs`)
composes "actions waiting for you" for each person who can act on an
open action, only when something became theirs since their last email
(nothing waiting, nothing sent), listing everything
waiting newest first with the new ones marked (at most 10 lines, the rest
counted). `sendActionsMail` (`packages/mail/src/clan-mail.mjs`) finds the
account whose verified claim is that player, checks the player is in the
clan today and the switch is on, and sends at most one per clan per
account per UTC day under a lock. The jobs Lambda calls it in process;
nothing else sends it (the JSON API's mail door went in 4.0.0). The lines are plain text the renderer escapes; the link must
lead to Elixir's own origin (or Drop's: `FIRST_PARTY_ORIGINS`).

## Send ids and the record

- `email_send.send_id` is the row's identity, minted in `deliver` before
  the render so the footer carries it ("Mail <first 6>", the whole id in the link); the relay
  logs one `mail_sent <kind> <send_id> <issue_key> <ses message id>` line
  per product send, never the recipient.
- The rendered mail is archived under
  `mail/sent/dt=<day>/send_id=<id>.json.gz` (`archive.mjs`) before the
  enqueue; a failed write logs and sends anyway. The archive bucket's
  `mail-sent-expire` rule deletes a body a year after it was sent, and
  `mail-sent-purge-expired` its noncurrent version a day later, the same
  year the retention trim keeps the `email_issue` and `email_send` rows a
  record is opened from (DECISIONS, 2026-11-13).
- Web: `GET /api/me/email/sends` and `/api/me/email/sends/<id>` (own sends
  only; the pixel stripped, so reading a record never counts as an open). The
  record is at `/settings/emails/<id>` in a sandboxed no-script
  frame, with "Report a problem with this email" filing feedback with
  an `email` ref (`feedback_ref`, 0204; `feedback.send_id` is still
  written for one release).
- The footer links the record by id and, with `?report=1`, straight into
  feedback. Those links carry the mail's `utm_` tags: a send id is a
  product identifier, not a tracking identifier (`docs/DECISIONS.md`).
  `apps/web/src/analytics.js` reports a record page without its id.
- Maintainer side: `GET /api/admin/email/sends` and `/<id>`; Settings ▸
  Admin ▸ Emails (`send-record.mjs`, shared with the person's routes).
  Opens stay in Tinylytics.
- Badge names: `packages/record/src/badge-names.mjs` serves the badge as a
  player says it beside the identifier (timeline `badge_label`, tool
  `label`, the mails' text).

## One shell for every mail

`packages/mail/src/shell.mjs` wraps every mail Elixir sends, the relay's
sign-in code, welcome and operator notices included:

- **Masthead:** the logo PNG (`apps/site/src/assets/mail/elixir-48.png`
  and `-96.png`) and the wordmark "Elixir", with a plain label naming the
  product (`MAIL_SOURCE`: Home · Digest, Collectors · Sunday,
  Clan · Actions, Account · Feedback, and the retired kinds' labels for
  their old records, Account · Sign in and Welcome, Console · Notice). The
  logo has `alt=""`.
- **Images:** https PNGs on elixir.poapkings.com only, never a data URI
  and never Supercell's CDN. Every content image carries alt text, which
  is what the text part prints. `packages/mail/src/cards.mjs`'s
  `cardAsset(id, form)` names the mirror's one file for the card and
  form, a byte-identical copy of Supercell's icon (never resized or
  altered; the image's width and height size it), and an Evo or Hero the
  mirror lacks draws the base card, decided at compose time
  (`resolveCardArt`, from the jobs Lambda's look at the site bucket).
  Every image has its width and height set.
- **Footer:** why the mail came and when the next one does, in the
  reader's own zone (`MAIL_SCHEDULE`); on a bulk kind the manage link
  and the turn-off; the send id with its record and feedback links; the
  disclaimer. Transactional mail has no turn-off.
- **Palette:** `#121218` ground, `#1c1b23` panel; wins blue and losses
  rose; violet actions, gold brand and verified-player name checks.
- **One preheader:** each renderer hands the shell the preheader it
  returns.
- **Layout:** one content panel, normal-case section headings and fluid
  rows. Coverage is an unboxed note with a left rule. The footer separates its reason,
  preferences, record links and wrap-safe send id. HTML has one primary
  button without a duplicate printed URL; the text alternative carries
  its destination.
- **Preview:** `node packages/mail/scripts/preview.mjs` renders every
  specimen in `scripts/preview-cases.mjs` into `packages/mail/.preview/`
  (gitignored), pixel stripped. `--out <dir>` chooses another output
  directory. Product text is derived from the HTML; service text is the
  relay's actual returned text, never a substitute derived for preview.
  Specimens include all active kinds, collector upgrades and historical
  tests, sparse digests, questions and
  every operator-notice category. `apps/web/e2e/mail-layout.spec.ts`
  checks them at phone, tablet, desktop and landscape widths with images
  blocked, without sending or loading a tracking pixel.

Every figure a mail shows is one a tool returned; what a board drew that
no tool returns is left out, not estimated.

## The Settings page

Settings › Emails (`apps/web/src/views/account/EmailPage.jsx`):
the scheduled kinds (the three digests, each its own switch, then their
Clan news switch, then collector activity) as rows showing when each
arrives in the account's zone,
the three event kinds below them, the last
four sends beside them, and an Every email switch at the top. The page
computes no schedule of its own: `GET /api/me/email` returns, per active
kind, `product` (`MAIL_SOURCE`), `sends` (`{weekday, time, zone, every}` from
`mailSendTime`, the footer's function, `every` one of day, week or
season; null for the event kinds),
`last_send_id` and `applies` (the activity mail applies with a verified
own player). An absent row is the kind's default (`emailKindDefault`).
and a top-level `clan_part`. Every email is on only when all of them are,
and writes `"all"`.

## Not built

- Local-morning delivery: the digests send at 11:00 UTC and collector
  activity at 14:00 UTC.
