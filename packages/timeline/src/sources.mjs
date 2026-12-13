export const DAY_MS = 86_400_000;
/** Disclosed rungs and rules (§13.8): data, not code. */
export const QUIET_RUNGS_DAYS = [5, 10, 20];

/** Player-ledger kinds that are timeline items; the rest are counted. */
export const PLAYER_MOMENT_KINDS = [
  "badge_earned",
  "legendary_badge_earned",
  "arena_changed",
  "ranked_promotion",
  // A Ranked season's final league, at the season's end (0289).
  "ranked_season_finished",
  "best_trophies_band",
  "collection_level_step",
  "career_wins_step",
  "card_unlocked",
  // An Evolution or Hero form newly unlocked (#110, 0192).
  "card_form_unlocked",
  // Profile moments (0286, the owner 2026-11-17): a card at its top
  // level, the King Tower's level, the best challenge run, a 12-win run.
  "card_maxed",
  "king_tower_leveled",
  "challenge_best_run",
  "twelve_win_run",
  // The battle moments (0289, the owner 2026-11-17): a deck taken up in
  // one mode (ingest/deck-switch.mjs).
  "deck_switched",
  // The first win with a new card, form or tower troop (0289).
  "card_first_win",
];
export const CLAN_LEDGER_KINDS = [
  "member_joined",
  "member_left",
  "role_changed",
  "bracket_observed",
  "race_finished",
  "week_resolved",
];

/** A member's moments on a clan's timeline: all but the season finish,
 *  which every member who played says within hours of one another on
 *  the season's roll, one instant for the whole clan. It is a moment for
 *  the player's own followers, never a clan's feed (0289). */
export const CLAN_MEMBER_MOMENT_KINDS = PLAYER_MOMENT_KINDS.filter(
  (k) => k !== "ranked_season_finished",
);
export const ts = (ms) => `to_timestamp(${Math.floor(ms)} / 1000.0)`;

/* ------------------------------------------------------------------ */
/* Clan entry                                                          */
/* ------------------------------------------------------------------ */

/** The battles an observed window learned that were played more than a
 *  day before it opened: late captures, all of them, found by when the
 *  record learned them (the created_at index) and asked their
 *  participants by key. Every other battle a window learned was played
 *  since a day before `from`, on the clan's own (clan_tag, battle_time)
 *  range. */
export const learnedEarlierSql = (fromMs, toMs) =>
  earlierBattlesSql(ts(fromMs + 1), ts(toMs + 1), ts(fromMs - DAY_MS));

export const earlierBattlesSql = (start, end, before) =>
  `select b.battle_id from battle b
    where b.created_at >= ${start} and b.created_at < ${end}
      and b.battle_time < b.created_at - interval '1 day'
      and b.battle_time < ${before}`;
