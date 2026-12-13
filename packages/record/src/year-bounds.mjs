/** The year's bounds, UTC. */
export function yearBounds(year) {
  return { fromMs: Date.UTC(year, 0, 1), toMs: Date.UTC(year + 1, 0, 1) };
}
