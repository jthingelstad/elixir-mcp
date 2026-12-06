# 2026-12-05 — Shared profile milestones and Timeline cleanup

The recorder and the Timeline now read the best-trophy, career-win and
collection-level crossing rules from `@elixir-mcp/record/profile-milestones`.
Ingest uses them when writing player events, and the Timeline uses them
when summarizing a player's window.

The Timeline also drops the per-clan set of story IDs that supported
the stored-story rollout's shadow comparison. The regression test still
compares the stored and computed timelines item for item, including
their order and overflow counts.
