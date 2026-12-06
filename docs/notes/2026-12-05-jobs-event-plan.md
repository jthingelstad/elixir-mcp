# 2026-12-05 — Keep scheduled job combinations with their database budgets

The jobs Lambda selects operations from an ordered definition that also
names each operation's database limits and any successor. The minute
drain returns its last step's result. The hourly sweeps return their
combined result. Tests cover step order, mixed flags, errors between
steps, result shapes and the widest deadline of a combined event.
