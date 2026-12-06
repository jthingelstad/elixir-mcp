# 2026-12-06 — "Your 2026 is ready": the one mail, the bell, Home's card

The fourth slice of "Your 2026 in Elixir": telling people their year is
ready, once, on 2026-12-27 (Jamie's date), through three doors that read
one thing. With it, three fixes to the earlier slices and a fix to Every
email. Migration 0327.

## What ships

- **One read**, `packages/record/src/year-recap-ready.mjs`
  (`readYearReady`): by key only, the account's own claims, each own
  player's open membership and the stored `year_recap` rows. Its shapes:
  `leader` (own player's recap, its clan's recap, and that verified player
  leads or co-leads it), `member`, `player` (no clan recap), `following`
  (no own player with a recap, followed players with one: a parent's
  account; up to three on the card, five in the mail, most battles first)
  and `none`. The block's player is the primary when it has a recap, else
  the first alt that does; every other own player with a recap is one
  line. Two or three facts per player (battles, with "since" when the
  first battle was after January; game modes; best trophies or the
  climb), one sentence per clan (war weeks, first places). Facts only.
- **The mail**, kind `year_recap_ready` (bulk class, on by default),
  "Your 2026 is ready" (a parent's: "Their 2026 is ready"). The usual
  shell: footer, disclaimer, one-click unsubscribe, text from the HTML,
  one pixel per kind and year (counted per mail). No Discord button (the
  design sketched one; the brief left it out). The leader's line points
  at the year's last card, Share. Each account's mail is its own issue
  (period the year, subject the account).
- **The op**, `{year_recap_mail: {dry_run: true|false}}` and
  `{year_recap_mail: {preview_account}}` on the jobs function, by hand
  once (docs/OPERATIONS.md, Year recap mail). Accounts in id order, 200 a
  batch, stopping 90 s before the deadline; `year_recap_notice` (0327) is
  the sent marker, so a rerun carries on and tells no one twice; a mail
  sent by a run that stopped before its notice is found in the mail
  ledger and not sent again. Skips: `mail_off` (still noticed),
  `nothing_to_show`, `already_sent`.
- **The bell**, "Your 2026 in Elixir is ready", from the notice, so an
  account with every email off still gets it. It rides the Stamps'
  statement (`readStampLines`), adding no query.
- **Home's card**, `year_recap` on `GET /api/me/home` from 2026-12-27
  through 2027-01-31 (UTC days), absent outside that window or with
  nothing to show; dismissible per account and year in the browser, like
  the clanmate notice (`YearRecapCard.jsx`).

## Every email off, for a kind born later

"Every email" wrote one off row per kind active then, so a kind added
later took its default and mailed people who had turned everything off
(0280 patched it once, for the activity mail). Now Every email also
writes a row of its own, kind `all`, and every recipient read honours it
for a kind with no row (`@elixir-mcp/mail/prefs`, `emailOnSql`: the
kind's own row, else off when `all` is off, else the kind's default);
Settings › Emails reads the same rule. 0327 writes `all` off for the
accounts found as 0280 found them: off rows for all four kinds Every
email has written since 0137 (`tracking_report`, `collector_activity`,
`clan_actions_waiting`, `feedback_answer`) and no row switched on. A
person who turned those four off one by one is treated the same. How
many accounts that is in production was not read (no live access from
this change).

## Fixes to the earlier slices

- **Donations across a leave and a rejoin.** A clan member's donations
  were a rise over every reading in the year, so a member who left and
  came back counted the gap (the game resets donations when you leave).
  They now count within each stay only (`donatedInStays`), for the
  member's line and Your part; a reading on a day one stay ends and
  another starts is dropped as ambiguous.
- **Clans no longer starve.** The nightly run did every player before
  any clan, so a night out of time reached no clan. It now takes turns,
  one batch of players, then one of clans.
- **A clan's year for people outside it.** `/clan/<tag>/2026` drew Clan's
  layout, which sent a reader not in the clan to their own clan (or the
  directory). A year path now draws the year for any signed-in reader, at
  the same address the shared link's Open in Elixir uses, with no Your
  part and no clan tabs.
