/** A year recap's headline facts, as its summary card, its share picture
 *  and its link preview all say them (2026-12-06): battles, game modes,
 *  best trophies and cards donated, each only when the recap holds it.
 *  Counts only: no rate, rank or comparison. Plain JS so the web app and
 *  the server share one list. */

const n = (v) => Number(v).toLocaleString("en-US");

/** [{key, value, label}] in the summary's order, at most four. */
export function recapHeadlines(facts) {
  const f = facts ?? {};
  const out = [];
  const battles = f.activity?.battles;
  if (Number.isInteger(battles) && battles > 0)
    out.push({ key: "battles", value: n(battles), label: "battles" });
  const modes = f.modes?.played?.length ?? 0;
  if (modes > 0)
    out.push({
      key: "modes",
      value: n(modes),
      label: modes === 1 ? "game mode" : "game modes",
    });
  const best = f.modes?.trophy_road?.best_trophies;
  if (Number.isInteger(best) && best > 0)
    out.push({ key: "best", value: n(best), label: "best trophies" });
  const donated = f.giving?.donated;
  if (Number.isInteger(donated) && donated > 0)
    out.push({ key: "donated", value: n(donated), label: "cards donated" });
  return out;
}

/** The day a recap's record starts: its first profile read, else its
 *  first battle (YYYY-MM-DD), or null. */
export function recapSince(facts) {
  const s = facts?.since ?? {};
  const d = s.reads ?? s.battles;
  return typeof d === "string" ? d.slice(0, 10) : null;
}

/** One line for a link preview: "2026 in Clash Royale: 1,234 battles, ...". */
export function recapLine(year, facts) {
  const parts = recapHeadlines(facts).map((h) => `${h.value} ${h.label}`);
  return parts.length
    ? `${year} in Clash Royale: ${parts.join(", ")}.`
    : `${year} in Clash Royale, on Elixir.`;
}
