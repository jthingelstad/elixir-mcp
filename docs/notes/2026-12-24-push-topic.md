# 2026-12-24 — Close friends pushes reach Apple devices

Found in the 2026-12-24 project review, in the relay's log: every
`close_friends` push refused with a 400 since the log begins (2026-11-24),
and one `followers` push, while `clan_actions`, `cheers` and `answers`
went through.

The relay sent the kind's own words as the push `Topic` header. A topic is
base64url text (RFC 8030), and Apple decodes it: a length one more than a
multiple of four decodes to nothing, so `close-friends` (13) and
`followers` (9) were refused while `clan-actions` (12), `cheers` (6) and
`answers` (7) passed. Google's service does not decode it. The topic is now
the kind encoded as base64url, which every service can read, and a test
holds every kind to it.

A refusal now logs the push service's own reason (Apple's bounded `reason`
word, never the rest of the answer), so the next one names itself.
