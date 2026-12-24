# 2026-12-24 — A block hides two clanmates from each other on the clan map

The player map, Near you and account pages already left out anyone in a
block with the reader, either way. The clan map did not. Jamie,
2026-12-24: "hide two people with a block from each other on their clan's
map".

- `readOwnedPlaces` takes the reading account, and a tag whose owner is in
  a block with them, either way, has no place for that reader. One
  statement, as before; the reader's own place is never affected.
- It holds for a leader as for a member: the block is between two people.
- `on_map` counts what the reader sees, so it drops by one with the pin.
  Nothing says why, and nothing is told to the other person.
- No migration, no MCP change.
