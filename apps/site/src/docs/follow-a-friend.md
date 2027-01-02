---
slug: follow-a-friend
title: "Follow a friend"
description: "How to follow anyone in Clash Royale: finding people, clanmates, close friends, private nicknames, turning a friend's notifications off, and unfollowing."
section: friends
order: 1
navTitle: "Follow a friend"
icon: heart
lede: "Anyone you follow who isn't you is a friend. Their battles and posts show up on your Timeline and in your emails."
reviewed: "2027-01-02 shortened"
callout: ["Open it at Settings › Players & following", "/settings/players", "Open Players & following"]
---

# Follow a friend

Follow your friends, your clanmates, or someone you just met in a battle.

## Adding a friend

Open **Find**, search for a name or type a player tag, and tap **Follow**. You
can also do it in [Settings › Players & following](/settings/players).

If your friend has verified their player, they get a notification that you
followed them. You'll also follow their
[other verified players](/docs/verified-players#linked-follows).

Following is free when Elixir already records that player. Otherwise it uses one
of your player slots. Elixir tells you which before you follow. See
[What a player slot costs](/docs/recording#what-a-player-slot-costs).

## Clanmates

Once you verify your player, you're connected to everyone in your clan. They're
in **Find › Your clan**, and they don't use up any slots.

Tap **Friend** on a clanmate's page to see their battles too. You stay friends
even if one of you leaves the clan.

If you block someone, neither of you sees the other.

## Find

- **Suggested:** people you've had friendly battles or 2v2 games with, people
  your friends play with, and people your friends follow.
- **Near you:** players in your part of the world, and a map of everyone who set
  a place. [Set your own place](/docs/your-account#your-place) to use it.
- **Your clan:** everyone in your clan, and a way to invite them.
- **Search:** players, clans and cards, by name or tag.
- **From your battles:** opponents and teammates from the last 30 days.
- **Clan directory:** clans on Elixir.
- **Your link:** your [Follow me link](/docs/player-page#follow-me-links) to
  share.

## Nicknames

Tap **Nickname** on a friend's page to give them one. Only you see it, here, in
your emails and in your connected AI app.

## Close friends

Tap the star on a friend's page to make them a close friend. You get
[your circle this week](/docs/timeline#your-circle-this-week) on your Timeline,
and you can filter the Timeline to just close friends. Nobody is told.

## The notifications switch

Each person you follow has a **Notifications** switch. Turn it off and they
leave your Timeline and your emails. Elixir keeps recording their battles.

## Stopping

Tap **Following** on their page, then **Unfollow**. Battles already recorded are
kept.

## From your AI app

Ask your connected app to follow someone as a friend. It uses
`elixir_follow_player` with `relationship: "friend"`. It can also set a nickname
with `elixir_nickname`, turn notifications on or off (`action: "notify_on"` or
`"notify_off"`), and unfollow (`action: "remove"`).
