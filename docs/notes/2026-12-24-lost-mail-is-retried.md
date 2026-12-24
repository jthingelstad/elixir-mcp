# A mail lost on the way is sent by the retry

2026-12-24. Found in the 2026-12-24 project review.

A digest or collector mail whose write or statement failed was counted
and the run still succeeded, so Lambda never retried it. The next run is
a period later and tells only its own period, so that person's week,
season or day was never sent.

- A scheduled mail run with any failure now fails the invocation
  (`runNeedsRetry`), and the async retry sends only what the send ledger
  lacks. A forced run never asks for it: it skips the ledger, so a retry
  would mail everyone twice. An ops run for one account still answers
  with its result.
- A mail that left but could not be written to the ledger (`unrecorded`)
  stops the retry, which would send it a second time.
- The activity mail stopped at the first person whose mail threw, which
  held everyone after them. It now carries on, counts the failure and
  fails at the end for the same retry.

`email-run.test.mjs` and `activity-today.test.mjs` pin both.
