# 2026-12-05 — Reset the stored-story fixture between read budgets

The signed-in query budget suite truncates its two scratch story tables
between cases. An open PostgreSQL snapshot can keep deleted fixture rows
in an index through the next case. In the RSS case, the same index scan
over 1,904 live rows touched 3,926 buffers after a delete and 618 after
a truncate. The existing query and its buffer ceiling stay the same.
