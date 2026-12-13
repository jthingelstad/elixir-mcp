/**
 * Reconcile runtime privileges under the migration lock, after the ladder.
 * New tables have no runtime access until explicitly assigned here.
 * The owner stays on migrate. No grants, role names or passwords come from
 * an invocation payload.
 */
import pg from "pg";

const collectorNoDelete = [
  "battle",
  "battle_participant",
  "api_receipt",
  "api_payload",
  "gateway",
];
const policy = {
  app: {
    read: `
      api_payload api_receipt arena badge_art battle battle_participant
      battle_participant_round battlelog_read_gap capture_audit
      capture_efficiency_daily card card_role card_role_version clan_membership
      clan_snapshot_daily collector_fetch_error collector_release_history deck
      deck_alias mail_archive_cleanup email_issue email_send game_event game_event_day live_fetch_result
      mode_season passport_launch player_badge player_card
      player_daily_battle_rollup player_pol_season player_profile_membership
      player_progress_daily player_snapshot_daily player_week_form
      public_stats_cache season timeline_story timeline_story_subject
      war_attendance_day war_participation war_period war_period_anchor
      war_period_log war_week war_week_clan year_recap year_recap_attempt
      year_recap_notice`,
    write: `
      account account_block account_clan account_clan_declined account_discord
      account_email_pref account_event account_follow account_passport account_post
      account_profile_list account_push_pref account_stamp_earned account_stamp_fact
      account_visit_day admitted_read_day attested_fact bell_seen budget_charge
      budget_state claim claim_challenge clan clan_activity_discord
      clan_activity_discord_told clan_event clan_lifecycle clan_state comment_check
      comment_conversation comment_conversation_read comment_report comment_setting
      credential_refusal discord_login discord_post discord_run family_oauth_client
      feedback feedback_ref gateway home_clan_card job magic_login mcp_call_audit
      oauth_client oauth_code oauth_family oauth_token player player_event
      player_nickname poll_state post_report push_notice push_subscription
      rate_limit recording service_token session timeline_cheer timeline_clan_reader
      timeline_comment timeline_discord timeline_feed_link timeline_reader
      timeline_share year_recap_discord`,
  },
  collector: {
    read: `
      account_clan_declined card_role card_role_version claim collector_release
      collector_release_history deck_alias`,
    write: `
      account_clan admitted_read_day api_payload api_receipt arena badge_art battle
      battle_participant battle_participant_round battlelog_high_water
      battlelog_read_gap budget_charge budget_state capture_audit card clan
      clan_event clan_lifecycle clan_membership clan_snapshot_daily
      collector_fetch_error collector_version_event deck game_event game_event_day
      gateway job live_fetch_result mode_season player player_badge player_card
      player_daily_battle_rollup player_event player_pol_season
      player_profile_membership player_progress_daily player_snapshot_daily
      poll_state rate_limit recording season war_attendance_day war_participation
      war_period war_period_anchor war_period_log war_week war_week_clan`,
  },
  worker: {
    read: `
      account_block account_discord account_email_pref account_passport
      account_push_pref account_stamp_earned bell_seen card_role card_role_version
      collector_release_history collector_release_note deck_alias oauth_client
      mail_archive_cleanup post_report service_token timeline_cheer timeline_share`,
    write: `
      account account_clan account_clan_declined account_event account_follow
      account_post admitted_read_day api_payload api_receipt arena attested_fact
      badge_art battle battle_participant battle_participant_round
      battlelog_high_water battlelog_read_gap budget_charge budget_state
      capture_audit capture_efficiency_daily card claim clan clan_activity_discord
      clan_activity_discord_told clan_event clan_lifecycle clan_membership
      clan_snapshot_daily clan_state collector_fetch_error collector_version_event
      comment_check credential_refusal deck discord_post discord_run
      email_issue email_send feedback feedback_ref game_event game_event_day gateway
      job live_fetch_result mcp_call_audit mode_season
      payload_shape_seen player player_badge player_card
      player_daily_battle_rollup player_event player_nickname player_pol_season
      player_profile_membership player_progress_daily player_snapshot_daily
      player_week_form poll_state public_stats_cache push_notice push_subscription
      rate_limit recording season timeline_clan_reader timeline_comment
      timeline_discord timeline_discord_told timeline_reader timeline_story
      timeline_story_subject war_attendance_day war_participation war_period
      war_period_anchor war_period_log war_week war_week_clan week_form_run
      year_recap year_recap_attempt year_recap_notice`,
  },
};

// Restrict the collector to the columns needed for automatic clan follows,
// locks and wakeups. SELECT FOR UPDATE requires one column's UPDATE grant.
const collectorColumns = [
  [
    "select (account_id,kind,status,is_owner,role,max_player_recordings,auto_follow_clan), update (auto_follow_clan)",
    "account",
  ],
  ["insert", "account_event"],
  ["select (account_id,enabled)", "timeline_discord"],
  ["select (clan_tag,enabled)", "clan_activity_discord"],
];

const names = (text) => text.trim().split(/\s+/);
const sqlList = (tables) =>
  tables.map((t) => "public." + pg.escapeIdentifier(t)).join(", ");

// Caller owns the transaction. Scratch tests use unique, rolled-back roles.
export async function grantRuntime(db, kind, name) {
  const role = pg.escapeIdentifier(name);
  const { read, write } = policy[kind];
  const writers = names(write);
  const reads = names(read);
  const managed = [
    ...new Set(
      Object.values(policy).flatMap((p) => names(p.read + " " + p.write)),
    ),
  ];
  await db.query(`revoke all privileges on ${sqlList(managed)}, public.schema_migrations from ${role};
   revoke all privileges on all sequences in schema public from ${role};
   revoke all privileges on schema public from ${role};
   grant usage on schema public to ${role};
   grant select on ${sqlList(reads)} to ${role};
   grant select, insert, update, delete on ${sqlList(writers)} to ${role}`);
  if (kind === "app" || kind === "worker")
    await db.query(
      `grant insert,delete on public.mail_archive_cleanup to ${role}`,
    );
  if (kind === "collector") {
    // Admission upserts the record. Only maintenance removes history.
    await db.query(
      `revoke delete on ${sqlList(collectorNoDelete)} from ${role}`,
    );
    for (const [grant, table] of collectorColumns)
      await db.query(`grant ${grant} on public.${table} to ${role}`);
  } else {
    await db.query(`grant select (id) on public.schema_migrations to ${role}`);
  }
  if (kind === "app") {
    await db.query(
      `grant execute on function public.remove_private_issues(uuid,boolean) to ${role}`,
    );
    // The signed-in account removal also deletes these dependent rows.
    await db.query(`grant select,delete on public.timeline_discord_told,
      public.collector_version_event,public.email_send,public.year_recap_notice to ${role}`);
  }
  if (kind === "worker") {
    // Jobs may clear an expired address but cannot mint a session.
    await db.query(
      `grant update (last_seen_from) on public.session to ${role}`,
    );
    // Retention selects and deletes batches from a closed list.
    await db.query(`grant select,delete on public.account_visit_day,public.claim_challenge,
    public.oauth_family,public.oauth_token,public.session,public.discord_login,public.magic_login,
    public.oauth_code,public.year_recap_discord,public.timeline_cheer,public.timeline_share to ${role}`);
  }
  const { rows } = await db.query(
    `select distinct s.relname from pg_class s
  join pg_depend d on d.objid=s.oid and d.classid='pg_class'::regclass and d.deptype in ('a','i')
  join pg_class t on t.oid=d.refobjid
  where s.relkind='S' and s.relnamespace='public'::regnamespace
    and t.relnamespace='public'::regnamespace and t.relname=any($1::text[])`,
    [kind === "collector" ? [...writers, "account_event"] : writers],
  );
  if (rows.length)
    await db.query(
      `grant usage on sequence ${sqlList(rows.map((r) => r.relname))} to ${role}`,
    );
}

// Only the prepare stage can establish or rotate logins, while every
// runtime still uses the old connection. Pass passwords as bound values,
// never SQL text, migration data, diagnostics or invocation arguments.
async function provision(db, kind, value, prepare) {
  const name = "elixir_runtime_" + kind;
  const role = pg.escapeIdentifier(name);
  const {
    rows: [existing],
  } = await db.query(
    `select shobj_description(oid,'pg_authid') as marker,
   rolcanlogin and not (rolsuper or rolcreaterole or rolcreatedb or rolreplication or rolbypassrls)
   and not exists (select from pg_auth_members where member=r.oid) as limited
   from pg_roles r where rolname=$1`,
    [name],
  );
  if (
    existing &&
    (!existing.limited || existing.marker !== "elixir managed runtime")
  )
    throw new Error("unexpected database role");
  if (prepare) {
    if (!existing)
      await db.query(`create role ${role} login noinherit;
     comment on role ${role} is 'elixir managed runtime'`);
    await db.query(`select pg_temp.set_runtime_login($1,$2)`, [name, value]);
  } else if (!existing) throw new Error("missing database role");
  await grantRuntime(db, kind, name);
}

// Under the migration advisory lock. Each login is checked on a fresh
// TLS connection before the deploy may direct any runtime to it.
export async function reconcileRuntime(db, env) {
  const stage = env.DATABASE_ACCESS ?? "legacy";
  if (stage === "legacy") return false;
  const logins = Object.keys(policy).map((kind) => [
    kind,
    env["DB_" + kind.toUpperCase() + "_PASSWORD"],
  ]);
  if (
    logins.some(
      ([, v]) => typeof v !== "string" || v.length < 40 || /[^!-~]/.test(v),
    ) ||
    new Set(logins.map(([, v]) => v)).size !== logins.length
  ) {
    // Before a flip the runner sees the old stack. If preparation has
    // bad keys, let a recovery deploy replace them. No login is ready,
    // so checkDatabaseAccess still refuses every traffic switch.
    if (stage === "prepare") {
      console.warn(
        "Runtime logins not ready. Check for three distinct generated passwords, each at least 40 printable ASCII characters without spaces.",
      );
      return false;
    }
    throw new Error("Expected three distinct runtime database keys");
  }
  await db.query("begin");
  try {
    await db.query("set local lock_timeout='5s'");
    if (stage === "prepare")
      await db.query(`set local password_encryption='scram-sha-256';
    create or replace function pg_temp.set_runtime_login(n text,p text) returns void
    language plpgsql as $fn$
    begin
      execute format('alter role %I password %L',n,p);
    end $fn$`);
    for (const [kind, value] of logins)
      await provision(db, kind, value, stage === "prepare");
    await db.query("commit");
  } catch {
    await db.query("rollback").catch(() => {});
    throw new Error("Runtime database grants failed");
  }
  for (const [kind, value] of logins) {
    // Use the migration client's endpoint and TLS settings. Pass the
    // runtime password directly, just as pg does with PGPASSWORD.
    const user = "elixir_runtime_" + kind;
    const probe = new pg.Client({
      host: db.host,
      port: db.port,
      database: db.database,
      ssl: db.ssl,
      user,
      password: value,
      connectionTimeoutMillis: 5000,
    });
    try {
      await probe.connect();
      const {
        rows: [row],
      } =
        await probe.query(`select current_user as name, has_schema_privilege('public','create') as ddl,
    has_table_privilege('public.schema_migrations','update') as ledger`);
      if (row.name !== user || row.ddl || row.ledger) throw new Error();
      if (kind === "collector") {
        // Check effective access through this actual runtime login,
        // including any privileges inherited from PUBLIC.
        const excess = await probe.query(
          "select from unnest($1::text[]) as t(name) where has_table_privilege('public.'||name,'DELETE')",
          [collectorNoDelete],
        );
        if (excess.rowCount) throw new Error();
      }
      await probe.query(
        kind === "collector"
          ? "select job_id from job limit 0"
          : "select account_id from account limit 0",
      );
    } catch {
      throw new Error("Runtime database login check failed for " + kind);
    } finally {
      await probe.end().catch(() => {});
    }
  }
  return true;
}
