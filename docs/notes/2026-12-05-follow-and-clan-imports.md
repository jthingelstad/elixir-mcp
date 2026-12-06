# 2026-12-05 — Follow and Clan module imports

The web shell imports the signed-out Follow invitation from its own component.
The signed-in Follow page and its follow controls load through the route's
dynamic import.

Linked follows import the player mutations and block checks directly. The
claims package entry point re-exports its existing API. Claim writes retain
their account and subject locks and their transaction boundaries.

Clan management modules import their shared error class from
`manage/error.mjs`. The management service also exports that constructor for
existing callers.
