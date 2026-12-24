---
slug: limits
title: "Limits"
description: "Every quota and rate limit in one table, with the exact refusal each produces: the hourly bucket, daily tool calls, live fetches, slots, OAuth registration, sign-in codes, the collector door, Sign in with Elixir's GET /api/v1/me and Clan's model."
section: protocol
order: 4
navTitle: "Limits"
icon: gauge
lede: "Calls per hour, calls per day, live fetches, and what a role changes."
reviewed: "2026-11-28 website reads: their own hourly bucket, not in the call log; 2026-11-13 JSON API 5.0.0, GET /api/v1/me alone; 2026-11-11 a player slot is spent only when Elixir records the player because of you (#760); 2026-10-12 collector credits and bonus slots retired, the upgrade request removed; 2026-10-08 against contract 11.5.1 and JSON API 3.1.0"
callout: ["Open it at Settings › Usage and limits", "/settings/usage", "Open Usage and limits"]
---

# Limits

Roles set the numbers; this page lists where each one is enforced and what a
refusal looks like. The per-role numbers are on [Roles](/docs/roles).

## Windows and resets

| Kind | Window |
|---|---|
| Hourly buckets | fixed clock hour, UTC; not sliding |
| Daily quotas | UTC date; reset at 00:00 UTC (`meta.quota.resets_at`) |
| Slots | counted live against the account under a lock |

## The table

| Limit | Applies to | Bucket | Max | Refusal |
|---|---|---|---|---|
| MCP calls per hour | every credential on the door, keyed by the person whose connection made the call: every app you connect shares your one bucket. Counts `tools/call`, `resources/read`, `prompts/get` and any method the door does not serve; connecting is not counted: notifications, `initialize`, `ping` and the `*/list` methods are authenticated and answered without spending the hour | `mcp#<principal>`, or `mcp#token#<key>` for a key with its own ceiling | 300 (per-token override possible) | HTTP 429 in the standard error envelope, `error.code` `quota_exceeded`, naming the ceiling that applied, with `meta.request_id` and a `Retry-After` giving the seconds left in the hourly window |
| Website reads per hour | your own reads on the website: opening your Timeline, Find, player pages and Stats. A guard against runaway use, not a quota | `web#<account>`, the website's own: your MCP clients never spend it, and your website reads never spend theirs | 300 | HTTP 429 `{"error":"rate_limited"}` |
| Tool calls per day | every `tools/call`, billed before the tool runs (a failed call still counts) | `mcpday#<account>` | role `mcp_calls_per_day` (the role read now) or the account override; owner/admin unlimited | JSON-RPC `-32029` over HTTP 200: "Daily tool-call quota reached (N per day). It resets at midnight UTC." No `meta.quota` on this reply. |
| Website reads per day | Find, player pages and Stats | none: your own reads on Elixir's website spend no daily tool-call quota, and neither do Clan's reads or `GET /api/v1/me` | no daily ceiling; none of them is in the call log or on Usage | never refused for the day; the website's hourly bucket above still applies |
| Live fetches per day | `live_fetch`, and `live: true` on {{ tools.liveFlagNames }} | `liveday#<account>` | role `live_fetches_per_day` or the account override; owner/admin unlimited | tool error `quota_exceeded`: "Live-fetch quota reached (N/day for the <role> role)." |
| Live fetches, fleet-wide | every new live read (the live lane, a card first seen in a deck) | the one global bucket the scheduler plans from | one token per new live read, from the same bucket scheduled collection spends; it accrues at the fleet's rate (1 request per second by default), settles at each scheduler tick, and banks at most 300 seconds' worth | nothing is queued and nothing is charged against your own quota: `live_status` `pending` with `retry_after_s` at the next scheduler tick and a note saying the budget had no room |
| Player slots | `elixir_follow_player`, `POST /api/claims` | live count of the players Elixir records because of you; a player it already records for another reason is free ([What a player slot costs](/docs/recording#what-a-player-slot-costs)) | 50 (member to partner); override `max_player_recordings`. A role lost, or a free player's reason gone, leaves what you follow in place; only the next add that would take a slot is refused, never queued | MCP: `quota_exceeded` "All N of your player slots are in use (U of N). Following a player Elixir already records stays free: ..." Web: HTTP 429 with the same message, `used` and `limit` |
| Clan slots, the clan only (`activity`) | `elixir_follow_clan`, `POST /api/me/clans` | live count per scope | 1 / 1 / 3 / 10 | `not_entitled` "The <role> role has no activity-scope clan slots" or `quota_exceeded` "Your activity-scope clan slots are full (N for the <role> role)." Web: HTTP 429 |
| Clan slots, every member (`comprehensive`) | same | same | 0 / 1 / 3 / 5 | same wording with `comprehensive` |
| OAuth client registration | `POST /oauth/register` | `dcr#<ip>`, `dcr#global` | 20 per hour per address; 5,000 per day in total | HTTP 429 `{"error":"temporarily_unavailable"}` |
| Sign-in emails (OAuth) | `/oauth/authorize` step one | `auth#from#<network>`, `auth#<email hash>#<network>`, `auth#<email hash>`, `auth#new` | per hour: 5 to an email from one network, 20 to that email in total, 20 from one network, and 200 in total to emails with no account; all shared with the website's sign-in. A network is an IPv4 address or an IPv6 /64; a +tag, and dots at Gmail, count as the same email | the page says the limit was reached; no mail is sent |
| Sign-in emails (website) | `POST /api/auth` | `auth#from#<network>`, `auth#<email hash>#<network>`, `auth#<email hash>`, `auth#new` | per hour: 5 to an email from one network, 20 to that email in total, 20 from one network, and 200 in total to emails with no account; all shared with the OAuth sign-in. A network is an IPv4 address or an IPv6 /64; a +tag, and dots at Gmail, count as the same email | HTTP 200 with `limited: true` and a message saying the limit was reached; no mail is sent |
| Sign-in email check | both sign-in emails above, by their page's Cloudflare Turnstile token | per token | one token serves one email address for five minutes and three emails | a send with no token is refused before it counts: HTTP 403 `turnstile_failed` (website), or the OAuth page returns to its form, each saying "We couldn’t confirm you’re not a bot. Reload the page and try again."; a token Cloudflare fails gets no email |
| Sign-in code attempts | code verification | per pending code | 5, then the code is dead | HTTP 400 `{"error":"invalid_or_expired","reason":"attempts_exhausted"}` (website); the OAuth page says "Too many attempts on that code" |
| Wrong sign-in codes, per email | code verification at both doors, read before the code is looked at | `code#<email hash>#<network>`, `code#<email hash>` | 20 per day from one network, 100 per day in total, shared by the website and the OAuth sign-in; then no code is accepted until the next day (UTC), and the link in a sign-in email still works | HTTP 400 `{"error":"invalid_or_expired","reason":"too_many_tries"}` (website: "Too many wrong codes today. Use the link in the email, or try again tomorrow."); the OAuth page says "Too many wrong codes today" and to try again tomorrow |
| Verification starts | `POST /api/me/verify` | `verify#<account>`, `verify-tag#<tag>` | 5 per hour per account; 5 per hour per tag | HTTP 429 `{"error":"rate_limited","message":"At most 5 verification starts an hour."}` |
| Verification live reads | an open challenge's battle-log checks | `verify-read#<tag>`, the current clock hour and the 23 before it | 120, whoever's challenges asked; removing and adding the player again does not reset it | none: the challenge stays open and the check waits for the player's regular recording |
| First reads of added players | the one live read of a profile, and then of its battle log, when you add a player (`elixir_follow_player`, `POST /api/claims`) | `firstread#<account>` (profiles) and `firstbattles#<account>` (battle logs), UTC date | one of each per player slot a day (your slot ceiling above); owner/admin unlimited; a tag read or queued already costs nothing | none: the player is added and recorded, and the read refused comes with the scheduler's next round instead of within a minute (`first_read: false` when it is the profile's) |
| Feedback | `elixir_send_feedback`, a signed-in page's form | none | message 1 to 8,000 chars (the refusal says how long it was) | never metered beyond the daily call quota |
| Collector door, work | `/api/collector/lease` and `/submit` | `collector-work#<gateway>` | 10,000 per hour | HTTP 429 with `retry-after` and `{"error":"rate_limited","scope":"work","limit_per_hour":10000,"retry_after_s":N,"hint":"…"}` |
| Collector door, config | `/api/collector/config` | `collector-config#<gateway>` | 120 per hour | same shape, `scope: "config"` |
| Collector outstanding leases | `/api/collector/lease` | per gateway | 2 unsubmitted | HTTP 429 `{"error":"lease_cap","hint":"At most 2 unsubmitted leases; submit or wait 90s."}` |
| Collector drain ("quarantine") | lease expiry | `missed_streak` | 10 expired leases in a row | HTTP 409 `{"error":"quarantined"}`; the collector drains and the maintainer is told |
| Sign in with Elixir, per hour | `GET /api/v1/me` by a person's OAuth grant | `rest-person-hour:<account>` | 600; a first-party client (a family app's provisioned client) is not metered | HTTP 429 problem `rate_limited`, `Retry-After` to the top of the hour |
| Batch size | `players_names` | per call | 1 to 100 tags | tool error `bad_request` |
| Query budget | the analytical reads (`clans_standings`, `war_history`) | per call | up to 18 seconds of database time, shortened when the function has less time left | tool error `query_timeout` with a retry hint and `meta.request_id`; no partial aggregation (see [Protocol](/docs/protocol#errors)) |
| Read deadline | every other read-only tool, on MCP and on Find and player pages | per call | the function's remaining time less 1.5 seconds (about 23 seconds on MCP, 17 on the web door); a read waits at most 5 seconds for a lock | the same `query_timeout`; a write is never raced, so a retry cannot double-apply it |
| Your own battles on opening Elixir | the app's own ask (`POST /api/me/refresh`) when it opens, comes back after five minutes, or you tap the freshness chip, your own player page or a battle you could post about; your verified players only, three at most, a log read in the last two minutes skipped | `own_refresh_at` on the account (one ask per five minutes, every tab and device together); `refreshday#<account>`, UTC date; the one global bucket | one ask per 5 minutes; reads a day the size of your live fetches a day (20 / 100 / 250 / 1000, owner/admin unlimited), never from that quota itself | none: `queued: false` and each player `skipped` with `retry_after_s`, and the page shows what Elixir already has |
| Another player's battles, read now | the player page's **Check for new battles** on a player who is not one of your verified players (`POST /api/me/refresh` with `player_tag`); a log read in the last two minutes, or a read already on its way, spends nothing | `refreshone#<account>#<tag>` (two-minute slots), `refreshother#<account>` (the clock hour), then `liveday#<account>` and the one global bucket | one ask per player per 2 minutes; 10 reads an hour and each one of your live fetches a day (owner/admin unlimited, as their live fetches are) | none: `queued: false` and the player `skipped` with `retry_after_s`; the button says "Try again in N min" |
| The page player's profile, on a tap | the same button, tapped (`tap: true`), on anyone's page, your own included, and only when the battle-log read went ahead (fresh or on its way); a profile read in the last ten minutes, or one already on its way, spends nothing; the app's automatic asks never read a profile | the one global bucket only: no `refreshone#`, `refreshother#`, `liveday#` or `refreshday#` of its own | one read per player per 10 minutes, inside the route's 60 asks an hour | none: the player's `profile` is `skipped` and the battle-log answer is unchanged |
| Response size | every tool result | per call | 48,000 characters | `result_too_large` "Result is N characters; the cap is 48000.", with a hint naming the arguments that narrow it (see [Protocol](/docs/protocol#the-response-cap)); `live_fetch` refuses a battle-log path with the same code before spending the lane |
| Audit argument size | the call log | per call | 4,000 bytes | arguments are trimmed in the log only; the call is unaffected |
| Clan model drafts per day | a clan's own model key, used by its leader and co-leaders: the words on an Action, the recruiting pitch, and a preview of the activity channel's editor | per clan, UTC date | 20 | HTTP 429 `{"error":"model_daily_limit","per_day":20}`; the page says to try again tomorrow |
| Clan Discord editor runs per day | the clan's activity channel edited by its own model ([Clan policy](/docs/clan-discord#the-clans-activity-in-discord)); a run hands the model up to 12 stories and is one to three requests (up to six read-only lookups in each of the first two rounds, then its answer); on Claude Sonnet 5.5 at Anthropic's list prices a run is about 1 to 3 US cents, often under a cent a story (an estimate: the key's use log has each request's tokens) | per clan, UTC date, counted apart from the drafts | 50 runs | none: the stories are Elixir's own until the day turns |
| Clan monthly spend cap | every use of the clan's model, drafts and the editor's runs alike, priced from its tokens at Anthropic's list rates (an estimate, not the bill) | per clan, UTC month; kept when the key is replaced | none until the leader or a co-leader sets one, $0.01 to $1,000; a draft that starts under it may finish a little over | a draft: HTTP 429 `{"error":"model_spend_cap","spend_cap_usd":N,"spend_usd":N}`; the editor: Elixir's own stories |

## Reading your balance

`meta.quota` rides every tool result that has a meta envelope:

```json
"quota": { "calls": { "used": 41, "max": 500, "remaining": 459 },
           "live":  { "used": 2, "max": 20, "remaining": 18 },
           "resets_at": "{{ build.nextResetAt }}" }
```

`max` and `remaining` are `null` when unlimited; `calls.max` is your
role's daily calls (collectors add no credits). The balance is described
after the call, so a live fetch the
call made is already counted. Usage shows the same numbers, broken out by connection.

## What is deliberately unlimited

Reads of recorded game data are bounded only by the daily call quota, never by
role or by subject. Your own reads on Elixir's website, Find, player pages
and Stats, are not bounded by the daily quota either: only the website's own
hourly limit applies to them. Feedback has no limit of its own. The daily counter fails open:
if the quota store is unreachable, active accounts keep working.

## Retention windows

| Data | Kept |
|---|---|
| Recorded game history (battles, daily readings, clan membership, war weeks, timeline moments) | one year from when it happened, then deleted |
| Raw API payloads | archived to S3 at admission and deleted there a year later; the latest per subject stays in the database until a year after it was last fetched |
| Call log rows, one per MCP call (the tool, when, which credential and client, the country it came from, its address and arguments, and how the call went); your own reads on the website and `GET /api/v1/me` have none | 28 days |
| Credential refusal counts | 30 days |
| Timeline game-moment ledger | one year; a timeline read reaches back one week |
| Your account's history (account events, the list of mail sent to you, answered feedback, cheers, finished claim checks) | one year |
| The days you used the website while signed in: one mark a day, with no page, time or address | one year |
| Saved request and response bodies of tool calls | 28 days (S3 lifecycle expiry, the same clock as the call log row the website finds them through) |
| OAuth tokens | 90 days past expiry (grant life is 90 days) |
| Website sessions | 90 days absolute, 30 days sliding; the address a session was last used from cleared 30 days after that use; rows purged 30 days after expiry |
| Sign-in codes | 15 minutes live; rows purged 30 days after expiry |
| Rate-limit counters | 7 days |
| Job ledger | done 7 days, dead 30 days |
| Discord post records (each post, edit or skip to a Discord channel, what Discord answered, and the one read-back a day later) | 90 days |
| A clan model's editor runs: the run's record, and its raw inputs and answers | 90 days for the record; 30 days for the raw inputs and answers (S3 lifecycle expiry) |
| Database backups | about a week, rolling; something cleared above can stay in a backup for a few more days |
