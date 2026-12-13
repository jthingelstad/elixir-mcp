# Settle fetch-only results under the lease lock

Collector submit passes the observed attempt to ingest. A fetch-only result and its lease completion now commit together. A recording upgrade that wins the lock takes the normal recording path after releasing it. An upgrade that loses rechecks open work and pays for a successor if needed. Old or replaced leases are refused.

Watch rejected submits, admitted results and live balances. Fix forward on green main. Never replay an ambiguous submit or project private fetch-only history.
