# Retry interrupted archive cleanup

0331 adds an empty table for pending object keys. Store the random send ID and archive day at removal, without an account or address. Web tries immediately and the existing hourly worker retries for one day with DeleteObject limited to mail/sent/. Delete acknowledgements clear only successful keys. An absent object counts as success. Count expired tasks separately.

The web newsletter delete is best effort after commit, per the owner's direction. No provider retry state, eligibility change or signup change. Ops keeps the manual newsletter step.

Watch archive cleanup counts and worker permission failures. Stop a faulty drain by correcting the worker on green main while retaining pending keys. Never reconstruct a removed account or replay newsletter requests.
