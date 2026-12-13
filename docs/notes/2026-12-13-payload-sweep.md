# Recheck payload eligibility after the archive lookup

Both maintenance phases compare the full PostgreSQL timestamp and recheck their eligibility condition at the write. Counts report affected rows. The changed count covers candidates that are gone or no longer eligible. A concurrent refresh retains its JSON. No lock spans an archive request.

Check scheduled counts and errors. Stop the sweep or fix forward if selection regresses. Do not replay or purge payloads as compensation.
