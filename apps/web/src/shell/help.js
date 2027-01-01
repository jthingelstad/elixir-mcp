import { CLAN_HELP } from "./clan-help.js";
import { HOME_HELP } from "../home/help.js";
import { STATS_HELP } from "../stats/help.js";
import { isStats, statsSlug } from "../stats/stats.js";
import { SETTINGS_HELP } from "../views/account/help.js";
import { ADMIN_HELP } from "../views/help.js";
import { settingsHere } from "../lib/settings.js";

/**
 * What the Help drawer says for an address. The text sits next to each page,
 * and only the lookup is here. `area` is what a note from the drawer files
 * under: stored `console` reads as Elixir.
 */
const FALLBACK = {
  title: "this page",
  docs: "home",
  lines: [
    "Elixir records your Clash Royale battles so you can look back at them.",
  ],
};

export function helpFor(path) {
  const clean = String(path ?? "").replace(/\/$/, "");
  const [, first, second] = clean.split("/");
  const area = (page, name = "console") => ({ ...page, area: name });
  // Stats, under Profile (You until 2026-11-17) since 2026-11-12, keeps the
  // stored area `ladder`.
  if (isStats(clean))
    return area(STATS_HELP[statsSlug(clean)] ?? STATS_HELP.season, "ladder");
  if (first === "timeline") return area(HOME_HELP.today);
  if (first === "home")
    return area(HOME_HELP[second ?? "today"] ?? HOME_HELP.today);
  if (first === "clan") return area(CLAN_HELP, "clan");
  if (first === "settings") {
    const here = settingsHere(clean);
    if (here?.page === "admin") return area(ADMIN_HELP);
    return area(SETTINGS_HELP[here?.page] ?? SETTINGS_HELP.profile);
  }
  return area(FALLBACK);
}
