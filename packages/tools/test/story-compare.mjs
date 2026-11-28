/**
 * The tests' own yardstick for the stored stories, since the shadows and
 * their comparison left the code (docs/notes/2026-11-28-timeline-stored-weeks-removed.md):
 * a subject's rows in a window beside a computed timeline, as counts and
 * ids, and a finished item's whole content as one hash.
 */
import { createHash } from "node:crypto";
import { saidStories, storedItem } from "../src/activity/entries.mjs";
import { storyForm, unstored } from "../src/activity/story-store.mjs";

/** JSON with every object's keys sorted, so equal items hash equal. */
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}

/** A finished item's whole content, reader's fields included. */
export const finishedHash = (it) =>
  createHash("sha256")
    .update(canonical(JSON.parse(JSON.stringify(storedItem(it)))))
    .digest("hex");

/**
 * The window's rows as a read serves them (no people item, no quiet
 * crossing the window's build drops) beside `items`: how many each side
 * holds, and the ids only one side holds or that differ in revision or
 * content.
 */
export async function compareStories(
  db,
  kind,
  tag,
  items,
  { fromMs, toMs, visibilities },
) {
  const { rows: held } = await db.query(
    `select story_id, kind, section, revision, content_hash, at, sort_at,
            observed_at, max(built_at) over () as newest_built_at
       from timeline_story
      where subject_kind = $1 and subject_tag = $2
        and sort_at > $3 and sort_at <= $4
        and visibility = any($5::text[])
        and section <> 'people'`,
    [
      kind,
      tag,
      new Date(fromMs).toISOString(),
      new Date(toMs).toISOString(),
      visibilities,
    ],
  );
  const rows = saidStories(held);
  const stored = new Map(rows.map((r) => [r.story_id, r]));
  const out = {
    computed: 0,
    stored: rows.length,
    only_computed: 0,
    only_stored: 0,
    revision: 0,
    content: 0,
    ids: { only_computed: [], only_stored: [], revision: [], content: [] },
    newest_built_at: held[0]?.newest_built_at
      ? new Date(held[0].newest_built_at).toISOString()
      : null,
  };
  const note = (bucket, id) => {
    out[bucket] += 1;
    out.ids[bucket].push(id);
  };
  const seen = new Set();
  for (const it of items) {
    if (unstored(it) || seen.has(it.id)) continue;
    seen.add(it.id);
    out.computed += 1;
    const row = stored.get(it.id);
    if (!row) note("only_computed", it.id);
    else if (row.revision !== (it.revision ?? 1)) note("revision", it.id);
    else if (row.content_hash !== storyForm(it).content_hash)
      note("content", it.id);
  }
  for (const id of stored.keys()) if (!seen.has(id)) note("only_stored", id);
  return out;
}
