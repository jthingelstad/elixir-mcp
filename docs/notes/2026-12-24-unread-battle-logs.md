# 2026-12-24 — The status page counts players whose battle log nobody has read

Nothing noticed a recorded player whose battle log had stopped being
accepted: the capture audit only sees polls that happened. Jamie,
2026-12-24: extend otto-ops' `check-elixir-capture-gaps` "to fail on an
unhealthy status page and on recorded players with no accepted battle log
for six hours".

- `health.battle_logs` on `/api/public/status`: `recorded`, `unread` and
  `not_found`, with `after_hours` 6. Counts only, never who. It does not
  change `health.ok`.
- A player counts from when their recording began, or they joined a
  recorded clan, so someone new, back or on profiles only never reads as
  unread. The session clock never waits more than two hours, so six is
  three missed reads. A tag the API answers 404 for is counted apart.
- `{unread_replay}` runs the same rule over up to 27 days of receipts, so
  the alert is judged against history before it is turned on.
- No migration, no MCP change.
