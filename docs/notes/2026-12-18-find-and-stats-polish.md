# Find and Stats polish

2026-12-18. Part of the page-by-page refinement pass Jamie asked for.

- **Find › Your clan:** a friend's row no longer adds "Clanmate" beside
  "Friend". Everyone on that list is a clanmate. `ClanmateState` takes
  `inClan` for a clan's own list; the clan roster uses it too, in place of
  the CSS rule #1335 added.
- **Stats › Season, Days played:** the key flows as one line of entries,
  each as wide as its words. Fixed columns had wrapped short entries onto
  two lines and left "To come." alone on its own row.

Looked at and left as they are: Suggested, Near you, Search, From your
battles, Clan directory and Your link in Find; Battles, Decks and Cards in
Stats.
