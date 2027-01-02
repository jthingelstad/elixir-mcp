---
slug: clan-directory
title: "Clan directory"
description: "How to find a clan by how it plays, what each clan's card shows, how your clan gets listed, and how AI apps read the directory."
section: clan
order: 15
navTitle: "Clan directory"
icon: layout-grid
lede: "Find a clan by how it plays."
reviewed: "2027-01-02 shortened"
---

# Clan directory

## What it lists

The [clan directory](/clan/directory) has every clan that has saved its
[rules](/docs/clan-policy#saving) in Elixir. Saving your rules is all it takes to
get listed. Open it from **Find**. You need to be signed in.

## What a card shows

- **From the game:** the clan's name, tag, size, description, trophies to join, and
  whether it's open.
- **From its rules:** whether it plays Clan Wars, how serious it is, whether it
  likes to play together, what counts, and when quiet members get kicked.

It never shows members, goals, Actions or who wrote the rules.

## Filters

Filter by Clan Wars, how serious, kick rules, room for more members, or clans you
have the trophies for. You can search by name, tag or description too.

Clans are listed by name. None of them is rated or ranked.

## Agents

Your AI app can read the directory with `clans_directory`. Each entry in `clans`
has `clan_tag`, `name`, `type`, `description`, `members`, `required_trophies`,
`yours` and `policy` (`version`, `war_intent`, `posture`, `together`, `counted`,
`removal_day`, `saved_at`). `yours` marks a clan one of your verified players is in.
`truncated` says when there are more than one read returns.

Pass `clan_tag` to look up one clan. An empty list means it isn't in the directory.

`policy.war_intent` is `participating`, `not_participating` or `unknown`. Unknown
means the leaders haven't said, so don't treat it as a no. Read it again before you
plan around it. `meta.as_of` says when the directory was read.
