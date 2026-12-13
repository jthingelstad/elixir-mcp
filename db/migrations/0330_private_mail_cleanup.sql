-- Resolve private issue keys while feedback still exists. The app can
-- clear only these issues, never shared clan mail or another person's
-- send. A live run follows the account's send deletion. No history scan
-- or repair at deploy. A previous writer can still run unchanged.
set local lock_timeout = '5s';

create function public.remove_private_issues(person uuid, preview boolean)
returns integer language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
declare owned bigint[];
begin
  select array_agg(i.issue_id) into owned
    from public.email_issue i
   where ((i.kind in ('tracking_report','digest_daily','digest_season',
                      'activity_today','year_recap_ready','milestone','arena_week',
                      'collector_activity') and i.subject_key=person::text)
      or (i.kind='feedback_answer' and i.subject_key in
            (select feedback_id::text from public.feedback where account_id=person))
      or (i.kind='collector_activity' and i.period_key like 'collector-upgrade/%'
          and i.subject_key in
            (select gateway_id::text from public.gateway where owner_account_id=person)))
     and not exists (select from public.email_send s where s.issue_id=i.issue_id
                     and (not preview or s.account_id<>person));
  if preview is false then
    delete from public.email_issue where issue_id=any(owned);
  end if;
  return coalesce(cardinality(owned),0);
end $$;
revoke all on function public.remove_private_issues(uuid,boolean) from public;
