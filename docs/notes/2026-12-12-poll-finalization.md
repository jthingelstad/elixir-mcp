# 2026-12-12 — Finish the response before advancing a Timeline bookmark

A failed poll could advance the reader before the season query or the MCP size check. The handler finishes the window reads first. A short transaction around the monotonic bookmark update lets pending counts see the new position and rolls it back on failure. The server cannot know whether a connection broke after commit. Consumers that need their own acknowledgement can still keep a local cursor and poll with `mark_read: false`.

The audited invoker applies the request ID and quota before rendering. Capture and the audit use the result the protocol sends, including a size refusal. The 48,000 character cap stays the same. The audit counts UTF-8 bytes of the final result text.
