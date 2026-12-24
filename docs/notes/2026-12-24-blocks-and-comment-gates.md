# 2026-12-24 — Blocks and the comment setting hold at every door

Found by reading the access rules against the code. The rules are the ones
already written ("A block is silent and works both ways", DECISIONS); these
doors did not hold them.

- **"Only people I follow" asks for a Verified player.** The setting let a
  reader comment when the owner followed a player the reader had claimed.
  A claim is not proof, so it now counts only a Verified one, as the
  opposite direction already did.
- **An account's page keeps its place from people in a block with it.** The
  player map and Near you already did. The page says nothing about why:
  null reads as no place set.
- **Blocking from a comment or a post needs to see it.** The answer names
  the person blocked, and ids are sequential, so the route now asks what a
  report asks: the item is one the reader may read now. The app sends the
  item with the comment's id.
- **A follow never outlives a block it raced.** The follow checked for a
  block before it wrote. It now looks again after, and ends what it wrote.
  The block commits before it ends follows, so one of the two always sees
  the other.
- **Refused words are not kept for someone who left.** The model can take
  12 seconds, and an account can be deleted meanwhile. The spend row stays,
  without the words.

No migration, no contract change. Not settled here: whether the clan map
should also hide the pins of two people in a block (it is the clan's map,
drawn for its members).
