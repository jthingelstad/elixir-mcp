# Refresh rotation is one statement; code tries have a per-caller ceiling

2026-12-24. Two items from the 2026-12-24 project review.

## Refresh rotation

Rotating a refresh token was three statements: mark the old one rotated,
write the new access token, write the new refresh token. Two live refresh
tokens were never possible (a raced redemption loses the conditional
write and the family is revoked). The gap was the other way: a failure
after the first statement left the old token spent with no successor, so
the client's retry looked like a replay, the family was revoked and the
person had to authorize again.

It is now one statement, so the old token is rotated and both successors
are written together or not at all. A lost response (the rotation
committed and the client never heard) still ends in a fresh
authorization on the retry: that is replay detection working as designed,
and a grace window for it would weaken it.

## Code tries

Each sign-in code has five tries, and mail has per-address and per-caller
ceilings. The code step itself had no per-caller ceiling. One caller may
now submit 30 codes an hour, website and OAuth sign-in together, checked
before the code is looked at so a refused try spends none of the code's
own. A person submits one or two.

Not changed, and Jamie's call: the per-address mail ceiling is also how
someone else can use up an address's five mails for the hour. Tracked on
the Otto Daily page.
