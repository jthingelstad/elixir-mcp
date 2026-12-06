# 2026-12-05 — Make the post refresh scope explicit

After a post write, the query client cancels and invalidates cached reads
across the app. The hook now uses an explicit unfiltered query match.
A regression test exercises the hook with an unrelated cached read.
