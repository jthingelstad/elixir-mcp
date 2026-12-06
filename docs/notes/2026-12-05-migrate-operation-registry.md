# 2026-12-05 — Declare the migrate operations in dispatch order

The migrate handler selects the first enabled operation in its registry.
The operator catalogue and production-lock tests now read the registry's
names directly. Preview validation and its restricted log fields still run
on their existing paths, and an empty object runs the migration ladder.
