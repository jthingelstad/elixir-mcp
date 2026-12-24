# The API sends real milliseconds in battleTime

Until about 2026-12-01 every `battleTime` ended `.000Z`. They now carry real
milliseconds (`20261216T233822.427Z`). We store battle times to the second, and
the mark a collector filters by ended `.000Z`, so the battle the mark named
sorted after it and was sent again on almost every poll. Nothing was lost or
stored twice: ingest drops it again. But a quiet read never looked quiet (reads
with nothing new fell from about 1,150 a day to 150), and when the battle we
already held was the oldest in a short log, the capture audit called it a gap.
One of the three gaps recorded in two weeks was that.

**Now** the mark is the end of its second (`.999Z`). Battle identity does not
change: it was always the time to the second.

Two smaller things beside it:

- The session clock counted battles new to the record, so a player whose
  teammate was read first looked idle and waited an hour or two instead of
  thirty minutes. It now counts battles new to that player's log.
- The battles-per-hour figure gained a digit on every poll and had passed a
  thousand. It is rounded to six places.
