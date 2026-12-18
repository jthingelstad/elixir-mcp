# Profile, Settings and player page polish

2026-12-18. Part of the page-by-page refinement pass Jamie asked for ("go
wherever you want in Elixir and clean up page by page").

- **Settings › Profile › Profile image.** With an image saved, the whole
  card catalog (well over a hundred tiles) no longer opens with the page.
  It folds behind **Change image**; **Cancel** folds it again. With no
  image the picker opens as before, so a first pick is still one tap.
- **An account page's posts** keep the reading column (820px) like Players
  and Timeline, instead of running the window's full width. Its **Posts**
  heading takes the same weight as the other two sections.
- **The player head.** Its actions (Follow, Copy my Follow me link) sit at
  the head's foot on a wide screen, so **Check for new battles** right
  under them reads as one stack. On a phone, that button joins the
  actions at the left edge instead of sitting alone on the right.

Left alone: the Clan Timeline's "Unanswered 0" stays, since its count
dropping to zero is how a leader sees a question was answered
(`question-conversations.spec.ts`).
