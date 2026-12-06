/** Whether a kind of mail is on for an account, as SQL: the account's own
 *  switch for the kind; else off when its Every email switch is off (the
 *  `all` row, 0327); else the kind's default (contracts emailKindDefault).
 *
 *  Every email off writes a row for each kind there is that day, and the
 *  `all` row beside them, so a kind born later is off for that account
 *  too (2026-12-06: before 0327 an account with every email off got the
 *  activity mail and the daily and season digests, born after its flip,
 *  at their defaults). A kind's own row still wins: one kind turned back
 *  on after Every email off is on.
 *
 *  `account` and `kind` are SQL expressions (a column, a `$n`), `fallback`
 *  the default's: a boolean parameter or a literal. */
export function emailOnSql(account, kind, fallback) {
  return `coalesce(
    (select p.enabled from account_email_pref p
      where p.account_id = ${account} and p.kind = ${kind}),
    (select false from account_email_pref p
      where p.account_id = ${account} and p.kind = 'all' and not p.enabled),
    ${fallback})`;
}
