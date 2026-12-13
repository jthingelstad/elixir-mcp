# 2026-12-12 — Prepare separate runtime database logins

The migration runner owns the grants for three groups. The collector can admit records and wake readers without reading account email, sessions or sealed webhooks. The app cannot change stored battles. Workers can expire sessions without minting them. The deployment stages are documented in SECRETS.md. Existing stacks keep their current login until preparation and verification.
