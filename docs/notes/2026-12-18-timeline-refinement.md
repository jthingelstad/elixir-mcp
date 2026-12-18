# 2026-12-18 — A refinement pass on the Timeline

Jamie, 2026-12-18: the Timeline is "just a little messy"; a refinement
pass, starting here. Read on the live Timeline before changing it.

## What was wrong

- **Every moment was a full card.** `smallMoment` refused any item with a
  clan subject, meant for a clan's own item. Every player moment also
  names the player's clan, so none was ever small: a Card Mastery rung
  took as much room as an 18-battle session. The rule now uses
  `isClanItem`, the same test the card uses for its clan band (moved
  from `FeedItem.jsx` to `logic.js`).
- **Collection level steps and quiet spells** drew as a bare sentence in
  large bold beside a grey star. Both are now small moments.
- **The same player twice in a row** repeated the face, name and rule.
  `FeedRows` now joins back-to-back cards about one player: the later
  ones keep their time and drop the avatar and name (still read by a
  screen reader). Never across the "New since" line, an opened item's
  evidence, a clan's own item, a post or a product update.
- **The action row** was a quarter of every item on a phone: bordered
  pills and "💬 0" on everything. The row is borderless now (your own
  cheer stays filled), share is faint until hovered, and the count shows
  only above zero. Hit targets are unchanged.
- **The rail**: the week's modes stay one row; a row's label is smaller
  than its panel's title.

## Taken out

Jamie: "this stuff was an interesting test but in reality is just
clutter". The Timeline's "A clanmate who plays your cards" card and its
dismissal store (`elixir.home.spotlight-dismissed:*` stays in browsers,
unread), and the "N friends played <event> this week" rows with
`shared_events` and `services/web-api/src/shared-play.mjs`. Find › Your
clan still lists every match. The phone filter chips keep wrapping
(2026-11-16).
