/**
 * A clan's stored stories, written (docs/notes/2026-11-26-timeline-story-clans.md,
 * docs/notes/2026-11-28-timeline-stored-weeks-removed.md).
 *
 * The timeline-sync lane runs refreshClanStories on a `{ v: 1,
 * story_clan, since }` wake, which the jobs' sweep and a reader that
 * served a clan's rows as written send: it writes the clan's rows
 * (story-store.mjs writeSubjectStories, kind `clan`) over the clan's span
 * ending now. Every reader of a clan's stories cuts them from these rows
 * (entries.mjs storedClanTimeline).
 */
import { refreshSubjectStories, storySpan } from "./story-store.mjs";

/**
 * A clan wake's run (the lane): write the clan's rows over its span
 * ending `now` (a write already begun after `since` serves the wake).
 * Returns the write's counts with `write_ms`.
 */
export async function refreshClanStories(
  db,
  tag,
  { since = null, now = Date.now() } = {},
) {
  const span = storySpan(now, "clan");
  const started = Date.now();
  const written = await refreshSubjectStories(db, "clan", tag, {
    since,
    span,
  });
  return { ...written, write_ms: Date.now() - started };
}
