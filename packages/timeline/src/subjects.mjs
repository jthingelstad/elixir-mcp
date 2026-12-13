// Window bounds compare at the millisecond precision the tool serves
// (Gym #245): created_at keeps microseconds, so an item echoed at
// 17:06:27.573 sat past a window ending at .573. (from, to] is written
// ">= from + 1 ms" and "< to + 1 ms", which is the same for a column
// stored in milliseconds and index-friendly for one in microseconds.

/* ------------------------------------------------------------------ */
/* Subjects                                                            */
/* ------------------------------------------------------------------ */

/**
 * The subjects an account hears about (§13.5): every claim with notify on
 * as a player entry, every added clan with notify on as a clan entry.
 * Members of a followed clan are NOT subjects; they live inside the clan
 * entry and on the clan's timeline.
 */
export async function subjectsFor(db, accountId) {
  const { rows: players } = await db.query(
    `select c.player_tag, c.relationship, nn.nickname
       from claim c
       left join player_nickname nn
         on nn.account_id = c.account_id and nn.player_tag = c.player_tag
      where c.account_id = $1 and c.notify
      order by c.is_primary desc, c.relationship, c.player_tag`,
    [accountId],
  );
  const { rows: clans } = await db.query(
    `select clan_tag, scope from account_clan
      where account_id = $1 and notify order by clan_tag`,
    [accountId],
  );
  return [
    ...players.map((r) => ({
      kind: "player",
      tag: r.player_tag,
      relationship: r.relationship,
      nickname: r.nickname ?? null,
    })),
    ...clans.map((r) => ({ kind: "clan", tag: r.clan_tag, scope: r.scope })),
  ];
}

/** The person accounts `accountId` follows (0277), for Home's people
 *  items and the subjects key: a follow or an unfollow rebuilds the week. */
export async function followedAccountIds(db, accountId) {
  const { rows } = await db.query(
    `select f.followed_account_id as id
       from account_follow f
       join account a on a.account_id = f.followed_account_id
                     and a.kind = 'person' and a.status = 'approved'
      where f.account_id = $1
      order by f.followed_account_id`,
    [accountId],
  );
  return rows.map((r) => r.id);
}
