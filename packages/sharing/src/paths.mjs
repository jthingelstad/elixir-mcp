import { ELIXIR_ORIGIN } from "@elixir-mcp/contracts";

export const SHARE_ID = /^[a-z2-7]{24}$/;
export const ITEM_ID = /^tl_[0-9a-f]{20}$/;
/** A shared year recap (0325): yr_<subject kind>_<tag without #>_<year>. */
export const RECAP_ITEM_ID =
  /^yr_(player|clan)_([0289PYLQGRJCUV]{3,12})_([0-9]{4})$/;
export function sharePath(id) {
  return SHARE_ID.test(String(id ?? "")) ? `/share/${id}` : null;
}
export function shareUrl(id) {
  const path = sharePath(id);
  return path ? `${ELIXIR_ORIGIN}${path}` : null;
}
/** The item id of a subject's recap of a year, or null for a subject that
 *  is not a canonical tag or a year that is not one. */
export function recapItemId(kind, tag, year) {
  const id = `yr_${kind}_${String(tag ?? "").replace(/^#/, "")}_${year}`;
  return RECAP_ITEM_ID.test(id) && Number.isInteger(year) ? id : null;
}
/** What a recap item id names: {kind, tag, year}, or null. */
export function recapOfItemId(id) {
  const m = RECAP_ITEM_ID.exec(String(id ?? ""));
  return m ? { kind: m[1], tag: `#${m[2]}`, year: Number(m[3]) } : null;
}
