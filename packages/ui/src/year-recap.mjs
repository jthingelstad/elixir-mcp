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

/** A clan year recap's headline facts (2026-12-06), as its summary card,
 *  its share picture and its link preview say them: the war weeks and
 *  first places, the members now, the clan score and the cards donated a
 *  week, each only when the recap holds it. */
export function clanRecapHeadlines(facts) {
  const f = facts ?? {};
  const out = [];
  const weeks = f.war?.weeks;
  const won = f.war?.first_places;
  if (Number.isInteger(weeks) && weeks > 0)
    out.push(
      Number.isInteger(won) && won > 0
        ? {
            key: "war",
            value: `${n(won)} of ${n(weeks)}`,
            label: "war weeks in first place",
          }
        : {
            key: "war",
            value: n(weeks),
            label: weeks === 1 ? "war week" : "war weeks",
          },
    );
  const members = f.members_now ?? f.growth?.members?.to;
  if (Number.isInteger(members) && members > 0)
    out.push({ key: "members", value: n(members), label: "members now" });
  const score = f.growth?.score?.to;
  if (Number.isInteger(score) && score > 0)
    out.push({ key: "score", value: n(score), label: "clan score" });
  const given = f.growth?.donations_per_week?.to;
  if (Number.isInteger(given) && given > 0)
    out.push({
      key: "donated",
      value: n(given),
      label: "cards donated a week",
    });
  return out;
}

/** The day a clan recap's record starts: its first war week in the
 *  record (YYYY-MM-DD), or null. */
export function clanRecapSince(facts) {
  const d = facts?.war?.since;
  return typeof d === "string" ? d.slice(0, 10) : null;
}

/** One line for a clan recap's link preview. */
export function clanRecapLine(year, facts) {
  const parts = clanRecapHeadlines(facts).map((h) => `${h.value} ${h.label}`);
  return parts.length
    ? `The clan's ${year} in Clash Royale: ${parts.join(", ")}.`
    : `The clan's ${year} in Clash Royale, on Elixir.`;
}

/** The clan recap's war-week strip, said in words (the colours alone
 *  never carry it): the war mode's pink for a River Race week, the
 *  accent's lavender for a Colosseum, a filled square for first place. */
export function clanWeeksLegend(year) {
  return `Every war week of ${year}: pink is a River Race week, lavender a Colosseum. A filled square is a first place.`;
}
