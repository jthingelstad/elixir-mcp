# 2026-12-24 — The home page links no battle

Jamie: "Approved: on Elixir's home page remove the sample battle link and
say battle links open for signed-in players."

A battle page answers 404 to anyone signed out, so the "See a recorded
battle" link in the signed-out footnote (home page gate and the Stats
invitation) led a visitor nowhere.

- The footnote on `/` now reads: a shared post opens for anyone, battle
  links open for signed-in players, everything else is for members.
- `/docs/about` says the same.
- The Stats invitation keeps "How Stats works" and drops the link.
- `sampleBattle` left the shell manifest (`packages/ui/src/shell.json`)
  with `SHELL_SAMPLE_BATTLE`; nothing else read it.

Tests: the site test now pins that the home page links no `/battle/` page
and carries the new sentence; the Stats journey pins that the invitation
links none.
