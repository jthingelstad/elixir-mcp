# Web push: one account's failure stays its own

2026-12-24, from the project review.

The web push run told accounts one after another with nothing around each
one, so an error while reading one account's switches or building its notice
ended the run and the accounts after it waited for the next minute. Mail and
the relay already isolate each row.

Each account now runs in its own `try`. A failure is counted in the run's
`failed` and logged as `web_push_account_failed` with the error text and no
account. Nothing is marked sent for that account, so the next run picks it
up. No security side: it is reliability only.
