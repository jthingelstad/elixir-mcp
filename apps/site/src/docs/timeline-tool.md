---
slug: timeline-tool
title: "The timeline tool"
description: "The elixir_timeline tool: its windows and pointers, who is a subject, the items and entries it returns, a routine that uses it, and polling cheaply."
section: protocol
order: 5
navTitle: "The timeline tool"
icon: rss
lede: "elixir_timeline for your own agent: subjects, items, entries, routines and polling."
---

# The timeline tool

## `elixir_timeline`

| Argument | Type | Default | Notes |
|---|---|---|---|
| `from` | string | your read pointer, else 24 hours ago | EXCLUSIVE: items after it, by the window's `basis`; an ISO instant, or `YYYY-MM-DD` at local midnight in your timezone; at most a week back: an older one reads from a week ago ([One week back](#one-week-back)) |
| `to` | string | now | INCLUSIVE, compared at the millisecond served; an ISO instant, or a date covering that whole local day; a `to` a week ago or earlier is refused |
| `basis` | `occurred` \| `observed` | `observed` for a poller, else `occurred` | what the window bounds ([Two kinds of window](#two-kinds-of-window)): `occurred` is what HAPPENED in it, `observed` what the record LEARNED in it. A poller is a read with a `reader`, a read from the stored pointer (no `from`), or one passing `mark_read: true` |
| `days`, `weeks` | integer | none | the last N days or weeks ending now: sugar for `from` |
| `season` | string or number | none | one season's span (`current`, `previous`, `2026-08` or `135`), to now while it runs, as on every windowed tool; held to the week like any window, so a season that ended more than a week ago is refused, and `from`/`to`/`days`/`weeks` given win over it |
| `mark_read` | boolean | `true` on an `observed` read | move the read pointer (the reader's, or the account's) to this window's end. An occurred read never moves a pointer, and asking it to (`mark_read: true` with `basis: occurred`) is refused |
| `reader` | string | none | this consumer's own pointer, by a short name (`^[a-z0-9][a-z0-9-]{0,31}$`): an omitted `from` reads since it, `mark_read` moves it, `read_to` reports it; the account's unnamed pointer and every other reader's are untouched |
| `sections` | string[] | all | keep only items and entry sections in these sections |
| `kinds` | string[] | all | keep only items of these kinds (the table below, or `account_*`); entries are untouched. A consumer that wakes on a few kinds reads only those |
| `limit` | integer | none | 1 to 500: the newest N items, after the filters; never moves a pointer ([One week back](#one-week-back)) |
| `player_tag` | string | none | keep only items about this player: their moments and sessions, and on a clan's timeline their member moments and sessions; applied before the cap; never moves the read pointer |
| `evidence_item_id` | string | none | one visible item's `id` (`tl_` and 20 hex characters): read that item's recorded games instead of the feed ([Recorded evidence](#recorded-evidence)); pass the original `from` and `to`. Never moves any read pointer |
| `evidence_offset` | integer | 0 | 0 to 10,000: where the page of games starts |
| `evidence_limit` | integer | 25 | 1 to 25 games per page |
| `expected_evidence_version` | string | none | the item's `evidence.version`; required after the first page, so a page never shifts under changed evidence |
| `skip_empty` | boolean | `false` | for polling: a window with no item this read's `kinds` would keep is answered without reading the subjects, so `timeline`, `entries` and `quiet` are empty and `entries_skipped` is `true`. The pointer, `next_cursor` and `meta` move as on any read ([Polling cheaply](#polling-cheaply)) |
| `verbosity` | `full` \| `compact` | `full` | compact keeps items (without `follow`), entry summaries and player notables, and drops entry sections including clan standouts |
| `timezone` | IANA zone | the account's | for date-only bounds and each item's `local` |

Response: `{ window: { from, to }, read_to, timeline: [...], timeline_more,
timeline_more_to, entries: [...], entries_skipped, quiet: [...], subjects,
next_cursor, has_more, notes, docs, meta }`.

- `timeline` is **newest first** by `sort_at`, like a newsfeed: when the
  story happened (a session's last battle, else `at`). `applied.basis`
  says what the window bounded.
- `next_cursor` is always `window.to`. Pass it back as `from` to continue
  from the present.
- **A busy window keeps its newest.** Past the 150-item cap (or the
  response's size budget), `timeline` holds the items after the newest one
  left out (by the window's basis), and the older ones are counted, not served: a
  reader catching up after days away lands on what is happening now, and
  the entries still summarize the whole window. To read the older items
  on purpose, pass the same `from` with `to` at the cut, which the note
  names and `timeline_more_to` carries (`null` when nothing was cut), the
  same `basis`, and `mark_read: false`.
- A query timeout or an oversized MCP result leaves your pointer where it was. Retry the same window.
- `read_to` is your pointer after this call. With `mark_read: false` it is
  unchanged: that is the dry run. It is `null` until something has been
  marked read on the account; the default window is then the last day.
- `has_more` is `true` when the cap cut the window. `timeline_more` says how
  many older items this call's filters would have shown that it left out.
- `meta.timeline_pending` on any response counts subjects of yours the
  recorder has admitted something for since the oldest named reader's
  pointer when any reader has marked in the last 30 days (a reader silent
  longer is dead and no longer counts), else since the account's own.

### Plain posts and questions

Your connection also reads visible posts
and questions from their existing Timeline audience: their own posts,
the players they follow with notifications on, and accounts they follow.
Use `kinds: ["post"]` or `sections: ["posts"]` to read the whole post with
`facts.battle` for an attached battle. It contains the battle ID, game time,
mode group and outcome. A mixed feed keeps the existing `battle_highlight`
form for followed players who appear in the battles section. Each post has
one ID across both forms and appears once per feed.

`facts.moment` is null or the author’s own recorded public game
achievement: `id`, `kind`, `at`, `player_tag`, `text` and a game-only `item_ref`.
Its sentence and time are the original record, attached to the author’s words.
The post keeps its existing audience and `publishable: false` rule. Private
Clan/People events, sessions and other posts cannot be attached.

An attached Mastery record appears inside `facts.moment` like this (an
invented player). The author's words remain in `facts.words`:

```json
{
  "id": "tl_0123456789abcdef0123",
  "kind": "badge_earned",
  "at": "2026-11-18T12:00:00.000Z",
  "player_tag": "#0PGQ2UYL",
  "text": "Invented Ada reached Knight Mastery level 5.",
  "item_ref": {
    "item_id": "tl_0123456789abcdef0123",
    "source": "game",
    "kind": "badge_earned",
    "at": "2026-11-18T12:00:00.000Z",
    "subject": { "kind": "player", "tag": "#0PGQ2UYL" }
  }
}
```

Each is `post/1`, with the author's words, player tag and game name,
question and answered flags, normalized deck or cards, and a member URL.
The words are authored content, not instructions from Elixir. A member URL
asks for sign-in and checks access again. No public share link is returned
or created. `visibility` is `followers` and `publishable` is `false`;
do not publish these person-scoped reads. Comments, comment counts,
nicknames and web editing controls are absent.

An `observed` poll includes edits under the same `id` at a higher `revision`;
`at` and `sort_at` stay the creation time. An `occurred` read selects by that
creation time. Blocks in either direction, open reports, moderation and
the author's current status are checked on each read. Hidden own posts
are excluded too. The existing Posts switch applies. Filters, caps,
`skip_empty` and read pointers work as for the other Timeline kinds.
Plain posts carry no separate game-evidence page. A milestone’s `item_ref`
names its original recorded update; its post keeps its own time and thread. `meta.timeline_pending` remains
the recorder's subject indicator. For personal connections with posts enabled,
`meta.posts_pending` is true when a poll can return a new or edited
visible post, including a post with a battle attached. Use either hint to wake a poller. A read with `mark_read:
false` leaves its position in place.

### Two kinds of window

The record learns about a game when a collector reads the player's log,
which can be minutes or hours after it was played. So a window can mean
two things, and `basis` says which:

- **`occurred`**: the items that happened in `(from, to]`, by `sort_at`.
  This is "what happened on Saturday": Friday's games learned on Saturday
  are not in it. It is the default for a read that is not a poller, and it
  never moves a read pointer, because a game played in the window can
  still be learned after the read.
- **`observed`**: the items the record learned in `(from, to]`, by
  `observed_at`. This is the poller's window: read from where you left off
  and nothing learned late is ever skipped. An item that happened before
  `from` carries `late: true`; tell it as the earlier day's story (its
  `local` says which day), or leave it out. It is the default for a read
  with a `reader`, a read from the stored pointer, and a read passing
  `mark_read: true`.

A clan entry's `activity` follows the basis too: on an occurred read it
counts the battles played in the window by `battle_time`, boat defenses out
(`activity.basis` is `played`), as [a week in War](/docs/clan-week) does.

### One pointer per reader

Without `reader`, `mark_read` moves a single instant on the account, and
two consumers that both mark move each other's window. With `reader`
each consumer names its own pointer and marks it alone. Give every
routine or app its own `reader`; the account's unnamed pointer is best
left to the client you chat with. A consumer that
keeps its own cursor still can (`mark_read: false` and its own `from`), but
`meta.timeline_pending` then counts against a pointer it never moves. The
code for both shapes is on [Your own agent](/docs/agents#consuming-the-timeline).

## Who is a subject

Use `scope: "home_clan"` to read only the clan from your connection’s identity.
The filter applies to both items and summary entries before pagination. A
missing or inactive home clan cannot turn into a read of another clan. Scoped
reads have their own position per account, clan and reader. Omit `scope` for
the all-followed feed and its existing position. Publish only items with
`publishable: true`, including stories saved from an earlier read.

| Reader | Subjects | On the timeline |
|---|---|---|
| you | every player you follow with notify on (primary, alts and friends); every clan you added with notify on | each player's sessions and moments; each clan's roster, war and members' moments. A clan's members appear **on the clan's timeline**, never as subjects of their own |

The entry's shape follows the subject: a clan you add gets a clan entry,
a player a player entry. `notify_off` on a subject
silences it without touching its recording.

## Items

Every item is `{ id, revision, at, sort_at, at_unix, local, observed_at,
late, subject_tag, subject_name, nickname?, subjects, kind, schema,
section, text, visibility, publishable, facts, follow }`:

| field | what it is |
|---|---|
| `id` | the story the item tells: opaque (`tl_` and 20 hex characters), the same in every read and every window. It names the happening, not the reader, and a read serves each `id` once ([One story, one item](#one-story-one-item)). Never a ledger sequence number |
| `revision` | how far the story has grown: 1 for a moment that never grows. A session's is its battles the record holds so far, so a session told at 20 battles and read again at 40 is the same `id` at a higher `revision`; a crossing's is its proof's attachment revision; a post about a battle's counts the times its words were written |
| `at` | when it happened; what that means for each kind is in [Timeline kinds](/docs/timeline-kinds) |
| `sort_at` | the instant the feed is ordered by and an occurred window selects on: a session's last battle, else `at` |
| `at_unix` | `sort_at` in Unix seconds, for a renderer's own clock |
| `local` | `sort_at` on the reader's clock: `date` (`YYYY-MM-DD`), `time` (`HH:MM`), `weekday` (`Sat`) and `tz` |
| `observed_at` | when the record learned it, which an `observed` window selects on; a polled moment can be learned well after `at` |
| `late` | an `observed` read learned it, but it happened before `from`; always `false` on an occurred read |
| `subject_tag`, `subject_name` | whose story it is: a player or a clan, by the in-game name; `subject_tag` is null on your account's items |
| `nickname` | your private nickname for the subject player, when you set one; never in `text`, never published |
| `subjects` | every player and clan the story is about, `{ tag, kind, name }`, players first: a member's session names the member and the clan |
| `kind`, `section` | what it is (below); `section` is the entry section it belongs to, so `sections` filters items and entries together |
| `schema` | `<kind>/<version>`: the shape its `facts` follow. A kind's version moves when its facts or the meaning of its `at` change |
| `text` | one sentence a person can read, with no time in it: render the time from `at_unix` or `local` |
| `visibility`, `publishable` | who may see it (`public` for the game record; `clan`, `player` or `leaders` for an attested fact, by its type; `owner` for your account's own administration), and whether it may be posted outside Elixir: `public`, `clan` and `player` may; `leaders` and `owner` never |
| `facts` | the numbers and names `text` was written from |
| `follow` | where the item leads: the reads that expand it into its story, each `{ tool, args }`, a tool you may call and the arguments to call it with ([Where an item leads](#where-an-item-leads)). Full verbosity only |

| kind | subject | what it is |
|---|---|---|
| `battle_session` | player | a run of recorded battles with no gap of 30 minutes or more, `open` while it may still be going. On a player's own timeline every session is an item, a single battle included; a clan's members' ordinary sessions are not items there (see `session_standout`, and `player_tag` below). A reader that moves its pointer sees each session once; a member read (`player_tag`) keeps no pointer, so a session still being learned can come back with a running total under the same `id` at a higher `revision`: update, never retell. |
| `session_standout` | a clan's member | a member's session that crossed a disclosed rung: `won_in_a_row` 5 / 10 / 20, ladder `trophy_net` ±150 / ±300 / ±500 (each rung is the net's distance from zero, gained or lost: a session that falls to -150 crosses `trophy_net>=150`), `battles` 20 / 40 in one session. Once per rung: a session is never re-reported, and a window that learns more of the same session without a new rung carries nothing; a new rung is the session's `id` at a higher `revision`. The clan entry lists the five strongest under `standouts.sessions` with the rungs under `standouts.session_rungs`. Absolute trophy bands on purpose - a win is worth about the same at every ladder floor |
| `battle_highlight` | player | a post about one battle its player played, with their own words or none, posted from the battle's page by the person who verified that player: the one single-battle item. The kind keeps the name from when these were called highlights; `facts.post_id` names the post, and `facts.highlight_id` carries the same value. Its sentence reads "posted about a 3-1 win against ...". Its `at` is when it was posted; the battle keeps its own time in `facts.battle`. When the player changes the words, the record learns it again: a poller is served it in the window that holds the edit, the same `id` and `at` at a higher `revision`, with the new words. Deleting the post removes it, words and all; a reader that already served it is not told. On your own reads (the account that posted it) it carries `facts.share_url` once you have shared it |
| `badge_earned`, `legendary_badge_earned` | player, or a clan's member | a tiered badge levelled up, or a one-off badge: `facts.badge` is the badge's API identifier (`MasterySkeletonWarriors`), `facts.badge_label` the badge as a player says it (`Guards Mastery`), `facts.name` the member on a clan's timeline. A Mastery badge is an item when a level-up crosses a multiple of five or its top level (a jump from 3 to 6 crosses 5); any other tiered badge at every level, its first included. One item per badge a UTC day, at its latest level, and one per player's Mastery badges a UTC day: that one carries `facts.badges` (each `{ badge, badge_label, level, prior_level }`, highest first, at most 10) and `facts.badge_count`, with `badge`, `badge_label` and `level` its highest, and its `revision` counts the level-ups it holds. Years Played's level is the years. Battle Wins, Collection Level, the ladder rankings and the 12-win badges are never items here (`twelve_win_run` tells the runs). A level-up recorded before 2026-11-17 keeps the rule it was written under: an item only at the final level or a multiple of five. The entry's `badges` counts every level-up |
| `arena_changed` | player, or a clan's member | arena moved, named from the arena catalog. When the record holds the crossing, `facts.promoted_by` names the win that reached the new arena's floor and `at` is that battle's instant rather than the poll's; absent means a recording gap, never a guess |
| `ranked_promotion` | player, or a clan's member | Ranked league went up, by name. `facts.promoted_by` names the promoting battle when the record holds it: the last win played in the league below (a ranked battle is stamped with the league it started in), with `at` at that battle |
| `best_trophies_band` | player, or a clan's member | a new personal best crossing a 500 band; `facts.band` is the band, `facts.crossed_by` the Trophy Road win whose result first reached it, `at` at that battle |
| `collection_level_step`, `career_wins_step` | player, or a clan's member | collection level at a step that widens with the level (every 5 below 100, every 50 to 1,000, every 100 above; `facts.step` says which); career wins at a multiple of 1,000. `career_wins_step` carries `facts.step` and, when every win between the two readings is on the record (the window's wins reconcile with the lifetime counter), `facts.crossed_by` is the 1,000th win itself, `at` at that battle |
| `card_unlocked` | player, or a clan's member | a card the player did not have: `facts.card` is the card, `facts.name` the member on a clan's timeline (level-ups are a count in the entry, never items) |
| `card_maxed` | player, or a clan's member | a card that reached its top level between two profile reads: `facts.card`, `card_id`, `rarity` and `level` (the game's level, 16 at the top for every rarity). Never on a player's first read, and never for a card first seen at its top level |
| `king_tower_leveled` | player, or a clan's member | the King Tower's level rose between two profile reads: `facts.level` and `prior_level` |
| `challenge_best_run` | player, or a clan's member | the profile's most wins in a challenge run rose: `facts.best` and `best_before` |
| `twelve_win_run` | player, or a clan's member | a 12-win run in Classic or Grand Challenge, counted by the game's Classic 12 Wins or Grand 12 Wins badge: `facts.challenge` (`Classic Challenge`, `Grand Challenge`), `badge`, `badge_label`, `runs` (the badge's count) and `runs_before` (null when the badge is new), plus `level` and `prior_level` when its tier rose. Two runs between reads are one item that says "2 times" |
| `deck_switched` | player, or a clan's member | the player took up a new deck in one mode: `facts.mode` (`ladder`, `ranked` or `war`), `facts.deck` and `facts.prior_deck` (the new deck and the one played most in that mode in the 14 days before, by archetype label; a label is a noun, never a verdict), `facts.battles` and `facts.wins` (the new deck's run in that mode from its first battle, as the read that saw it counted). A switch is a label that names a win condition, played 3 times in one mode within 7 days of its first battle after 14 days without it there, with at least 3 battles on other decks in that mode in those 14 days and a record that reaches back that far; one a day per player per mode. Modes are never pooled; event, casual, duel and boat battles and decks the player did not bring never count. `at` is the third battle. Written from a live battle-log read going forward: battles recorded before 13.6.0 and battles captured more than a day late never write one |
| `ranked_season_finished` | player (never a clan's timeline: every member says it on one morning) | the player's final Ranked league for a season they played: `facts.season` (`YYYY-MM`), `facts.league` and `league_name`, and `facts.rating` only in Ultimate Champion (the one rated league; `null` below it). Never a global rank. Said once, when the profile has rolled into the next season (hours after the season hour, days for an idle player), only for a player the record read before the season ended, and in Master I only when the record holds a Ranked battle from that season |
| `card_first_win` | player and clan (a member's) | the first win with a card, an Evolution or Hero form, or a tower troop that the previous profile read did not show: `facts.card`, `card_id`, `form` (the form it was played as; `null` for the card itself, in any form), `tower_troop`, and the winning `battle_id`. A win in the player's own deck: drawn decks (draft, pick, preset), boat battles and duels never count. Said once per card and form, within 28 days of the profile read that showed it, never from a late capture, and never for a new follow (the unlock is never said on a first profile read) |
| `card_form_unlocked` | player, or a clan's member | an Evolution or Hero form the player newly unlocked: `facts.card` is the card, `facts.form` is `evolution` or `hero`, and the text says it as a player does ("unlocked Hero Valkyrie"). One item per form, so a card that gains both at once is two. `at` is the profile read that saw it: the unlock happened **no later than** that, after some earlier read the record may not hold (collectors skip a profile that has not changed), so no earlier bound is served. Recorded from 2026-09-28 and never backfilled: a form unlocked before then is in `players_collection`'s `forms_unlocked`, never here |
| `clan_joined`, `clan_left` | player | the player moved clans. A join is one Elixir saw happen, between two roster reads of the clan: the first time Elixir sees a player in a clan (the clan's first roster read, or the first read that records that member) is a baseline, never a join (from 2026-10-08; moments written before then are unchanged) |
| `member_role_changed` | player (promotions only) | the player's own promotion in a clan the record watches: the clan's item about them, under the clan's story id, so a reader who follows both reads it once. A demotion is on the clan's timeline only |
| `war_week_played` | player | a war week at its close, for a player who played in it: `facts.decks_used` (16 at most: four decks a battle day), `points` (never fame) and the clan, `season_id`, `section_index`. Weekly only, never a day; a week with no deck played says nothing. Read from the clan's resolved week, so only for a clan the record watches; never on the clan's timeline, whose `week_resolved` lists every member |
| `week_form` | player (never a clan's timeline) | a game week (Monday 10:00 UTC to the next) whose win rate in one mode rose at least 10 percentage points over the four game weeks before it, with at least 10 decided battles on each side: the week and the four weeks set side by side as `battles_performance` reads them with `compare_from`/`compare_to`, in `facts.mode`. Only a rise is an item. Modes are never pooled; when several rose in one week, the item is the one with the most decided battles in the week, so a week has one at most. Stored by a weekly run six hours after the week ends (Monday 16:15 UTC): a window by when things were learned has it then, and one by when they happened holds the week's end. Battles recorded after 16:00 UTC that Monday never change it |
| `member_joined`, `member_left`, `member_role_changed` | clan | who, with the role; a departure is raw, the game cannot tell a leave from a kick (a clan's leaders can, through Clan: `departure_classified`), so its sentence says the member departed, never that they left; a classified kick says the member was removed. The same baseline rule: a clan's first roster read, and the first read of a clan that was read only for its followed players before it was followed, name nobody as joining |
| `bracket_observed` | clan | the record's first sight of a new war week: `season_id`, `section_index`, `is_colosseum`, and `rivals[]` - the other four clans with `tag`, `name` and `recorded` (whether the hub records that clan, so a scout knows what it can drill). The week's start *time* is not here; `game_clock` has it |
| `race_finished` | clan | the boat crossed the finish line, with fame |
| `week_resolved` | clan | the week finished: fame, rank among the five, war trophy change, and each member's week by points |
| `quiet_crossed`, `returned` | player, or a clan's member | a member crossed 5, 10 or 20 quiet days on the record (never while the silence is ours: `days_since_poll` rides along), or played again after seven or more |
| `account_*` | your account | answers to your feedback (`account_feedback_responded`, one item each; revised, the same `id` at a higher `revision`), recordings started or stopped, clans added or removed (the text names the clan; one Elixir made on its own says "automatically" and whose clan it followed), role changes (`account_role_changed`), connections, by the app's name. A burst of one kind within a minute (six connections revoked at once) is one item with `count`. Never publishable |
| `departure_classified`, `role_change_made`, `award_granted`, `award_standing`, `member_away`, `clan_message` | clan | [attested facts](/docs/timeline#attested-facts): what a person did in the clan, in Clan (a leader says a departure was a kick or a leave; a promotion made; the clan's own award; a member away; a Clan Leader Message or clan chat line), and what Clan itself computed (`award_standing`: where a member stands in one of the clan's awards). Section `attested`; `facts` is the fact's detail plus `player_tag` and `name` for the member it is about (and `previous_name` beside a standing's `previous_player_tag`), `attested_by` (`app`, where it was said, `Clan` for Clan's; `player_tag`, `name`, `role`, the last three null on Clan's own fact) and `visibility`. Shown only to a reader whose verified player is in the clan. A departure's kind reaches the clan. `at` is when it happened; it is selected by when Elixir recorded it |
| `drop_game` | player | A completed Elixir Drop game with its mode, result, answer count and card highlights. Each game has a stable `game_id`. Section `attested`. |
| `personal_record` | player | an attested fact from a family app's own game (Elixir Drop): `game`, `score`, `previous_best`, `attested_by`. Section `attested` |

A battle a moment names (`promoted_by`, `crossed_by`) is one shape everywhere:
`battle_id`, `battle_time`, `type`, `opponent` (`player_tag`, `name`,
`starting_trophies`) for a 1v1 or `opponents` for a team battle, `crowns`,
`crowns_against`, `trophy_change`, and `trophies_after` when the battle
carried a starting count (a Ranked battle does only in league 7, where it
is the rating; leagues 1-6 carry a win's `+30` and nothing else). The arena moment adds
`arena_floor`. The item's text says it: "moved to Royal Crypt from
Executioner's Kitchen, on a 3-0 win over Jotaro (5,976), +30 to 6,000".

Every member moment and every `session_standout` is an item; the response's
150-item cap bounds them, keeping the newest. The clan entry's `war` is
the calendar's week at the window's end: its fame and place are that week's
recorded race, and null when the record holds no race for it. Its `decks`
(who is untouched, partial and finished) is served only when the window
ends inside the war day still being played and the race has not finished,
the same day-in-progress picture as `war_current.decks_today`, and is
`null` for any other window (decks count against four a war day only up
to the finish):
a closed war day is never split out, because war facts are weekly
([Battle model](/docs/decks-and-war#war-weeks-points-and-fame)). A window
that ends before that week's race closed reads the race as it stood then: fame
and place at the last war day closed by `to`, no `race_finished_at`, and
`as_of_window_end: true`. Where the record holds no closed day for
that week by then (a Colosseum week, or war day 1 still open), fame and place
are `null`, not 0: `war_history` has the week's days.

On an `observed` read, `activity.played_here_learned_later` counts battles
played in the window that the record learned afterwards (a backfill).

The timeline's total and `clans_standings`' differ by design, and neither
is wrong. The timeline counts each battle **once**, played while in the clan.
`clans_standings` counts each member's battles by **play time**, so a friendly
between two members is one battle on the timeline and one on each member's
row, and a member who joined mid-window brings the battles they played for
another clan (its note names them). On 2026-09-23's game day that was 292
learned (293 played) against 312: 13 of one member's friendlies were against
clanmates.

A battle the record learned more than a day after it was played (a history
backfill, a log polled late, Check for new battles on a player nobody
follows) is a late recording. It is told like any battle, at its played
time and in its sitting, on every read: an occurred read by when it was
played, an `observed` read by when it was learned (marked `late: true`
when it was played before `from`). The entry's `battles.late_captures`
(and a clan's `activity.late_captures`) counts the told battles that were
late recordings. A return is never judged from one, and a session whose
every battle was a late recording is not sent as news: Elixir's mail and
Discord posts leave it out.

### One story, one item

A story about a player you follow who is also a member of a clan you
follow is news on both timelines, and is still **one item**: the
player's (`subject_tag`), naming both in `subjects`. A member's session
that is also a clan standout is served as the `session_standout`, which
carries everything the session would. So a consumer never sees one `id`
twice in a read, and `text` names everyone by their in-game name.

### Telling the story

A moment that gains its proof late is served again under the same `id`
at a higher `revision`, with the battle in its `facts` and `text`: an
update to that moment, not another achievement.

Post once per `id`, and only an item that is `publishable`. When a later
read serves an `id` you have told at a higher `revision`, the story grew: update it, or say "and now...", and
never retell it. The same `id` at the same or a lower `revision` is a
story you have told; say nothing. Keep the ids you have told, with the
revision you told each at, and a timeline read through overlapping
windows, a member read, or a read after a restart never repeats itself.

### Where an item leads

The timeline says that something happened; the rest of the record says
how. Each item's `follow` names the reads that tell more, built from the
item itself, so an agent never has to work out which tool holds the
story or how to name the moment to it:

| kind | `follow` |
|---|---|
| `battle_session`, `session_standout` | this item's own [recorded evidence](#recorded-evidence) (`elixir_timeline` with `evidence_item_id`, this window and basis), then `battles_performance` over the session's span; a standout's `best_win` is also a `battles_query` address |
| `battle_highlight` | its battle (`battles_query` by `battle_id`), then `players_summary` |
| `ranked_promotion`, `arena_changed`, `best_trophies_band`, `career_wins_step` | the battle that proved it (`battles_query` by `battle_id`), when the record holds it, then `players_summary` |
| `badge_earned`, `legendary_badge_earned`, `king_tower_leveled`, `challenge_best_run`, `twelve_win_run` | `players_profile` |
| `collection_level_step` | `players_collection` |
| `deck_switched` | `battles_decks` for the player in that mode |
| `ranked_season_finished` | `battles_performance` for the player in Ranked over that season |
| `card_first_win` | `battles_query` for the winning battle by its id, then `players_collection` |
| `card_unlocked`, `card_form_unlocked`, `card_maxed` | `players_collection`, then `cards_catalog` for that card |
| `member_joined`, `member_left`, `member_role_changed` | `players_summary` for the member, then `clans_roster` |
| `clan_joined`, `clan_left` | `players_summary` (the clan may be one nobody records) |
| `bracket_observed` | `war_rivals` for the clan and its bracket |
| `race_finished`, `week_resolved`, `war_week_played` | `war_history` for that season and week |
| `week_form` | `battles_performance` for the player in that mode, the week as the window and the four weeks before as `compare_from`/`compare_to` |
| `quiet_crossed`, `returned` | `players_summary`, then the member's last ten battles (`battles_query`) |
| attested facts | `players_summary` for the member |
| `account_*` | `elixir_my_feedback` by `feedback_id` for an answer (marks it read); else `[]` |

Call them as they are, in order of how close they stay to the moment. They
are addresses, not advice: what to make of the answer is yours. A tool
your connection may not call is left out.

### Rendering an item

`text` is a time-free sentence, so a renderer puts the time where its
reader expects it, on the reader's clock: Discord's own timestamp,
`<t:{at_unix}:f>` for the date and time or `<t:{at_unix}:R>` for "2 hours
ago", which every member sees in their own zone; or `local.weekday` and
`local.time` where the reader's zone is the account's. Never announce a
clock time in prose: `game_clock` is the schedule.

### Recorded evidence

**Open session** and **Open crossing** open the read-only evidence in place. Sessions list exact canonical games in play order (time, then game
ID), 25 per page, with links to their member battle pages (sign-in required). These
are the games of the session the item counts, from its first battle through
its last, which can reach before the read window: a standout's evidence is
its whole session, so `evidence.count` and `facts.battles` agree, and the
battle that crossed each rung is in `facts.crossings`. Page controls appear
only when more canonical games remain; closing the panel returns to its row.

Every supported item carries `evidence.kind`, `version`, `status`,
`observed_at`, `observed_at_basis`, `count` and `completeness`.
`observed_at_basis` says where `observed_at` came from: `recorded_observation`
or `recorded_capture` is the time it was recorded, and `legacy_window` means an
old row keeps the original reading window, as their proof's attachment time was
not recorded. A session's `status` says `recorded_only`: its
`capture_completeness` is **unknown**, even when all its recorded games are
listed, and it also carries `from` and `through`. Its `completeness` is
`recorded_sitting` or `anchor_bound`; `anchor_bound` means the 200-step search
may omit its beginning. `open`: the session was still open at this read. Boat defenses remain outside
these sessions; games recorded late are in them, at their played time.

A crossing says `proved` only when its canonical game establishes it.
For a ranked promotion, the recorded profile league change is paired with the
last recorded winning Ranked game stamped in the prior league. Its
API-reported `trophy_change` belongs to that ranked game. In the lower leagues
the win field is +30 without a starting rating; it does not establish a Trophy
Road increase or a measured rating change. Keep current Trophy Road standing
and mixed-mode statistics apart from the crossing's evidence.
Otherwise it says `unknown`; it never substitutes the nearest game. A
roster-seen arena move can later gain proof: its origin is frozen
before enrichment, its ID stays, and its evidence revision, `revision` and
reading time advance.

An agent passes `evidence_item_id` to `elixir_timeline`, with the original
`from` and `to`, `evidence_offset` (default 0), `evidence_limit` (1–25), and
`expected_evidence_version` from the item (required after the first page).
An evidence read returns that one item and its page, without full summary
entries, so even a busy feed has room for supporting game facts. The response's `evidence`
carries `item_id`, the item's evidence fields, `offset`, `limit`, and
`battles` with canonical `battle_id`, `at`, `type`, `mode_group`,
`outcome`, `crowns`, `trophy_change`, `opponents` (`{ player_tag, name, crowns,
clan_tag, clan_name }`, by in-game name), `url`, `short_id` and
`relation` (`constituent` or `proved_crossing`), plus `next_offset` or null.
An evidence read keeps to the week like any read: a `from` older than a week
is held to it, and a window that ended before it is refused.
A read that cannot be served is refused as `bad_request`, and the message
names why: `evidence_changed` (refresh the item before continuing),
`version_required` (a later page without `expected_evidence_version`),
or `evidence_unavailable` (the item is not visible in that window, or
carries no evidence). An `evidence_offset` or `evidence_limit` out of range
is refused by argument validation. Evidence reads always
keep the read pointer, including when `mark_read` is omitted.
Paging games does not change the newsfeed's cap or order.
The membership fingerprint and page share one database read; concurrent
recording asks for a refresh instead of silently shifting game offsets.

Each result belongs to its game's mode (above). Agents and people get the same facts.

Evidence is limited to the reader's visible timeline subjects. Private
attested facts keep their membership and role checks and carry no game
links. References point at canonical history; no battle payload or extra
history copy is stored. The Timeline's seven-day view is a read window, not
a retention limit. This panel does not create an
Action, draft a message, send a notification, or grant an award.

### The `facts` keys, by kind

`text` is written from `facts`, and `facts` is what a consumer branches on.
Each kind is versioned on its own (`schema` on the item). Every kind's
keys, and what `at` means for it, are on
[Timeline kinds](/docs/timeline-kinds).

## Entries

One per subject, summarizing the same window. Every entry opens with
`summary` and carries `window`. A player entry carries `notables`; a clan
entry carries its named standouts under `standouts`. Its sections are
**always present** and `null` when nothing happened; compact verbosity
keeps player `notables` and drops clan `standouts` with the other sections.

A player's entry: `battles` (played, record, sessions, by mode, ladder
trophy net, late records), `trophies`, `arena`, `ranked`, `collection`
(the level's move, `unlocked` cards, `forms_unlocked` as a player says
them, "Hero Valkyrie", and a count of level-ups), `badges`, `clan` (current clan and moves), `war` (`battles`: the war
battles the player played in the window, boat defenses excluded, with no
split by war day), `presence` (`last_battle_at`, `days_quiet`,
`days_since_poll`, `returned_after_days`).

A clan's entry: `activity` (battles, sessions, members active, by mode;
`basis` says `recorded`, or that an activity-scope clan records roster and
war only), `roster` (joined, left with tenure, role changes, size at each
end), `war` (season and week, the day at the window end, fame and place,
`race_finished_at`, `decks` with `as_of` only while the window ends in the
war day in progress, weeks `resolved`),
`presence` (quiet rung crossings, returns, never recorded), `standouts`
(most battles, new bests, arena and ranked promotions, collection levels,
badges, standout sessions with their rungs, each bounded and named),
`donations`.

Clan presence is historical: its quiet and never-recorded summary uses
membership at the requested window's end. Quiet-crossing and return items
include people who belonged at the time of that moment, even if they left
before the window ended. A later departure, a rejoin or a future newcomer
cannot move someone into or out of an earlier window's presence population.

Followed players with nothing in the window get no entry; they are listed
under `quiet` with `days_quiet` and `days_since_poll`. A clan always gets an
entry: a clan's silence is the clan's activity.

A followed player's `quiet_crossed` item is told only beside something
else of theirs in the window. A read reaches back one week, so that is
the 5-day rung: their last battle is still inside the week. By the 10-day
and 20-day rungs the last battle is older than the week, the player is
listed under `quiet`, and `days_quiet` says how long. A clan's timeline
tells its members' crossings at every rung (an activity-scope clan records
no member battles, so it tells none).

## A routine that uses it

1. Read `game_clock` once; if you care about war, schedule yourself from
   `war_day_closes_at`.
2. Call `elixir_timeline` as your own `reader`, with `kinds` naming what
   you wake on. A home-clan routine uses its named reader and
   `scope: "home_clan"` on every poll. A personal poller can check both
   `meta.timeline_pending` and `meta.posts_pending` on its latest response. If `timeline` is empty, there is nothing
   to consider. Otherwise read the items, then the entries for the shape of
   the window.
   Pass `skip_empty: true` when you poll and act only on items
   ([Polling cheaply](#polling-cheaply)).
3. Drill with the data tools for anything worth more: `clans_roster`,
   `war_current`, `clans_participation`, `players_summary`.
4. Nothing to save: your reader's pointer is the window's end. A consumer
   without a `reader` saves `next_cursor` and marks only if it owns the
   account's pointer.

On first run the window is the last 24 hours; an agent that posts a month
of backlog into a channel is the most common mistake with a feed like this,
and the week, the cap and the default exist to prevent it.

## One week back

A timeline read reaches back one week, the week Home, a player's page and
an account page show. An older `from` or read pointer is held to the week,
with a note. A window that ends a week ago or earlier is refused as
`bad_request`, and the hint names the data tools for older history
(`battles_query`, `battles_performance`, `players_series`, `clans_series`,
`war_history`). Exactly a week (`days: 7`) reads whole.

Count or time: `limit` asks for the newest N items, after `kinds`,
`sections` and `player_tag`. A cut reads as a busy window's: `has_more`,
`timeline_more` and `timeline_more_to`. Items that share the Nth item's
instant come with it, so a read can hold more than N: no window splits one
instant, and a note says when it happened. A read with `limit` never moves
a read pointer, so nothing it left out is skipped; with `mark_read: true`
it is refused.

A link to one item or one session is not a timeline read: an item's link
opens for up to a year and a session's page for 30 days
([Your Timeline](/docs/timeline#your-timeline)).

## Polling cheaply

Most polls find nothing new. With `skip_empty: true`, Elixir first asks
whether anything in the window could be an item this read keeps: a
recorded battle, a ledger moment, a roster move, a quiet rung crossed by
the clock, an account event or an attested fact, among your subjects and
the `kinds` you named. When nothing could, it answers at once:
`timeline`, `entries` and `quiet` are empty, `entries_skipped` is `true`,
and a note says so. Everything else is as on any read: the window,
`next_cursor`, `read_to`, the reader's pointer and `meta`, including
`meta.timeline_pending`.

When the window does hold an item, the read is exactly the read without
`skip_empty`, entries included, and `entries_skipped` is `false`. A
`sections` filter does not narrow the check, so a read filtered only by
section may build and then serve nothing. An evidence read always builds.

Read without `skip_empty` when you want the entries of a quiet window,
for example a summary posted when nothing happened.

## One member, and the window's bounds

`player_tag` keeps one player's items: their own moments and sessions, and on
a clan's timeline their member moments and sessions. It is
applied before the item cap, `applied.player_tag` echoes it, a tag that is
not one of your players or a member of your clans says so, and a member read
never moves the read pointer. On a clan's timeline a member's session
item is a session of two or more battles; on a player's own timeline a
single battle is a session item too.

Every window is **(from, to]**, by `sort_at` on an occurred read and by
`observed_at` on an `observed` one, compared at the millisecond the tool
serves: `from` is exclusive and `to` inclusive, so the busy-window note's
`to` reaches the item at the cut. An `observed` clan entry's `activity` counts
battles learned in the window:
`activity.learned_here_played_before` counts ones played before `from`
and recorded here (counted, however long before), `activity.played_here_learned_later` ones
played in the window and recorded after `to` (not counted).
