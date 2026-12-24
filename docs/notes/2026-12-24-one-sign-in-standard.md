# 2026-12-24 — One sign-in standard

Jamie: "we do email sign in's all over the place. We've consolidated on
Turnstile there and I dont' want unique signin limit enforcement per",
then approved the same limits for Elixir, the thingelstad.com MCP, Thingy,
Release Notes and Road Sign Math.

What Elixir now does at both doors, in the same buckets
(`packages/auth/src/rate-limit.mjs`, `SIGNIN_LIMITS`):

- **Emails an hour:** 5 to an address from one network (it was 5 to an
  address from anywhere, which let a stranger use up someone's hour), 20
  to that address in all, 20 from one network (was 10), and 200 in all to
  addresses with no account. A network is an IPv4 address or an IPv6 /64;
  a +tag, and dots at Gmail, count as the same address.
- **Wrong codes a day for one address:** 20 from one network and 100 in
  all. Then no code is looked at; the emailed link still works. This
  replaces the 30 codes an hour from one caller of earlier today
  (`2026-12-24-refresh-rotation-and-code-tries.md`), which counted right
  codes too and did nothing against many callers guessing at one address.

Codes keep 15 minutes and five tries. Past the 200, a new address gets no
mail and the usual answer, because saying so would tell which addresses
have an account; the log line is `signin_new_address_ceiling`. The
Turnstile check at the door still only looks for a token (the relay does
the asking), as before.

Removing an account also clears its wrong-code counts.
