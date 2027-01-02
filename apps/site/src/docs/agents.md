---
slug: agents
title: "Your own agent"
description: "How to run your own AI agent, routine or bot on Elixir: signing it in, what it can read, reading the timeline, staying within your daily calls, and Discord."
section: connect
order: 3
navTitle: "Your own agent"
icon: bot
lede: "Run your own assistant, routine or bot on Elixir, signed in as you."
callout: ["Open it at Settings › Connections", "/settings/connections", "Open Connections"]
---

# Your own agent

Your agent is anything you run that reads Elixir for you: an AI assistant, a
scheduled routine or a bot. It signs in **as you**, at the address every connection
uses:

```
https://elixir.poapkings.com/mcp
```

It reads what you can read, uses your follow slots and daily calls, and files
feedback as you. Stop it any time in **Settings › Connections**. To connect Claude
or ChatGPT, see [Connect a client](/docs/connect-a-client).

## Sign it in

Agents sign in with OAuth 2.1 ([how it works](/docs/connecting)). A scheduled job or
bot signs in once in a browser, then keeps the refresh token. Access tokens last an
hour, and each refresh gives you a new refresh token to store. There is no API key.

Ask only for what it needs. `cr:read` is enough to read. Add `follows:write` if it
follows players for you.

Use one connection for each agent, so you can see them apart and end one without
touching the others.

## What `initialize` tells it

```json
{ "serverInfo": { "name": "elixir-mcp", "version": "{{ tools.toolsVersion }}" },
  "instructions": "YOU ARE King Thing #20JJJ2CCRU. Your clan is POAP KINGS #J2RGCRVG. … OMIT player_tag and clan_tag to mean these …",
  "_meta": { "elixir.poapkings.com/principal": {
      "kind": "person",
      "subject": { "type": "player", "tag": "#20JJJ2CCRU", "name": "King Thing" },
      "clan": { "tag": "#J2RGCRVG", "name": "POAP KINGS" } } } }
```

Check `_meta` when it starts. `subject` is your main player, or `null` if you don't
have one yet. The instructions are for the model and can change, so never parse
them.

Your connection's `tools/list` has {{ tools.personCount }} tools. Omit
`player_tag` and it means your primary player; omit `clan_tag` and it
means that player's current clan.

## What it reads and follows

Your agent can read any recorded game data, and your own account. It should follow
somebody only when you ask. It can't cheer or post.

| Tool | What it reads |
|---|---|
| `elixir_timeline` | your feed: the players and clans you follow, your clan and you ([below](#consuming-the-timeline)) |
| `players_follows` | who a player follows and who follows them, with their badges ([Follows, followers and badges](/docs/player-page#follows-followers-and-badges)) |
| `players_highlights` | the posts about battles a player wrote, newest first ([Posts about battles](/docs/timeline#posts-about-battles)) |
| `elixir_cheers` | the cheers on your own items and posts |
| `clans_directory` | the clan directory, each clan's tile and the public part of its policy ([Clan directory](/docs/clan-directory)) |

`elixir_follow_player` and `elixir_follow_clan` use **your** follow slots.

## Consuming the timeline

`elixir_timeline` returns what happened since your last read, newest first. Give each
routine its own `reader` name, like `editor`. Each reader keeps its own place, and
`mark_read` moves it.

For your clan alone, pass `scope: "home_clan"`. Check `applied.clan_tag`, and publish
only items marked `publishable: true`.

```js
// The first read with a new reader name covers the last 24 hours; every
// later one starts where this reader's last mark_read ended.
const page = await call("elixir_timeline", {
  scope: "home_clan",               // your clan only
  reader: "editor",                 // this routine's own pointer
  sections: ["roster", "war", "presence"],   // optional: trim items and entries
  skip_empty: true,                 // optional: an empty window costs one check
});
if (page.timeline.length === 0) return;           // nothing to consider
for (const item of page.timeline) consider(item);  // item.text is the sentence; item.facts the numbers
// To post: only item.publishable; once per item.id, edited on a higher
// item.revision; the time as <t:${item.at_unix}:f>, never in the prose.
// For the story behind one: call each item.follow[] { tool, args } as given.
for (const entry of page.entries) context(entry);  // the window's shape per subject
// read_to is now the window's end; nothing to persist locally.
```

`skip_empty: true` makes a quiet check cheap. Leave it out when you want `entries` for
a quiet window.

Poll when `meta.timeline_pending` is above 0 or `meta.posts_pending` is true.

To ask about a day, like "what happened yesterday", pass `from` and `to` without a
`reader`. That goes by when things happened and doesn't move your place. A reader
goes by when Elixir learned them, so late items still arrive, marked `late: true`
([Two kinds of window](/docs/timeline-tool#two-kinds-of-window)).

Use `kind` and `facts` in your code. `text` is a ready-made sentence for people.
[The timeline tool](/docs/timeline-tool#items) has every field.

### Polling has a price

Calling two tools every five minutes is about 576 calls a day, more than a member's
500. A few reads a day is plenty for most routines.

- Read `elixir_my_feedback` only when `meta.feedback_responses_pending > 0`.
- Every response carries `meta.timeline_pending`, so you don't need an extra call to
  check.
- For war times, read `war_day_closes_at` and `next_war_day_opens_at` from
  `game_clock`. Before a reminder, check `war_current.decks_today.untouched`, and
  skip it if `race_finished_at` is set.

## Posting to Discord

You don't need a bot for these:

- **Your Timeline:** [send it to a channel](/docs/timeline#cross-posting-to-discord)
  from Settings › Connections.
- **Your clan's news and Actions:** your leaders
  [set that up](/docs/clan-discord).

If your bot answers other people, remember it reads Elixir as you, so "me" means you.
Ask for their tag and pass `player_tag`.

## Knowing whether it is working

**Settings › Connections** shows each agent's last call and its calls this week. If its
token expired, the refused tries show there too, and the bell tells you.
**Usage and limits** lists every call with its `request_id`.

## Feedback

Your agent can send us feedback with `elixir_send_feedback`, and should when something
gets in its way. We answer every one. The answer shows in Settings › Feedback and on
your Timeline.
