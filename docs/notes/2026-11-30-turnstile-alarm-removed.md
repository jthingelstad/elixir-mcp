# 2026-11-30 — the dropped-mail alarm becomes a daily count

Jamie, 2026-11-30, on finding 12 CloudWatch alarms in the account where
the rule said ten:

> I do not want to pay for additional cloudwatch alarms. They are
> expensive and we can do the same with Dagu when it is really needed.
> Remove four of the alarms. Agents seem to love to create these and it
> just creates email alerts with cost. Not helpful.

The four removed are the four made on 2026-11-28: Throwing Wood's three
and this stack's `elixir-mcp-turnstile-mail-dropped`
(`docs/notes/2026-11-28-turnstile-mail-dropped-alarm.md`). The account
is back to the eight it had before that day, and this stack to two.

## What changed here

`TurnstileMailDroppedAlarm` is gone from the template.
`TurnstileMailDroppedFilter` stays, so the metric
`ElixirMCP/Turnstile MailDropped` is still written for each sign-in
mail the relay drops under enforce.

## What watches it now

otto-ops' `check-cloud-metrics` counts the metric over the 24 hours to
05:00 Central (otto-ops #129, the same morning) and the 05:55 digest
lists a count above zero under "Errors and refusals". The alarm never
mailed anyone: its message went to the `projects-ops-alerts` queue,
which nothing reads until that same digest. So a drop is seen at the
same hour as before, as a count of mails where the alarm gave a count
of five-minute runs.

`TurnstileMode` is still `observe`, where nothing counts, so the alarm
had never fired.

## The rule from here

No new CloudWatch alarm in this stack. A new watch is a line in
otto-ops' `config/cloud-metrics.yaml`, and
`services/mcp/test/infra-controls.test.mjs` holds the list at two.
