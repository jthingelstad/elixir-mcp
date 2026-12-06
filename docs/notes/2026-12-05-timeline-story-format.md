# 2026-12-05 — Keep the Timeline's stored item format together

The story builder and store share the module that maps internal fields
to and from persisted JSON. Existing Timeline entry points still export
the story accessors. A round-trip test covers older rows, the stored key
names, and the public JSON seen by a reader.

The parity fixture takes its read time after writing its stories. Both
readers compare the same window even if the test waits for a scratch
database long enough for a wall-clock window to become historical.
