# 2026-12-05 — Give scratch databases a shared test module

The repository's test harness owns template cloning, scratch database
cleanup, and the per-run connection slots in `infra/test-support/scratch-db.mjs`.
The web test setup uses it directly. The ingest test helpers re-export the
same functions so existing suites share the same slot counter and migrated
template. Ingest fixtures stay with ingest.
