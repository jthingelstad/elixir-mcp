export const BEST_TROPHIES_BAND = 500;
export const CAREER_WINS_STEP = 1000;

/** Did two observations cross at least one multiple of the step on the way up? */
export const crossed = (before, after, step) =>
  typeof before === "number" &&
  typeof after === "number" &&
  Math.floor(after / step) > Math.floor(before / step);

/** The ending collection level determines the step for both observations. */
export const collectionLevelStep = (level) =>
  level < 100 ? 5 : level < 1000 ? 50 : 100;
