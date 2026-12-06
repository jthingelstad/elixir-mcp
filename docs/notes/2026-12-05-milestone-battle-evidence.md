# 2026-12-05 — Read milestone battle details when serving the event

Ingest links a milestone to the selected battle ID, its time, and the arena
floor when applicable. The event reader gets the score and opponents from
the battle record. Removing the second lookup during ingest saves one query
for each crossing it identifies. The choice of battle, event timing, and
historical event rows keep their existing meaning.
