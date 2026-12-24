# The web API lists only the outbox keys it reads

2026-12-24. Found in the 2026-12-24 project review.

The web API's role could list the whole outbox bucket and the whole
archive bucket. It needs neither.

- **Archive:** the list is removed. Every read there is one exact key (a
  sent mail's body, a captured call), and both readers already treat a
  failed read as a miss, so a missing body now answers AccessDenied
  instead of NoSuchKey and renders the same way.
- **Outbox:** the status page's stuck-mail count pages through `email/`,
  so that list is now limited to `email/*`. The clan bridges' reply keys
  (`clan-model/reply/*`, `clan-discord/reply/*`) join the exact-key,
  one-result list the Discord timeline state already had, because a
  reply that is not there yet now answers AccessDenied and
  `model-storage.mjs` confirms its absence with that list.

Nothing a person sees changes. `infra-controls.test.mjs` pins that every
list the role has is on the outbox and names its prefixes.
