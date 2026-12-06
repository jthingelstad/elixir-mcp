/** SQL true when accounts `$a` and `$b` are in a block either way. Takes
 *  two SQL expressions; a column must be qualified by its table's alias
 *  (`tc.account_id`), or inside the subquery it names account_block's own
 *  column (Codex on #1078). */
export const blockedSql = (a, b) =>
  `exists (select 1 from account_block ab
            where (ab.account_id = ${a} and ab.blocked_account_id = ${b})
               or (ab.account_id = ${b} and ab.blocked_account_id = ${a}))`;

/** SQL true when account `account` is in a block either way with the
 *  account that verified player `tag` (its primary or an alt). Takes two
 *  SQL expressions, qualified as for blockedSql. A player nobody verified
 *  has no owner, so nothing to be blocked with. */
export const ownerBlockedSql = (account, tag) =>
  `exists (
      select 1 from claim visible_friend_owner
       where visible_friend_owner.player_tag = ${tag}
         and visible_friend_owner.status = 'verified'
         and (visible_friend_owner.is_primary
              or visible_friend_owner.relationship in ('primary', 'alt'))
         and ${blockedSql(account, "visible_friend_owner.account_id")})`;

/** A current, visible player follow from a qualified claim alias. The
 * recording may survive a block (for example an imported old watch), but
 * it is no social association while a block with its verified owner stands.
 * Public follows, social discovery and derived Stamps eligibility use this
 * one rule. Saved recording controls and quota still read the held claim. */
export const visibleFriendSql = (claim) =>
  `(${claim}.relationship = 'friend' and not ${claim}.is_primary
    and not ${ownerBlockedSql(`${claim}.account_id`, `${claim}.player_tag`)})`;

/** Whether two accounts are in a block, either way. */
export async function blockedEitherWay(db, a, b) {
  if (!a || !b || a === b) return false;
  const { rows } = await db.query(
    `select ${blockedSql("$1::uuid", "$2::uuid")} as blocked`,
    [a, b],
  );
  return rows[0]?.blocked === true;
}

/** Every account in a block with `accountId`, either way: a Set of ids. */
export async function blockedWith(db, accountId) {
  if (!accountId) return new Set();
  const { rows } = await db.query(
    `select blocked_account_id as id from account_block where account_id = $1
     union
     select account_id from account_block where blocked_account_id = $1`,
    [accountId],
  );
  return new Set(rows.map((r) => r.id));
}
