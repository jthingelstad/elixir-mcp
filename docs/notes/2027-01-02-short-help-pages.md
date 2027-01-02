# 2027-01-02 — Short help pages

The owner asked for it: "you should shorten that", of Your account, and "nobody is
going to read a novel". The 40 pages for players, clans and connecting an AI app went
from about 52,000 words to about 14,500.

- A page says how to do each thing and who can see what. Edge cases and descriptions
  of how screens behave are gone. Older versions are in git.
- Privacy, Terms and the reference pages (the record, the protocol, the tools) keep
  their words.
- The attested-fact table and the cheer ids moved from Timeline to Timeline kinds,
  because only a program needs them.
- Every anchor something points at is still there.
- `elixir_docs` serves the same pages, so an agent loses the same edge cases.

The same pull request fixes `services/jobs/test/year-recap.test.mjs`, which failed on
unchanged code from 06:35 UTC on January 2. Its later nights were fixed dates in
January 2027, and the real clock had passed the first one. They now count from the
day the test runs.
