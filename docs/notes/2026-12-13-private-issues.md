# Clear private mail issues on account removal

Migration 0330 adds one restricted cleanup function. The app can clear private issues with no remaining sends during removal, including never-sent issues. It retains read-only table access to issues. The worker keeps render inputs out of the personal ledger and checks approval under a shared lock for issue and send writes. Shared Clan mail keeps its source. The migration changes no rows and the old writer still works.

Watch scheduled mail results and removal failures. Correct writers independently while retaining the function. Do not repair historical orphans without an inventory and approval.
