import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createTestAccount } from "./fakes.mjs";
import { createHandler } from "@elixir-mcp/clan/handler.mjs";
import { createMemoryLedger } from "@elixir-mcp/clan-state";
import {
  createManageService,
  ratingsOf,
  rateWith,
  ManageError,
} from "@elixir-mcp/clan/manage/service.mjs";
import { createScout } from "@elixir-mcp/clan/manage/scout.mjs";
import {
  fakeRecord,
  player,
  req,
  signIn,
  cookieHeader,
  rosterBody,
  ledgerWithPolicy,
  seedVersion,
} from "./fakes.mjs";
import { inActionOrder } from "@elixir-mcp/clan-engine";
import {
  member,
  participation,
  NOW,
  EXAMPLE_POLICY,
  seasonRecordFixture,
} from "@elixir-mcp/clan-engine/fixtures";

const DAY = 86400_000;

/** A door that also answers clans_participation and the scout's live reads. */
function door({ players, part, profile = null, log = null, roster = null }) {
  // The roster states the clan's size as the participation read does.
  const record = fakeRecord({
    players,
    roster: roster ?? {
      ...rosterBody(
        (part?.members ?? []).map((m) => ({
          player_tag: m.player_tag,
          name: m.name,
          role: m.role,
        })),
      ),
      member_count: part?.members?.length ?? 0,
    },
  });
  const inner = record.read.bind(record);
  record.read = async (name, args) => {
    record.calls.push([name, args]);
    if (record.state.refuse)
      return { ok: false, status: 401, error: "http 401" };
    if (name === "clans_participation") return { ok: true, body: part };
    if (name === "players_profile")
      return (
        profile ?? {
          ok: false,
          code: "live_pending",
          error: "queued",
          hint: "Call again in 45 s.",
          body: {
            error: {
              code: "live_pending",
              hint: "Call again in 45 s.",
              retry_after_s: 45,
            },
          },
        }
      );
    if (name === "battles_query")
      return log ?? { ok: true, body: { battles: [] } };
    return inner(name, args);
  };
  return record;
}

function harness({
  players = [player()],
  part,
  policy = EXAMPLE_POLICY,
  seasonCalendar = null,
  weekBattlesFor = null,
  ledger = policy
    ? ledgerWithPolicy(createMemoryLedger(), "#0QC8RCGY", policy)
    : createMemoryLedger(),
  ...rest
} = {}) {
  const clock = { t: NOW.getTime() };
  const now = () => clock.t;
  const record = door({ players, part, ...rest });
  const activity = { part };
  const { identity, store } = createTestAccount();
  const manage = createManageService({
    ledger,
    record,
    now,
    seasonCalendar,
    weekBattlesFor,
    activityFor: async (_tag, tags) =>
      new Map(
        (activity.part?.members ?? [])
          .filter((m) => tags.includes(m.player_tag))
          .map((m) => [
            m.player_tag,
            {
              ...m,
              activity_evidence: {
                ...m.activity_evidence,
                observations: m.activity_evidence.observations.map(
                  (r, i, rows) =>
                    i === rows.length - 1
                      ? {
                          ...r,
                          profile_observed_at: new Date(now()).toISOString(),
                        }
                      : r,
                ),
              },
            },
          ]),
      ),
    log: { warn() {}, error() {} },
  });
  const handler = createHandler({
    record,
    identity,
    store,
    manage,
    scout: createScout({ record, now }),
    appUrl: "https://elixir.test/clan",
    elixirUrl: "https://elixir.test",
    now,
    log: { warn() {}, error() {} },
  });
  return { clock, record, store, ledger, manage, handler, activity };
}

const others = Array.from({ length: 10 }, (_, i) => member(`#O${i}`));
const idle = member("#0RJL", {
  name: "Sleepy",
  lastBattleDaysAgo: 20,
  war: [0, 0, 0, 0, 0, 0],
});
const king = member("#098R2R0PUL", { name: "Ada", role: "leader" });
const partClan = () =>
  participation([king, ...others, idle], {
    clan_tag: "#0QC8RCGY",
    name: "Example Clan",
  });

async function leader(h) {
  const { sessionCookie } = await signIn(h);
  return cookieHeader(sessionCookie);
}
const api = async (h, cookies, method, path, body) => {
  const [pathname, qs] = path.split("?");
  const query = qs ? Object.fromEntries(new URLSearchParams(qs)) : undefined;
  const r = await h.handler(
    req(method, pathname, {
      cookies,
      query,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
};

async function historicalRemoval(h, status = "proposed") {
  await h.manage.evaluateClan({
    clanTag: "#0QC8RCGY",
    who: { player_tag: king.player_tag, role: "leader", verified: true },
    force: true,
  });
  const card = {
    card_id: "historical-removal",
    clan_tag: "#0QC8RCGY",
    player_tag: idle.player_tag,
    player_name: idle.name,
    type: "removal",
    status,
    policy_version: 1,
    raised_at: new Date(h.clock.t - DAY).toISOString(),
    evidence: {
      days_idle: 20,
      rationale: {
        headline: "Historical recorded-counter rationale.",
        clauses: ["at_risk_days", "confirm_days"],
      },
      facts: [
        {
          key: "last_battle",
          text: "Last captured battle: historical observation.",
        },
      ],
      prior: [],
    },
    ...(status === "done"
      ? {
          decided_at: new Date(h.clock.t).toISOString(),
          decided_by: king.player_tag,
          decided_by_name: king.name,
        }
      : {}),
  };
  return h.ledger.putCard("#0QC8RCGY", card);
}

test("manage: a leader opens Manage; one participation read, cards raised, cached for minutes", async () => {
  const h = harness({ part: partClan() });
  const cookies = await leader(h);
  const r = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage");
  assert.equal(r.status, 200);
  assert.equal(r.body.cached, false);
  assert.equal(r.body.policy_version, 1);
  assert.equal(r.body.band.roster_size, 12);
  const removal = r.body.inbox.filter((c) => c.type === "removal");
  assert.equal(removal.length, 1);
  assert.equal(removal[0].player_tag, "#0RJL");
  assert.equal(removal[0].status, "proposed");
  assert.match(
    removal[0].evidence.rationale.headline,
    /^20 days without a battle\. This clan counts a member at risk at 5 and acts at 8\./,
  );
  assert.ok(removal[0].evidence.facts.find((f) => f.key === "last_battle"));
  assert.equal(
    h.record.calls.filter((c) => c[0] === "clans_participation").length,
    1,
  );
  const again = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage");
  assert.equal(again.body.cached, true);
  assert.equal(
    h.record.calls.filter((c) => c[0] === "clans_participation").length,
    1,
  );
  assert.ok(
    again.body.board.find((m) => m.player_tag === "#0RJL").bucket ===
      "actionable",
  );
});

test("manage: the board explains held judgments from an existing cached snapshot", async () => {
  const h = harness({
    part: participation(
      [
        king,
        ...others,
        member("#HELD", { war: [null, null, null, null, null, null] }),
      ],
      { clan_tag: "#0QC8RCGY" },
    ),
  });
  const cookies = await leader(h);
  await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage");
  const r = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage");
  assert.equal(r.body.cached, true);
  const held = r.body.board.find((m) => m.player_tag === "#HELD");
  assert.equal(held.judgment.promotion, "held");
  assert.deepEqual(held.judgment_reasons, [
    "Promotion held: war record incomplete in the review window.",
  ]);
  assert.equal(
    r.body.inbox.some((c) => c.player_tag === "#HELD"),
    false,
  );
});

test("manage: a member is refused; a foreign clan is refused", async () => {
  const h = harness({
    players: [player({ clan_role: "member" })],
    part: partClan(),
  });
  const cookies = await leader(h);
  assert.equal(
    (await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage")).status,
    403,
  );
  assert.equal(
    (await api(h, cookies, "GET", "/api/clans/0Y2V2/manage")).status,
    403,
  );
});

test("cards: decide freezes; a second decision is refused; declined blocks re-nomination for the cooldown", async () => {
  const h = harness({ part: partClan() });
  const cookies = await leader(h);
  const first = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage");
  const card = first.body.inbox.find((c) => c.type === "removal");
  const bad = await api(
    h,
    cookies,
    "POST",
    `/api/clans/0QC8RCGY/actions/${card.card_id}/decide`,
    { status: "declined" },
  );
  assert.equal(bad.status, 400);
  const declined = await api(
    h,
    cookies,
    "POST",
    `/api/clans/0QC8RCGY/actions/${card.card_id}/decide`,
    { status: "declined", reason: "not_now" },
  );
  assert.equal(declined.status, 200);
  assert.equal(declined.body.decided_by, "#098R2R0PUL");
  assert.equal(declined.body.decided_by_name, "Ada");
  const twice = await api(
    h,
    cookies,
    "POST",
    `/api/clans/0QC8RCGY/actions/${card.card_id}/decide`,
    { status: "done" },
  );
  assert.equal(twice.status, 409);
  const next = await api(
    h,
    cookies,
    "GET",
    "/api/clans/0QC8RCGY/manage?refresh=1",
  );
  assert.equal(
    next.body.inbox.filter((c) => c.type === "removal").length,
    0,
    "inside the cooldown, no new card",
  );
  h.clock.t += 8 * DAY;
  const later = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage");
  assert.equal(
    later.body.inbox.filter((c) => c.type === "removal").length,
    1,
    "re-nominated after the cooldown",
  );
  const hist = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/history");
  assert.equal(hist.body.cards[0].status, "declined");
});

test("cards: an open removal is withdrawn when the member plays", async () => {
  const h = harness({ part: partClan() });
  const cookies = await leader(h);
  const first = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage");
  const card = first.body.inbox.find((c) => c.type === "removal");
  // The member played: the card is withdrawn with the reason.
  const played = participation(
    [
      king,
      ...others,
      member("#0RJL", {
        name: "Sleepy",
        lastBattleDaysAgo: 0.2,
        war: [0, 0, 0, 0, 0, 0],
      }),
    ],
    { clan_tag: "#0QC8RCGY" },
  );
  h.activity.part = played;
  h.record.read = ((orig) => (name, args) =>
    name === "clans_participation"
      ? Promise.resolve({ ok: true, body: played })
      : orig(name, args))(h.record.read);
  h.clock.t += 6 * 60_000;
  const second = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage");
  assert.equal(
    second.body.inbox.length,
    second.body.inbox.filter((c) => c.card_id !== card.card_id).length,
  );
  const hist = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/history");
  const w = hist.body.cards.find((c) => c.card_id === card.card_id);
  assert.equal(w.status, "withdrawn");
  assert.match(w.withdraw_reason, /played/);
});

test("cards: a done removal is verified when the record no longer lists the member; otherwise flagged after the window", async () => {
  const h = harness({ part: partClan() });
  const cookies = await leader(h);
  const card = await historicalRemoval(h, "done");
  const gone = participation([king, ...others], { clan_tag: "#0QC8RCGY" });
  h.record.read = ((orig) => (name, args) =>
    name === "clans_participation"
      ? Promise.resolve({ ok: true, body: gone })
      : orig(name, args))(h.record.read);
  h.clock.t += 6 * 3600_000;
  await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage");
  const hist = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/history");
  const done = hist.body.cards.find((c) => c.card_id === card.card_id);
  assert.equal(done.outcome.classification, "member_kicked");
  assert.equal(done.outcome.delay_hours, 6);

  // A done card with no change inside the window is flagged, not reversed.
  const h2 = harness({ part: partClan() });
  const c2 = await leader(h2);
  const card2 = await historicalRemoval(h2, "done");
  h2.clock.t += 49 * 3600_000;
  await api(h2, c2, "GET", "/api/clans/0QC8RCGY/manage");
  const h2hist = await api(h2, c2, "GET", "/api/clans/0QC8RCGY/history");
  assert.ok(
    h2hist.body.cards.find((c) => c.card_id === card2.card_id).outcome
      .flagged_at,
  );
});

test("exceptions: Keep in clan shields the kick without resetting the clock; leaders set, change and end them; history tells it", async () => {
  const h = harness({ part: partClan() });
  const cookies = await leader(h);
  const base = "/api/clans/0QC8RCGY/members/0RJL/exceptions";
  const set = await api(h, cookies, "PUT", `${base}/keep_in_clan`, {
    length: "1w",
    note: "Family trip",
  });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.kind, "keep_in_clan");
  assert.equal(set.body.visibility, "leaders", "leaders only unless asked");
  assert.equal(set.body.set_by, "#098R2R0PUL");
  assert.equal(set.body.set_by_name, "Ada");
  assert.equal(set.body.player_name, "Sleepy");
  assert.equal(
    Date.parse(set.body.until),
    NOW.getTime() + 7 * DAY,
    "a week from now",
  );
  const view = await api(
    h,
    cookies,
    "GET",
    "/api/clans/0QC8RCGY/manage?refresh=1",
  );
  const row = view.body.board.find((m) => m.player_tag === "#0RJL");
  assert.equal(row.removal.shielded, "exception");
  assert.deepEqual(
    row.exceptions.map((e) => [e.kind, e.note]),
    [["keep_in_clan", "Family trip"]],
  );
  assert.equal(row.removal.triage.status, "protected");
  assert.notEqual(row.bucket, "held");
  assert.equal(row.removal.days_idle, 20);
  assert.equal(
    view.body.inbox.filter((c) => c.player_tag === "#0RJL").length,
    0,
  );

  // Every exception ends: no end date, too far off, or a kind that does
  // not fit the role is refused.
  for (const [kind, body, error] of [
    ["keep_in_clan", { until: null }, "bad_until"],
    [
      "keep_in_clan",
      { until: new Date(NOW.getTime() + 400 * DAY).toISOString() },
      "too_long",
    ],
    ["keep_as_elder", { length: "1m" }, "elders_only"],
    ["hold", { length: "1m" }, "bad_kind"],
  ]) {
    const r = await api(h, cookies, "PUT", `${base}/${kind}`, body);
    assert.equal(r.status, 400, kind);
    assert.equal(r.body.error, error, kind);
  }
  const lead = await api(
    h,
    cookies,
    "PUT",
    "/api/clans/0QC8RCGY/members/098R2R0PUL/exceptions/keep_in_clan",
    { length: "1w" },
  );
  assert.equal(lead.body.error, "leaders_are_automatic");

  // A second kind beside it, a minute later; then the first is changed
  // (renewed, and shown to the clan) and ended early.
  h.clock.t += 60_000;
  const not = await api(h, cookies, "PUT", `${base}/not_for_elder`, {
    length: "3m",
    visibility: "clan",
  });
  assert.equal(not.status, 200);
  const changed = await api(h, cookies, "PUT", `${base}/keep_in_clan`, {
    length: "1m",
    visibility: "clan",
  });
  assert.equal(changed.body.exception_id, set.body.exception_id, "one stretch");
  assert.equal(changed.body.note, "Family trip", "the why is kept");
  assert.equal(changed.body.changed_by_name, "Ada");
  const mine = await api(h, cookies, "GET", base);
  assert.deepEqual(mine.body.exceptions.map((e) => e.kind).sort(), [
    "keep_in_clan",
    "not_for_elder",
  ]);
  h.clock.t += DAY;
  assert.equal(
    (await api(h, cookies, "DELETE", `${base}/keep_in_clan`)).status,
    200,
  );
  assert.equal(
    (await api(h, cookies, "DELETE", `${base}/keep_in_clan`)).status,
    404,
    "nothing running to end",
  );
  const after = await api(h, cookies, "GET", base);
  assert.deepEqual(
    after.body.exceptions.map((e) => e.kind),
    ["not_for_elder"],
  );
  assert.deepEqual(
    after.body.events.map((e) => [e.kind, e.event, e.by_name]),
    [
      ["keep_in_clan", "added", "Ada"],
      ["not_for_elder", "added", "Ada"],
      ["keep_in_clan", "changed", "Ada"],
      ["keep_in_clan", "ended", "Ada"],
    ],
  );
  // The clan's list, as leaders see it.
  const list = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/exceptions");
  assert.equal(list.body.leader, true);
  assert.deepEqual(
    list.body.exceptions.map((e) => [e.player_tag, e.kind]),
    [["#0RJL", "not_for_elder"]],
  );
  assert.deepEqual(
    list.body.automatic.leadership.map((m) => m.player_tag),
    ["#098R2R0PUL"],
  );
  assert.equal(list.body.automatic.elders.shielded, true);
  // History names the member and who set it, from the stamp or the ledger.
  const history = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/history");
  const kept = history.body.exceptions.find((x) => x.kind === "keep_in_clan");
  assert.equal(kept.set_by_name, "Ada");
  assert.equal(kept.player_name, row.name);
  assert.ok(kept.ended_at);
  assert.equal(history.body.exception_events[0].event, "ended", "newest first");
});

test("a member sees only the clan's clan-visible exceptions, without why or who", async () => {
  const ledger = ledgerWithPolicy(
    createMemoryLedger(),
    "#0QC8RCGY",
    EXAMPLE_POLICY,
  );
  const lead = harness({ part: partClan(), ledger });
  const lc = await leader(lead);
  const base = "/api/clans/0QC8RCGY/members/0RJL/exceptions";
  await api(lead, lc, "PUT", `${base}/keep_in_clan`, {
    length: "2w",
    note: "Private reason",
  });
  await api(lead, lc, "PUT", `${base}/not_for_elder`, {
    length: "2w",
    visibility: "clan",
    note: "Second account",
  });
  const member = harness({
    players: [
      player({ player_tag: "#0RJL", name: "Sleepy", clan_role: "member" }),
    ],
    part: partClan(),
    ledger,
  });
  const mc = await leader(member);
  const list = await api(member, mc, "GET", "/api/clans/0QC8RCGY/exceptions");
  assert.equal(list.status, 200);
  assert.deepEqual(list.body, {
    leader: false,
    exceptions: [
      {
        exception_id: list.body.exceptions[0].exception_id,
        player_tag: "#0RJL",
        player_name: "Sleepy",
        role: "member",
        kind: "not_for_elder",
        until: new Date(NOW.getTime() + 14 * DAY).toISOString(),
        visibility: "clan",
      },
    ],
  });
  const one = await api(member, mc, "GET", base);
  assert.deepEqual(
    one.body.events.map((e) => [e.kind, e.event, e.note, e.by]),
    [["not_for_elder", "added", null, null]],
  );
  assert.ok(!JSON.stringify(one.body).includes("Private reason"));
  assert.ok(!JSON.stringify(list.body).includes("Second account"));
  const refused = await api(member, mc, "PUT", `${base}/keep_in_clan`, {
    length: "1w",
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error, "leaders_only");
});

test("notes: elders write and read elder notes; leaders write leader notes and read both; members see none", async () => {
  // One clan ledger, three people.
  const ledger = ledgerWithPolicy(
    createMemoryLedger(),
    "#0QC8RCGY",
    EXAMPLE_POLICY,
  );
  const he = harness({
    players: [player({ player_tag: "#0RJL", name: "Amy", clan_role: "elder" })],
    part: partClan(),
    ledger,
  });
  const eCookies = await leader(he);
  const eNote = await api(
    he,
    eCookies,
    "POST",
    "/api/clans/0QC8RCGY/members/0CR/notes",
    { text: "Great in war." },
  );
  assert.equal(eNote.status, 200);
  assert.equal(eNote.body.tier, "elder");
  const hl = harness({ part: partClan(), ledger });
  const lCookies = await leader(hl);
  const lNote = await api(
    hl,
    lCookies,
    "POST",
    "/api/clans/0QC8RCGY/members/0CR/notes",
    { text: "Talked about elder." },
  );
  assert.equal(lNote.body.tier, "leader");
  const leaderSees = await api(
    hl,
    lCookies,
    "GET",
    "/api/clans/0QC8RCGY/members/0CR/notes",
  );
  assert.deepEqual(leaderSees.body.notes.map((n) => n.tier).sort(), [
    "elder",
    "leader",
  ]);
  const elderSees = await api(
    he,
    eCookies,
    "GET",
    "/api/clans/0QC8RCGY/members/0CR/notes",
  );
  assert.deepEqual(
    elderSees.body.notes.map((n) => n.tier),
    ["elder"],
  );
  const hm = harness({
    players: [player({ player_tag: "#O2", clan_role: "member" })],
    part: partClan(),
    ledger,
  });
  const mCookies = await leader(hm);
  assert.equal(
    (await api(hm, mCookies, "GET", "/api/clans/0QC8RCGY/members/0CR/notes"))
      .status,
    403,
  );
  assert.equal(
    (await api(hm, mCookies, "GET", "/api/clans/0QC8RCGY/manage")).status,
    403,
  );
});

test("policy: versions are immutable, validated in a leader's words, previewable before save", async () => {
  const h = harness({ part: partClan(), policy: null });
  const cookies = await leader(h);
  const view = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/policy");
  assert.equal(view.body.current.version, 0);
  assert.equal(view.body.set, false);
  assert.equal(view.body.can_edit, true);
  assert.ok(view.body.fields.at_risk_days.why);
  assert.equal(view.body.current.values.elder_mode, "manual");
  const bad = await api(h, cookies, "POST", "/api/clans/0QC8RCGY/policy", {
    values: { band_ceiling_share: 0.1 },
  });
  assert.equal(bad.status, 400);
  assert.match(
    bad.body.errors.band_ceiling_share,
    /upper share cannot be below/,
  );
  // Before the first save there is nothing current to compare against.
  const first = await api(
    h,
    cookies,
    "POST",
    "/api/clans/0QC8RCGY/policy/preview",
    { values: EXAMPLE_POLICY },
  );
  assert.equal(first.status, 200);
  assert.equal(first.body.current, null);
  assert.equal(
    first.body.draft.members.find((m) => m.player_tag === "#0RJL").removal,
    "recommended",
  );
  const v1 = await api(h, cookies, "POST", "/api/clans/0QC8RCGY/policy", {
    values: EXAMPLE_POLICY,
    note: "our rules",
  });
  assert.equal(v1.body.version, 1);
  const draft = { ...EXAMPLE_POLICY, at_risk_days: 30, confirm_days: 30 };
  const preview = await api(
    h,
    cookies,
    "POST",
    "/api/clans/0QC8RCGY/policy/preview",
    { values: draft },
  );
  assert.equal(preview.status, 200);
  const idlePreview = preview.body.current.members.find(
    (m) => m.player_tag === "#0RJL",
  );
  assert.equal(idlePreview.removal_judgment, "ready");
  assert.equal(idlePreview.removal_triage.status, "eligible");
  assert.equal(idlePreview.actionable.removal, true);
  assert.equal(
    preview.body.current.members.find((m) => m.player_tag === "#0RJL").removal,
    "recommended",
  );
  assert.equal(
    preview.body.draft.members.find((m) => m.player_tag === "#0RJL").removal,
    "watch",
  );
  assert.deepEqual(
    preview.body.changes.map((c) => c.key),
    ["at_risk_days", "confirm_days"],
  );
  const saved = await api(h, cookies, "POST", "/api/clans/0QC8RCGY/policy", {
    values: draft,
    note: "more rope",
  });
  assert.equal(saved.body.version, 2);
  const saved2 = await api(h, cookies, "POST", "/api/clans/0QC8RCGY/policy", {
    values: { ...draft, at_risk_days: 6 },
  });
  assert.equal(saved2.body.version, 3);
  const versions = (await api(h, cookies, "GET", "/api/clans/0QC8RCGY/policy"))
    .body.versions;
  assert.deepEqual(
    versions.map((v) => v.version),
    [3, 2, 1],
  );
  // A new version invalidates the cached evaluation.
  const view2 = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage");
  assert.equal(view2.body.policy_version, 3);
  assert.equal(view2.body.cached, false);
});

test("before a leader saves a policy, no clan management runs: the roster, the policy editor and Scout still work", async () => {
  const h = harness({ part: partClan(), policy: null });
  const cookies = await leader(h);
  for (const [method, path, body] of [
    ["GET", "/api/clans/0QC8RCGY/manage"],
    ["GET", "/api/clans/0QC8RCGY/history"],
    ["GET", "/api/clans/0QC8RCGY/standing"],
    [
      "PUT",
      "/api/clans/0QC8RCGY/members/0CR/exceptions/keep_in_clan",
      { length: "1w" },
    ],
    ["GET", "/api/clans/0QC8RCGY/members/0CR/notes"],
    ["POST", "/api/clans/0QC8RCGY/members/0CR/notes", { text: "hi" }],
    ["POST", "/api/clans/0QC8RCGY/actions/abc/decide", { status: "done" }],
  ]) {
    const r = await api(h, cookies, method, path, body);
    assert.equal(r.status, 409, `${method} ${path}`);
    assert.equal(r.body.error, "no_policy", `${method} ${path}`);
  }
  // Nothing was evaluated and nothing was asked of Elixir for it.
  assert.equal(
    h.record.calls.filter((c) => c[0] === "clans_participation").length,
    0,
  );
  assert.equal(await h.ledger.latestVerdicts("#0QC8RCGY"), null);
  const away = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/me/away");
  assert.deepEqual(away.body, {
    allowed: false,
    verified: true,
    max_days: 0,
    away: null,
  });
  assert.equal(
    (await api(h, cookies, "GET", "/api/clans/0QC8RCGY/policy")).status,
    200,
  );
  assert.equal(
    (await api(h, cookies, "GET", "/api/roster?clan=0QC8RCGY")).status,
    200,
  );
  // The chrome learns there is no policy, and the Inbox counts nothing.
  const me = await api(h, cookies, "GET", "/api/me");
  assert.equal(me.body.policy.set, false);
  assert.equal(me.body.open_actions, 0);
});
test("standing for members: evidence in a player's terms, no internals; private when the policy says so", async () => {
  const h = harness({
    players: [player({ player_tag: "#O2", clan_role: "member" })],
    part: partClan(),
  });
  const cookies = await leader(h);
  const s = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/standing");
  assert.equal(s.status, 200);
  assert.ok(s.body.rows.length > 0);
  assert.ok(!/\b(score|percentile|rank|slot)\b/i.test(JSON.stringify(s.body)));
  assert.ok(s.body.you);
  assert.equal(s.body.you.inactivity, null);
  assert.equal(typeof s.body.you.at_risk_days, "number");
  // How the clan runs, from its policy, for every member, opening with
  // what the clan is for (the categories it counts).
  assert.deepEqual(
    s.body.how.map((x) => x.key),
    ["about", "counts", "minimums", "elder", "removal"],
  );
  // What Elder weighs, as the policy set it, heaviest first; and each
  // member's war decks per race out of the decks asked (the clan counts
  // war), the same numbers The week shows.
  assert.deepEqual(
    s.body.weights.map((w) => [w.key, w.label, Math.round(w.share * 100)]),
    [
      ["war", "Clan Wars", 55],
      ["donations", "Donations", 30],
      ["ranked", "Ranked", 15],
    ],
  );
  for (const r of s.body.rows) {
    assert.ok(Array.isArray(r.war));
    for (const w of r.war)
      assert.deepEqual(Object.keys(w).sort(), [
        "decks",
        "decks_asked",
        "season_id",
        "section_index",
      ]);
  }
  assert.ok(s.body.rows.some((r) => r.war.length > 0));
  assert.ok(Array.isArray(s.body.you.war));
  // A leader keeps where everyone stands to leaders: a member still sees
  // how the clan runs and their own line.
  const hl = harness({ part: partClan(), ledger: h.ledger });
  const lc = await leader(hl);
  await api(hl, lc, "POST", "/api/clans/0QC8RCGY/policy", {
    values: { ...EXAMPLE_POLICY, members_see_standing: false },
  });
  const priv = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/standing");
  assert.equal(priv.status, 200);
  assert.equal(priv.body.rows, null);
  assert.ok(priv.body.how.length > 0);
  assert.ok(priv.body.you);
  // A clan whose leaders choose Elders and track no inactivity evaluates
  // nothing for Standing: it is the rules alone.
  const calls = h.record.calls.length;
  await api(hl, lc, "POST", "/api/clans/0QC8RCGY/policy", {
    values: { elder_mode: "manual" },
  });
  const manual = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/standing");
  assert.deepEqual(manual.body.how, [
    { key: "elder", title: "Elder", lines: ["Leaders choose Elders."] },
  ]);
  assert.equal(manual.body.rows, null);
  assert.equal(manual.body.weights, null);
  assert.equal(
    h.record.calls.slice(calls).filter((c) => c[0] === "clans_participation")
      .length,
    0,
  );
});

test("standing is shaped by the policy its verdicts were evaluated under, when a leader saves one while the record is read", async () => {
  const h = harness({
    players: [player({ player_tag: "#O2", clan_role: "member" })],
    part: partClan(),
  });
  const cookies = await leader(h);
  const hl = harness({ part: partClan(), ledger: h.ledger });
  const lc = await leader(hl);
  // The record is read outside the clan's lock: the leader hides
  // standings from members while this member's evaluation reads it.
  const read = h.record.read;
  let saved = false;
  h.record.read = async (name, args) => {
    if (name === "clans_participation" && !saved) {
      saved = true;
      const r = await api(hl, lc, "POST", "/api/clans/0QC8RCGY/policy", {
        values: { ...EXAMPLE_POLICY, members_see_standing: false },
      });
      assert.equal(r.status, 200);
    }
    return read(name, args);
  };
  const s = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/standing");
  assert.equal(s.status, 200);
  assert.ok(saved, "the policy was saved during the read");
  const saved_ = await h.ledger.currentPolicy("#0QC8RCGY");
  assert.equal(s.body.policy_version, saved_.version);
  assert.equal(s.body.rows, null);
});

test("policy tab: a member reads how the clan runs and Elder's weights, as Standing words them", async () => {
  const h = harness({
    players: [player({ player_tag: "#O2", clan_role: "member" })],
    part: partClan(),
  });
  const cookies = await leader(h);
  const view = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/policy");
  assert.equal(view.status, 200);
  assert.equal(view.body.can_edit, false);
  const standing = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/standing");
  assert.deepEqual(view.body.how, standing.body.how);
  assert.deepEqual(view.body.weights, standing.body.weights);
  assert.equal(view.body.weights[0].key, "war");
  // No policy: nothing to describe, and no weights.
  const none = harness({
    players: [player({ player_tag: "#O2", clan_role: "member" })],
    part: partClan(),
    policy: null,
  });
  const empty = await api(
    none,
    await leader(none),
    "GET",
    "/api/clans/0QC8RCGY/policy",
  );
  assert.equal(empty.body.set, false);
  assert.deepEqual(empty.body.how, []);
  assert.equal(empty.body.weights, null);
});

test("policy tab: past versions are the Leader's and Co-Leaders' only, refused to a member and an Elder", async () => {
  const ledger = ledgerWithPolicy(
    createMemoryLedger(),
    "#0QC8RCGY",
    EXAMPLE_POLICY,
  );
  const hl = harness({ part: partClan(), ledger });
  const lCookies = await leader(hl);
  const saved = await api(hl, lCookies, "POST", "/api/clans/0QC8RCGY/policy", {
    values: { ...EXAMPLE_POLICY, at_risk_days: 6 },
    note: "a little more rope",
  });
  assert.equal(saved.status, 200);
  const lead = await api(hl, lCookies, "GET", "/api/clans/0QC8RCGY/policy");
  assert.ok(lead.body.versions.length >= 2);
  assert.equal(lead.body.versions[0].note, "a little more rope");
  for (const role of ["member", "elder"]) {
    const h = harness({
      players: [player({ player_tag: "#O2", clan_role: role })],
      part: partClan(),
      ledger,
    });
    const view = await api(
      h,
      await leader(h),
      "GET",
      "/api/clans/0QC8RCGY/policy",
    );
    assert.equal(view.status, 200, role);
    // The policy as it stands, and none of its history.
    assert.equal(view.body.current.version, lead.body.current.version, role);
    assert.deepEqual(view.body.versions, [], role);
  }
});

test("nothing under a clan answers without a session: no public pages or documents", async () => {
  const h = harness({ part: partClan() });
  for (const path of [
    "/api/clans/0QC8RCGY/how-elder-works",
    "/api/clans/0QC8RCGY/awards",
    "/api/clans/0QC8RCGY/policy",
  ])
    assert.equal((await h.handler(req("GET", path))).statusCode, 401, path);
  // Signed in, the old public routes are simply not routes.
  const cookies = await leader(h);
  for (const path of [
    "/api/clans/0QC8RCGY/how-elder-works",
    "/api/clans/0QC8RCGY/awards",
  ])
    assert.equal((await api(h, cookies, "GET", path)).status, 404, path);
});

test("scout: a pasted tag is read live, pending is passed through, and the policy answer is this app's", async () => {
  const profile = {
    ok: true,
    body: {
      player_tag: "#0CR",
      name: "Newcomer",
      snapshot: {
        trophies: 7000,
        donations_this_week: 40,
        lifetime: {
          battle_count: 500,
          wins: 300,
          losses: 200,
          collection_level: 900,
        },
        path_of_legend: { current: { leagueNumber: 4, trophies: 0 } },
      },
      attributes: { best_trophies: 7200, years_played: 3 },
      badges: [{ name: "ClanWarWins", progress: 12 }],
      meta: { as_of: NOW.toISOString(), freshness_seconds: 30 },
    },
  };
  const mk = (daysAgo, type, outcome) => ({
    battle_time: new Date(NOW.getTime() - daysAgo * DAY).toISOString(),
    type,
    me: { outcome },
  });
  const log = {
    ok: true,
    body: {
      battles: [
        mk(0.5, "pathOfLegend", "win"),
        mk(1, "pathOfLegend", "loss"),
        mk(2, "riverRacePvP", "win"),
        mk(3, "riverRaceDuel", "win"),
        mk(20, "PvP", "win"),
        // Neither is decided: a boat attack has no live opponent and a
        // draw no winner, so the rate stays four wins in five.
        mk(4, "boatBattle", "win"),
        mk(5, "PvP", "draw"),
      ],
      meta: { as_of: NOW.toISOString() },
    },
  };
  const h = harness({ part: partClan(), profile, log });
  const cookies = await leader(h);
  const r = await api(h, cookies, "POST", "/api/clans/0QC8RCGY/scout", {
    tag: "0cr",
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.player_tag, "#0CR");
  assert.equal(r.body.pending, null);
  assert.equal(r.body.profile.trophies, 7000);
  assert.equal(r.body.profile.clan_war_wins, 12);
  assert.equal(r.body.log.win_rate, 0.8);
  assert.equal(r.body.log.wins, 5, "the boat win is still a win");
  // A 1v1 or a boat attack is one deck; a duel without its rounds counts
  // two. The boat attack is a war deck even though it is in no win rate.
  const minimums = r.body.policy_answer.minimums;
  assert.deepEqual(minimums.results.war, { value: 4, needed: 1, passes: true });
  assert.deepEqual(minimums.results.ranked, {
    value: 2,
    needed: 5,
    passes: false,
  });
  assert.equal(minimums.rule, "any");
  assert.equal(minimums.passes, true);
  assert.equal(minimums.bounded_by_log, false);
  assert.equal(r.body.policy_answer.inactivity.state, "active");
  assert.match(r.body.policy_answer.tenure_note, /28 days/);
  const oldLog = {
    ...log,
    body: { ...log.body, battles: [mk(20, "PvP", "win")] },
  };
  const quiet = harness({ part: partClan(), profile, log: oldLog });
  const quietResult = await api(
    quiet,
    await leader(quiet),
    "POST",
    "/api/clans/0QC8RCGY/scout",
    { tag: "0cr" },
  );
  assert.equal(
    quietResult.body.policy_answer.inactivity.state,
    "would_be_recommended",
  );
  // Scout works before a clan has a policy: statistics, no clan verdict.
  const unset = harness({ part: partClan(), profile, log, policy: null });
  const uc = await leader(unset);
  const u = await api(unset, uc, "POST", "/api/clans/0QC8RCGY/scout", {
    tag: "0cr",
  });
  assert.equal(u.status, 200);
  assert.equal(u.body.profile.trophies, 7000);
  assert.equal(u.body.policy_answer, null);
  const pending = harness({ part: partClan() });
  const pc = await leader(pending);
  const p = await api(pending, pc, "POST", "/api/clans/0QC8RCGY/scout", {
    tag: "#0CR",
  });
  assert.equal(p.status, 200);
  assert.deepEqual(p.body.pending, { retry_after_s: 45 });
  assert.equal(p.body.profile, null);
  const badTag = await api(pending, pc, "POST", "/api/clans/0QC8RCGY/scout", {
    tag: "nope",
  });
  assert.equal(badTag.status, 400);
});

test("scout is the leaders' and elders' tool: a member is refused before any live read, an elder is answered", async () => {
  const member = harness({
    players: [player({ clan_role: "member" })],
    part: partClan(),
  });
  const mc = await leader(member);
  const refused = await api(member, mc, "POST", "/api/clans/0QC8RCGY/scout", {
    tag: "0cr",
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error, "elders_only");
  const elder = harness({
    players: [player({ clan_role: "elder" })],
    part: partClan(),
  });
  const ec = await leader(elder);
  const answered = await api(elder, ec, "POST", "/api/clans/0QC8RCGY/scout", {
    tag: "0cr",
  });
  assert.equal(answered.status, 200);
});

test("ManageError carries a status and code", () => {
  const e = new ManageError(403, "leaders_only");
  assert.equal(e.status, 403);
  assert.equal(e.code, "leaders_only");
});

// ---- fourth push (2026-09-12): departures, away, the timeline, copy ---------

const leftEvents = (extra = []) => ({
  ...rosterBody([]),
  member_count: 12,
  events_recorded_since: "2026-09-03T00:00:00.000Z",
  recent_events: [
    {
      type: "member_left",
      at: "2026-09-11T20:00:00.000Z",
      detail: { player_tag: "#GONE1", name: "Gone One", role: "member" },
    },
    {
      type: "member_joined",
      at: "2026-09-10T20:00:00.000Z",
      detail: { player_tag: "#NEW1", name: "New One", role: "member" },
    },
    {
      type: "role_changed",
      at: "2026-09-09T20:00:00.000Z",
      detail: {
        player_tag: "#O1",
        name: "O1",
        role_before: "member",
        role_after: "elder",
      },
    },
    ...extra,
  ],
});

test("departures: every unexplained member_left raises one card; Kicked / Left / Ignore answers it; a Done removal explains its own", async () => {
  const h = harness({ part: partClan(), roster: leftEvents() });
  const cookies = await leader(h);
  const first = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage");
  const dep = first.body.inbox.filter((c) => c.type === "departure");
  assert.equal(dep.length, 1);
  assert.equal(dep[0].player_tag, "#GONE1");
  assert.equal(dep[0].evidence.left_at, "2026-09-11T20:00:00.000Z");
  assert.equal(dep[0].copy, null, "nothing to paste until it is classified");
  // A second look raises no duplicate.
  const again = await api(
    h,
    cookies,
    "GET",
    "/api/clans/0QC8RCGY/manage?refresh=1",
  );
  assert.equal(
    again.body.inbox.filter((c) => c.type === "departure").length,
    1,
  );
  // It is answered, never declined.
  const declined = await api(
    h,
    cookies,
    "POST",
    `/api/clans/0QC8RCGY/actions/${dep[0].card_id}/decide`,
    {
      status: "declined",
      reason: "not_now",
    },
  );
  assert.equal(declined.status, 400);
  assert.equal(declined.body.error, "bad_classification");
  const left = await api(
    h,
    cookies,
    "POST",
    `/api/clans/0QC8RCGY/actions/${dep[0].card_id}/decide`,
    {
      classification: "leave",
      note: "  player decided to leave the game  ",
    },
  );
  assert.equal(left.status, 200, JSON.stringify(left.body));
  assert.equal(left.body.status, "done");
  assert.equal(left.body.outcome.classification, "member_left");
  assert.equal(
    left.body.decision_note,
    "player decided to leave the game",
    "the leader's note rides the decision",
  );
  // The timeline carries it, with a farewell to paste and a welcome for the join.
  const hist = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/history");
  assert.equal(hist.status, 200);
  const t = hist.body.timeline;
  assert.deepEqual(
    t.map((e) => [e.type, e.player_tag, e.classification]),
    [
      ["member_left", "#GONE1", "member_left"],
      ["member_joined", "#NEW1", null],
      ["role_changed", "#O1", null],
    ],
  );
  assert.equal(t[0].note, "player decided to leave the game");
  assert.equal(t[1].note, null);
  assert.match(t[0].copy, /Thanks for your time with us Gone One/);
  assert.equal(t[1].copy, "Welcome to the clan, New One!");
  assert.equal(t[2].role_after, "elder");

  // An already-completed historical removal explains the later departure.
  await historicalRemoval(h, "done");
  h.record.state.roster = leftEvents([
    {
      type: "member_left",
      at: "2026-09-12T21:00:00.000Z",
      detail: { player_tag: "#0RJL", name: "Sleepy", role: "member" },
    },
  ]);
  h.clock.t += 60 * 60_000;
  const after = await api(
    h,
    cookies,
    "GET",
    "/api/clans/0QC8RCGY/manage?refresh=1",
  );
  assert.ok(
    !after.body.inbox.some(
      (c) => c.type === "departure" && c.player_tag === "#0RJL",
    ),
  );
  const hist2 = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/history");
  const sleepy = hist2.body.timeline.find((e) => e.player_tag === "#0RJL");
  assert.equal(
    sleepy.classification,
    "member_kicked",
    "the removal card explains it",
  );
  assert.equal(sleepy.copy, null, "no farewell for a kick");
});

test("departures: a leave while the member's removal was still open asks, linked to that removal, with Kicked offered first; the leader still answers", async () => {
  const part = partClan();
  const h = harness({ part, roster: leftEvents() });
  const cookies = await leader(h);
  await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage");
  if (
    !(await h.ledger.cards("#0QC8RCGY")).some(
      (c) =>
        c.type === "removal" &&
        c.player_tag === idle.player_tag &&
        c.status === "proposed",
    )
  )
    await historicalRemoval(h, "proposed");
  const [removal] = (await h.ledger.cards("#0QC8RCGY"))
    .filter(
      (c) =>
        c.type === "removal" &&
        c.player_tag === idle.player_tag &&
        c.status === "proposed",
    )
    .sort((a, b) => (a.raised_at < b.raised_at ? 1 : -1));
  assert.ok(removal, "an open removal for the idle member");
  assert.ok(Number.isInteger(removal.number), "it has a number");
  // A leader kicks them in the game without marking the removal Done.
  h.clock.t += 60 * 60_000;
  part.members = part.members.filter((m) => m.player_tag !== idle.player_tag);
  h.record.state.roster = leftEvents([
    {
      type: "member_left",
      at: new Date(h.clock.t - 30 * 60_000).toISOString(),
      detail: { player_tag: idle.player_tag, name: idle.name, role: "member" },
    },
  ]);
  const after = await api(
    h,
    cookies,
    "GET",
    "/api/clans/0QC8RCGY/manage?refresh=1",
  );
  const dep = after.body.inbox.find(
    (c) => c.type === "departure" && c.player_tag === idle.player_tag,
  );
  assert.ok(dep, "the departure still asks");
  assert.equal(dep.status, "proposed", "no kick is recorded for the leader");
  assert.equal(dep.evidence.removal_card_id, removal.card_id);
  assert.equal(dep.evidence.removal_number, removal.number);
  assert.equal(dep.evidence.suggested_classification, "kick");
  const depLog = await h.ledger.actionLog("#0QC8RCGY", dep.card_id);
  assert.match(
    depLog.find((e) => e.kind === "raised").text,
    new RegExp(
      `Elixir recommended removing them in Action #${removal.number}\\.`,
    ),
  );
  // The removal the leave closed points at the departure.
  const closed = await h.ledger.card("#0QC8RCGY", removal.card_id);
  assert.equal(closed.status, "withdrawn");
  assert.equal(closed.withdraw_reason, "They are no longer in the clan.");
  assert.equal(closed.withdraw_detail.left_clan, true);
  assert.equal(closed.withdraw_detail.departure_card_id, dep.card_id);
  assert.equal(closed.withdraw_detail.departure_number, dep.number);
  const rmLog = await h.ledger.actionLog("#0QC8RCGY", removal.card_id);
  const linked = rmLog.filter((e) => e.kind === "linked");
  assert.equal(linked.length, 1);
  assert.match(linked[0].text, new RegExp(`Action #${dep.number}`));
  // Home's Needs you says it too.
  const needs = await h.manage.needsView("#0QC8RCGY", {
    player_tag: king.player_tag,
    role: "leader",
    verified: true,
  });
  const need = needs.needs.find(
    (n) => n.type === "departure" && n.subject_name === idle.name,
  );
  assert.equal(need.suggested_classification, "kick");
  assert.equal(
    needs.needs.find((n) => n.subject_name === "Gone One")
      ?.suggested_classification,
    undefined,
    "a departure with no removal suggests nothing",
  );
  assert.equal(need.removal_number, removal.number);
  // A second look links nothing twice.
  h.clock.t += 60 * 60_000;
  await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage?refresh=1");
  assert.equal(
    (await h.ledger.cards("#0QC8RCGY")).filter(
      (c) => c.type === "departure" && c.player_tag === idle.player_tag,
    ).length,
    1,
  );
  assert.equal(
    (await h.ledger.actionLog("#0QC8RCGY", removal.card_id)).filter(
      (e) => e.kind === "linked",
    ).length,
    1,
  );
  // The leader confirms; Left stays answerable too, but Kicked is theirs to press.
  const kicked = await api(
    h,
    cookies,
    "POST",
    `/api/clans/0QC8RCGY/actions/${dep.card_id}/decide`,
    { classification: "kick" },
  );
  assert.equal(kicked.status, 200, JSON.stringify(kicked.body));
  assert.equal(kicked.body.outcome.classification, "member_kicked");
  // They rejoin and leave again just over a day later, inside a day of
  // the old removal's withdrawal: that removal was closed before the
  // rejoin, so the new departure suggests nothing, and the old removal
  // keeps its link to the first departure.
  const firstLeft = Date.parse(dep.evidence.left_at);
  h.clock.t = firstLeft + 25 * 60 * 60_000;
  h.record.state.roster = leftEvents([
    {
      type: "member_left",
      at: dep.evidence.left_at,
      detail: { player_tag: idle.player_tag, name: idle.name, role: "member" },
    },
    {
      type: "member_joined",
      at: new Date(firstLeft + 13 * 60 * 60_000).toISOString(),
      detail: { player_tag: idle.player_tag, name: idle.name, role: "member" },
    },
    {
      type: "member_left",
      at: new Date(firstLeft + DAY + 10 * 60_000).toISOString(),
      detail: { player_tag: idle.player_tag, name: idle.name, role: "member" },
    },
  ]);
  await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage?refresh=1");
  const deps = (await h.ledger.cards("#0QC8RCGY")).filter(
    (c) => c.type === "departure" && c.player_tag === idle.player_tag,
  );
  assert.equal(deps.length, 2, "the second leave is asked about");
  const second = deps.find((c) => c.card_id !== dep.card_id);
  assert.equal(second.evidence.suggested_classification, undefined);
  assert.equal(second.evidence.removal_card_id, undefined);
  const kept = await h.ledger.card("#0QC8RCGY", removal.card_id);
  assert.equal(kept.withdraw_detail.departure_card_id, dep.card_id);
  assert.equal(kept.withdraw_detail.departure_number, dep.number);
  assert.equal(
    (await h.ledger.actionLog("#0QC8RCGY", removal.card_id)).filter(
      (e) => e.kind === "linked",
    ).length,
    1,
  );
});

test("departures: a leave with no removal Action is asked as before, nothing suggested", async () => {
  const h = harness({ part: partClan(), roster: leftEvents() });
  const cookies = await leader(h);
  const first = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage");
  const dep = first.body.inbox.find((c) => c.type === "departure");
  assert.equal(dep.player_tag, "#GONE1");
  assert.equal(dep.evidence.suggested_classification, undefined);
  assert.equal(dep.evidence.removal_number, undefined);
});

test("departures: a member_left that carries only a tag is named from Elixir's corpus, once, and the ledger remembers", async () => {
  // Elixir's roster event before 2026-09-13: no name, and the departing
  // role spelled role_at_departure. The member never had a verdict line
  // here, so nothing local knows who #09V8 is.
  const h = harness({
    part: partClan(),
    roster: leftEvents([
      {
        type: "member_left",
        at: "2026-09-11T10:00:00.000Z",
        detail: {
          roster_size_before: 48,
          roster_size_after: 47,
          player_tag: "#09V8",
          role_at_departure: "elder",
          joined_observed_at: "2026-09-03T00:00:00.000Z",
        },
      },
    ]),
  });
  h.record.read = ((orig) => (name, args) => {
    if (name === "players_names") {
      h.record.calls.push([name, args]);
      // As the tool answers: one value that is not a tag refuses the call.
      if (args.player_tags.some((t) => !t))
        return { ok: false, error: { code: "invalid_tag" } };
      return {
        ok: true,
        body: {
          names: args.player_tags
            .filter((t) => t === "#09V8")
            .map((t) => ({
              player_tag: t,
              name: "Toad Swift",
              source: "roster",
            })),
          unknown: args.player_tags
            .filter((t) => t !== "#09V8")
            .map((t) => ({ player_tag: t, in_corpus: false })),
        },
      };
    }
    return orig(name, args);
  })(h.record.read);
  // An announcement names nobody, and must not spoil the read for the rest.
  await h.ledger.putCard("#0QC8RCGY", {
    card_id: "00000000-0000-4000-8000-000000000950",
    clan_tag: "#0QC8RCGY",
    player_tag: null,
    player_name: null,
    type: "rules_announcement",
    status: "proposed",
    raised_at: new Date(h.clock.t).toISOString(),
    policy_version: 1,
    evidence: { version: 1, changes: [], message: "Rules" },
  });
  const cookies = await leader(h);
  const first = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage");
  const card = first.body.inbox.find(
    (c) => c.type === "departure" && c.player_tag === "#09V8",
  );
  assert.ok(card, "the departure is carded");
  assert.equal(card.player_name, "Toad Swift", "named from players_names");
  assert.equal(card.role_at_raise, "elder", "role_at_departure is read");
  const named = first.body.inbox.find((c) => c.player_tag === "#GONE1");
  assert.equal(named.player_name, "Gone One", "an event with a name keeps it");
  const lookups = h.record.calls.filter(([n]) => n === "players_names");
  assert.equal(lookups.length, 1, "one bulk read");
  assert.deepEqual(lookups[0][1], { player_tags: ["#09V8"] });
  // The next evaluation asks nothing: the ledger carries the name now.
  h.clock.t += 60 * 60_000;
  const again = await api(
    h,
    cookies,
    "GET",
    "/api/clans/0QC8RCGY/manage?refresh=1",
  );
  assert.equal(
    again.body.inbox.find((c) => c.player_tag === "#09V8").player_name,
    "Toad Swift",
  );
  assert.equal(h.record.calls.filter(([n]) => n === "players_names").length, 1);
  // The timeline names the row from the card it raised.
  const hist = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/history");
  const row = hist.body.timeline.find((e) => e.player_tag === "#09V8");
  assert.equal(row.name, "Toad Swift");
  assert.equal(row.role, "elder");
});

test("cards: the inbox carries paste-ready in-game copy, clan-chat safe", async () => {
  const h = harness({ part: partClan() });
  const cookies = await leader(h);
  const r = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage");
  const removal = r.body.inbox.find((c) => c.type === "removal");
  assert.match(
    removal.copy,
    /^Sleepy was removed under the clan's activity policy\./,
  );
  assert.ok(removal.copy.length <= 200);
  assert.doesNotMatch(removal.copy, /[&]|\+\d/);
});

test("away: a member marks themselves away within the policy's cap; the clock pauses; a leader can end it; a leader's Away is not theirs to move", async () => {
  const ledger = ledgerWithPolicy(
    createMemoryLedger(),
    "#0QC8RCGY",
    EXAMPLE_POLICY,
  );
  const member = harness({
    players: [
      player({ player_tag: "#0RJL", name: "Sleepy", clan_role: "member" }),
    ],
    part: partClan(),
    ledger,
  });
  const mc = await leader(member);
  const before = await api(member, mc, "GET", "/api/clans/0QC8RCGY/me/away");
  assert.deepEqual(before.body, {
    allowed: true,
    verified: true,
    max_days: 30,
    away: null,
  });
  const tooLong = await api(member, mc, "PUT", "/api/clans/0QC8RCGY/me/away", {
    until: new Date(NOW.getTime() + 45 * DAY).toISOString(),
  });
  assert.equal(tooLong.status, 400);
  assert.equal(tooLong.body.error, "too_long");
  const set = await api(member, mc, "PUT", "/api/clans/0QC8RCGY/me/away", {
    until: new Date(NOW.getTime() + 10 * DAY).toISOString(),
    note: "Holiday, back on the 22nd",
  });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.note, "Holiday, back on the 22nd");
  const mine = await api(member, mc, "GET", "/api/clans/0QC8RCGY/me/away");
  assert.equal(mine.body.away.by_leader, false);

  const lead = harness({ part: partClan(), ledger });
  const lc = await leader(lead);
  const view = await api(
    lead,
    lc,
    "GET",
    "/api/clans/0QC8RCGY/manage?refresh=1",
  );
  const row = view.body.board.find((m) => m.player_tag === "#0RJL");
  assert.deepEqual(
    row.exceptions.map((e) => [e.kind, e.visibility, e.set_by]),
    [["away", "clan", "#0RJL"]],
  );
  assert.equal(
    row.removal.state,
    "at_risk",
    "while away the clock stops at at-risk",
  );
  assert.ok(
    !view.body.inbox.some(
      (c) => c.type === "removal" && c.player_tag === "#0RJL",
    ),
  );
  const exBase = "/api/clans/0QC8RCGY/members/0RJL/exceptions";

  // A leader's Keep in clan sits beside it; the member's Away is still theirs.
  await api(lead, lc, "PUT", `${exBase}/keep_in_clan`, { length: "1m" });
  assert.equal(
    (await api(member, mc, "DELETE", "/api/clans/0QC8RCGY/me/away")).status,
    200,
  );
  await api(lead, lc, "DELETE", `${exBase}/keep_in_clan`);

  // A leader's Away for the member is the leader's: the member cannot move
  // it, and their page says a leader set it.
  const leaderAway = await api(lead, lc, "PUT", `${exBase}/away`, {
    length: "2w",
    visibility: "leaders",
    note: "Leaders' reason",
  });
  assert.equal(leaderAway.body.visibility, "clan", "Away is always seen");
  const blocked = await api(
    member,
    mc,
    "DELETE",
    "/api/clans/0QC8RCGY/me/away",
  );
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.error, "set_by_leader");
  const theirs = await api(member, mc, "GET", "/api/clans/0QC8RCGY/me/away");
  assert.equal(theirs.body.away.by_leader, true);
  assert.equal(theirs.body.away.set_by_name, "Ada");
  assert.equal(
    theirs.body.away.note,
    null,
    "a leader's why stays with leaders",
  );
  await api(lead, lc, "DELETE", `${exBase}/away`);
  const cleared = await api(member, mc, "GET", "/api/clans/0QC8RCGY/me/away");
  assert.equal(cleared.body.away, null);

  // A member's away that a leader ends is taken back in Elixir too.
  await api(member, mc, "PUT", "/api/clans/0QC8RCGY/me/away", {
    until: new Date(NOW.getTime() + 5 * DAY).toISOString(),
  });
  await api(lead, lc, "DELETE", `${exBase}/away`);
  assert.ok(
    lead.record.calls.some(
      (c) => c[0] === "removeFact" && c[1].ref === "away:#0RJL",
    ),
    "the leader's end takes the member's away back",
  );

  // The policy can turn it off.
  const pol = (await api(lead, lc, "GET", "/api/clans/0QC8RCGY/policy")).body
    .current.values;
  await api(lead, lc, "POST", "/api/clans/0QC8RCGY/policy", {
    values: { ...pol, away_max_days: 0 },
  });
  const off = await api(member, mc, "PUT", "/api/clans/0QC8RCGY/me/away", {
    until: new Date(NOW.getTime() + 2 * DAY).toISOString(),
  });
  assert.equal(off.status, 403);
});

// ---- the smallest clan a policy engages with (Jamie, 2026-09-25) ------------

const smallClan = (n) =>
  participation([king, ...others.slice(0, n - 1)], {
    clan_tag: "#0QC8RCGY",
    name: "Example Clan",
  });

test("below 10 members leaders prepare policy while operational management stays paused", async () => {
  const h = harness({ part: smallClan(6), policy: null });
  const cookies = await leader(h);
  const roster = await api(h, cookies, "GET", "/api/roster?clan=0QC8RCGY");
  assert.equal(roster.status, 200);
  const view = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/policy");
  assert.equal(view.status, 200);
  assert.equal(view.body.members, 6);
  assert.equal(view.body.min_members, 10);
  assert.equal(view.body.big_enough, false);
  const save = await api(h, cookies, "POST", "/api/clans/0QC8RCGY/policy", {
    values: EXAMPLE_POLICY,
  });
  assert.equal(save.status, 200);
  assert.equal((await h.ledger.currentPolicy("#0QC8RCGY")).version, 1);
  assert.deepEqual(await h.ledger.cards("#0QC8RCGY"), []);
  assert.equal(
    (await api(h, cookies, "GET", "/api/clans/0QC8RCGY/manage")).body.error,
    "too_few_members",
  );
  const preview = await api(
    h,
    cookies,
    "POST",
    "/api/clans/0QC8RCGY/policy/preview",
    { values: EXAMPLE_POLICY },
  );
  assert.equal(preview.body.error, "too_few_members");
  // Scout still reads an applicant; it judges nobody in the clan.
  assert.equal(
    (await api(h, cookies, "POST", "/api/clans/0QC8RCGY/scout", { tag: "0CR" }))
      .status,
    200,
  );
  const me = await api(h, cookies, "GET", "/api/me");
  assert.equal(me.body.policy.members, 6);
  assert.equal(me.body.policy.active, false);
});

test("the clan card's chips come from the saved policy, never a starting value", async () => {
  const h = harness({ part: partClan() });
  const cookies = await leader(h);
  const me = await api(h, cookies, "GET", "/api/me");
  assert.deepEqual(
    me.body.policy.chips.map((c) => c.text),
    [
      "1 war deck in 2 weeks",
      "5 ranked battles in 2 weeks",
      "Any one minimum",
      "Removal at 8 quiet days",
    ],
  );
  // Saved before the removal days existed: the engine judges with the
  // starting values, the card shows no removal chip.
  const older = { ...EXAMPLE_POLICY };
  delete older.at_risk_days;
  delete older.confirm_days;
  const old = harness({ part: partClan(), policy: older });
  const oc = await leader(old);
  const chips = (await api(old, oc, "GET", "/api/me")).body.policy.chips;
  assert.ok(!chips.some((c) => c.key === "removal"), JSON.stringify(chips));
  // No policy saved: no chips.
  const none = harness({ part: partClan(), policy: null });
  const nc = await leader(none);
  assert.deepEqual(
    (await api(none, nc, "GET", "/api/me")).body.policy.chips,
    [],
  );
});

test("policy save refuses an older browser version and retains the current version", async () => {
  const h = harness({ part: partClan() });
  const cookies = await leader(h);
  const r = await api(h, cookies, "POST", "/api/clans/0QC8RCGY/policy", {
    values: EXAMPLE_POLICY,
    expected_version: 0,
  });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "policy_changed");
  assert.equal((await h.ledger.currentPolicy("#0QC8RCGY")).version, 1);
});

test("a clan with a policy that falls below 10 pauses, keeps its policy, and resumes at 10", async () => {
  const ledger = ledgerWithPolicy(
    createMemoryLedger(),
    "#0QC8RCGY",
    EXAMPLE_POLICY,
  );
  const small = harness({ part: smallClan(8), ledger });
  const sc = await leader(small);
  for (const path of [
    "/api/clans/0QC8RCGY/manage",
    "/api/clans/0QC8RCGY/standing",
    "/api/clans/0QC8RCGY/history",
    "/api/clans/0QC8RCGY/members/0CR/notes",
  ]) {
    const r = await api(small, sc, "GET", path);
    assert.equal(r.status, 409, path);
    assert.equal(r.body.error, "too_few_members", path);
    assert.equal(r.body.members, 8, path);
  }
  // Nothing was judged: no card, no snapshot, the policy kept.
  assert.deepEqual(await ledger.cards("#0QC8RCGY"), []);
  assert.equal(await ledger.latestVerdicts("#0QC8RCGY"), null);
  assert.equal((await ledger.currentPolicy("#0QC8RCGY")).version, 1);
  const me = await api(small, sc, "GET", "/api/me");
  assert.equal(me.body.policy.set, true);
  assert.equal(me.body.policy.active, false);
  assert.equal(me.body.open_actions, 0);
  // The clan grows back to 12: the next evaluation re-reads and resumes.
  const grown = harness({ part: partClan(), ledger });
  grown.clock.t = small.clock.t + 1000; // A later source read, not a tied observation.
  const gc = await leader(grown);
  const r = await api(grown, gc, "GET", "/api/clans/0QC8RCGY/manage");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await ledger.clanSize("#0QC8RCGY")).members, 12);
  assert.equal(
    (await api(grown, gc, "GET", "/api/me")).body.policy.active,
    true,
  );
});

test("exceptions: Not for Elder withdraws a waiting promotion at once, not after the cached reading", async () => {
  const h = harness({ part: partClan() });
  const cookies = await leader(h);
  const before = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/actions");
  const promotion = before.body.open.find((a) => a.type === "promotion");
  assert.ok(promotion, JSON.stringify(before.body.open.map((a) => a.type)));
  // The fixture's tags are too short for the route, so the leader's
  // write goes to the service the route calls.
  await h.manage.setException(
    "#0QC8RCGY",
    { player_tag: "#098R2R0PUL", role: "leader", verified: true },
    promotion.player_tag,
    "not_for_elder",
    { length: "1m" },
  );
  // An ordinary read, inside the five minutes a reading is reused.
  const after = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/actions");
  assert.equal(
    after.body.open.some(
      (a) => a.type === "promotion" && a.player_tag === promotion.player_tag,
    ),
    false,
  );
});

// ---- actions and their logs (Jamie, 2026-09-25) ------------------------------

test("actions: a leader's action carries a log of what raised it; completing and commenting add to it", async () => {
  const h = harness({ part: partClan() });
  const cookies = await leader(h);
  const view = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/actions");
  assert.equal(view.status, 200, JSON.stringify(view.body));
  const action = view.body.open.find((a) => a.type === "promotion");
  assert.equal(action.label, "Promote to Elder");
  assert.deepEqual(action.audience, { kind: "leaders" });
  assert.equal(action.can_act, true);
  const raised = action.log[0];
  assert.equal(raised.kind, "raised");
  assert.deepEqual(raised.by, { system: "elixir-clan" });
  assert.match(raised.text, /reviews|promotable/);
  assert.equal(raised.detail.policy_version, 1);
  assert.deepEqual(raised.detail.clauses, [
    "promote_qualifying_weeks",
    "worthiness_percentile",
    "band_ceiling_share",
  ]);
  assert.ok(raised.detail.facts.some((f) => typeof f === "string"));
  assert.deepEqual(raised.detail.prior, []);
  // Anyone who may see it can comment, before or after it closes.
  const said = await api(
    h,
    cookies,
    "POST",
    `/api/clans/0QC8RCGY/actions/${action.card_id}/comments`,
    { text: "Messaged them in game first." },
  );
  assert.equal(said.status, 200);
  const done = await api(
    h,
    cookies,
    "POST",
    `/api/clans/0QC8RCGY/actions/${action.card_id}/decide`,
    {
      status: "done",
      note: "Promoted after the message.",
      sent: {
        channel: "clan_chat",
        ...action.delivery.parts[0].options.clan_chat,
      },
    },
  );
  assert.equal(done.status, 200);
  await api(
    h,
    cookies,
    "POST",
    `/api/clans/0QC8RCGY/actions/${action.card_id}/comments`,
    { text: "Right call." },
  );
  const after = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/actions");
  const closed = after.body.recent.find((a) => a.card_id === action.card_id);
  assert.equal(closed.can_act, false);
  assert.deepEqual(
    closed.log.map((e) => [e.kind, e.text]),
    [
      ["raised", raised.text],
      ["comment", "Messaged them in game first."],
      ["completed", "Promoted after the message."],
      ["shared", "Shared with Elixir: promotions and demotions."],
      ["shared", "Shared with Elixir: messages to the clan."],
      ["comment", "Right call."],
    ],
  );
  assert.equal(closed.log[2].by.tag, "#098R2R0PUL");
  assert.equal(closed.log[2].by.role, "leader");
  const empty = await api(
    h,
    cookies,
    "POST",
    `/api/clans/0QC8RCGY/actions/${action.card_id}/comments`,
    { text: "   " },
  );
  assert.equal(empty.status, 400);
});

test("actions: a re-raised action names the earlier one it follows; a withdrawal is logged with why", async () => {
  const h = harness({ part: partClan() });
  const cookies = await leader(h);
  const first = (
    await api(h, cookies, "GET", "/api/clans/0QC8RCGY/actions")
  ).body.open.find((a) => a.type === "removal");
  await api(
    h,
    cookies,
    "POST",
    `/api/clans/0QC8RCGY/actions/${first.card_id}/decide`,
    { status: "declined", reason: "knows_the_member" },
  );
  h.clock.t += 8 * DAY;
  const again = (
    await api(h, cookies, "GET", "/api/clans/0QC8RCGY/actions?refresh=1")
  ).body.open.find((a) => a.type === "removal");
  assert.notEqual(again.card_id, first.card_id);
  assert.deepEqual(
    again.log[0].detail.prior.map((p) => [p.card_id, p.status, p.reason]),
    [[first.card_id, "declined", "knows_the_member"]],
  );
});

test("actions: members and elders see only what is theirs; a leader's action is not found to them", async () => {
  const lh = harness({ part: partClan() });
  const lc = await leader(lh);
  await historicalRemoval(lh);
  const removal = (
    await api(lh, lc, "GET", "/api/clans/0QC8RCGY/actions")
  ).body.open.find((a) => a.type === "removal");
  const eh = harness({
    players: [player({ player_tag: "#O1", clan_role: "elder" })],
    part: partClan(),
    ledger: lh.ledger,
  });
  const ec = await leader(eh);
  const elderView = await api(eh, ec, "GET", "/api/clans/0QC8RCGY/actions");
  assert.equal(elderView.status, 200);
  assert.ok(!elderView.body.open.some((a) => a.type === "removal"));
  const refused = await api(
    eh,
    ec,
    "POST",
    `/api/clans/0QC8RCGY/actions/${removal.card_id}/decide`,
    { status: "done" },
  );
  assert.deepEqual(refused, { status: 404, body: { error: "no_action" } });
  const hidden = await api(
    eh,
    ec,
    "POST",
    `/api/clans/0QC8RCGY/actions/${removal.card_id}/comments`,
    { text: "hm" },
  );
  assert.equal(hidden.status, 404);
  assert.equal((await api(eh, ec, "GET", "/api/me")).body.open_actions, 0);
  const leaderOpen = (await api(lh, lc, "GET", "/api/clans/0QC8RCGY/actions"))
    .body.open.length;
  assert.ok(leaderOpen >= 1);
  assert.equal(
    (await api(lh, lc, "GET", "/api/me")).body.open_actions,
    leaderOpen,
  );
});

test("actions: a newcomer's welcome is for elders and leaders, with a line for clan chat", async () => {
  const ledger = ledgerWithPolicy(createMemoryLedger(), "#0QC8RCGY", {
    ...EXAMPLE_POLICY,
    welcome_enabled: true,
  });
  const joined = {
    ...rosterBody(
      partClan().members.map((m) => ({ player_tag: m.player_tag })),
    ),
    recent_events: [
      {
        type: "member_joined",
        at: new Date(NOW.getTime() - DAY).toISOString(),
        detail: { player_tag: "#O3", name: "Newbie", role: "member" },
      },
    ],
  };
  const eh = harness({
    players: [player({ player_tag: "#O1", clan_role: "elder" })],
    part: partClan(),
    ledger,
    roster: joined,
  });
  const ec = await leader(eh);
  const view = await api(eh, ec, "GET", "/api/clans/0QC8RCGY/actions");
  const welcome = view.body.open.find((a) => a.type === "welcome");
  assert.ok(welcome, JSON.stringify(view.body.open.map((a) => a.type)));
  assert.equal(welcome.label, "Welcome a newcomer");
  assert.deepEqual(welcome.audience, { kind: "elders" });
  assert.equal(welcome.copy, "Welcome to the clan, Newbie!");
  assert.match(welcome.log[0].text, /Newbie joined the clan/);
  // A drafted welcome runs to two lines, each within the game's 200.
  const decide = (sent) =>
    api(
      eh,
      ec,
      "POST",
      `/api/clans/0QC8RCGY/actions/${welcome.card_id}/decide`,
      { status: "done", sent },
    );
  for (const lines of [["One", "Two", "Three"], ["x".repeat(201)], [""]]) {
    const refused = await decide({ lines });
    assert.equal(refused.status, 400, JSON.stringify(lines));
    assert.equal(refused.body.error, "bad_message");
  }
  // An elder completes it without a reason; the log says who.
  const lines = ["Welcome to the clan, Newbie!", "Glad you found us."];
  const done = await decide({ lines });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual((await ledger.card("#0QC8RCGY", welcome.card_id)).sent, {
    channel: "clan_chat",
    lines,
  });
  const log = await ledger.actionLog("#0QC8RCGY", welcome.card_id);
  assert.deepEqual(
    log.map((e) => [e.kind, e.by.tag ?? e.by.system]),
    [
      ["raised", "elixir-clan"],
      ["completed", "#O1"],
      // Each line is shared with Elixir as its own chat message.
      ["shared", "#O1"],
      ["shared", "#O1"],
    ],
  );
  // One welcome per join: the next look raises none.
  eh.clock.t += 10 * 60_000;
  const next = await api(
    eh,
    ec,
    "GET",
    "/api/clans/0QC8RCGY/actions?refresh=1",
  );
  assert.ok(!next.body.open.some((a) => a.type === "welcome"));
});

test("actions: a quiet member is asked if they are away, on their own actions, and marking away completes it", async () => {
  const ledger = ledgerWithPolicy(createMemoryLedger(), "#0QC8RCGY", {
    ...EXAMPLE_POLICY,
    away_suggestions_enabled: true,
  });
  const mh = harness({
    players: [
      player({ player_tag: "#0RJL", name: "Sleepy", clan_role: "member" }),
    ],
    part: partClan(),
    ledger,
  });
  const mc = await leader(mh);
  const view = await api(mh, mc, "GET", "/api/clans/0QC8RCGY/actions");
  assert.equal(view.status, 200, JSON.stringify(view.body));
  assert.deepEqual(
    view.body.open.map((a) => [a.type, a.audience]),
    [["away", { kind: "member", player_tag: "#0RJL" }]],
    "the member sees their own away question, never the removal",
  );
  assert.equal((await api(mh, mc, "GET", "/api/me")).body.open_actions, 1);
  const away = view.body.open[0];
  await api(mh, mc, "PUT", "/api/clans/0QC8RCGY/me/away", {
    until: new Date(NOW.getTime() + 7 * DAY).toISOString(),
  });
  const closed = await ledger.card("#0QC8RCGY", away.card_id);
  assert.equal(closed.status, "done");
  const log = await ledger.actionLog("#0QC8RCGY", away.card_id);
  // Completed, then shared with Elixir (always, since 2026-09-25).
  const completed = log.find((e) => e.kind === "completed");
  assert.match(completed.text, /^Marked away until/);
  assert.equal(log.at(-1).kind, "shared");
  // A leader never sees the member's own question.
  const lh = harness({ part: partClan(), ledger });
  const lc = await leader(lh);
  const leaderView = await api(lh, lc, "GET", "/api/clans/0QC8RCGY/actions");
  assert.ok(
    ![...leaderView.body.open, ...leaderView.body.recent].some(
      (a) => a.type === "away",
    ),
  );
});

test("actions: closed ones are the Leader's and Co-Leaders' only, refused to a member and an Elder on the server", async () => {
  const ledger = ledgerWithPolicy(
    createMemoryLedger(),
    "#0QC8RCGY",
    EXAMPLE_POLICY,
  );
  const at = (days) => new Date(NOW.getTime() - days * DAY).toISOString();
  const closed = (number, type, extra = {}) => ({
    card_id: `closed-${number}`,
    number,
    clan_tag: "#0QC8RCGY",
    type,
    status: "done",
    raised_at: at(3),
    decided_at: at(2),
    policy_version: 1,
    evidence: { rationale: { headline: "Closed for the test." } },
    ...extra,
  });
  // One closed action for each audience: the member's own, the elders',
  // the leaders'. (A member's open ones stay theirs: the away test above.)
  await ledger.putCard(
    "#0QC8RCGY",
    closed(901, "away", { player_tag: "#0RJL", player_name: "Sleepy" }),
  );
  await ledger.putCard(
    "#0QC8RCGY",
    closed(902, "welcome", { player_tag: "#O3", player_name: "Newbie" }),
  );
  await ledger.putCard(
    "#0QC8RCGY",
    closed(903, "removal", { player_tag: "#GONE", player_name: "Gone" }),
  );
  for (const [role, tag, own] of [
    ["member", "#0RJL", 901],
    ["elder", "#O1", 902],
  ]) {
    const h = harness({
      players: [player({ player_tag: tag, name: "Someone", clan_role: role })],
      part: partClan(),
      ledger,
    });
    const c = await leader(h);
    const view = await api(h, c, "GET", "/api/clans/0QC8RCGY/actions");
    assert.equal(view.status, 200, JSON.stringify(view.body));
    assert.deepEqual(view.body.recent, [], `${role}: no closed actions`);
    // Not by number, and not by commenting on one, even its own.
    const byNumber = await api(
      h,
      c,
      "GET",
      `/api/clans/0QC8RCGY/actions/${own}`,
    );
    assert.equal(byNumber.status, 404, `${role} #${own}`);
    assert.equal(byNumber.body.error, "no_action");
    const said = await api(
      h,
      c,
      "POST",
      `/api/clans/0QC8RCGY/actions/closed-${own}/comments`,
      { text: "late" },
    );
    assert.equal(said.status, 404, `${role} comment`);
  }
  // The Leader still looks back on the ones they could have taken.
  const lh = harness({ part: partClan(), ledger });
  const lc = await leader(lh);
  const lead = await api(lh, lc, "GET", "/api/clans/0QC8RCGY/actions");
  assert.deepEqual(lead.body.recent.map((a) => a.number).sort(), [902, 903]);
  assert.equal(
    (await api(lh, lc, "GET", "/api/clans/0QC8RCGY/actions/903")).status,
    200,
  );
});

test("actions: a pending promotion or demotion is the Leader's and Co-Leaders' only, never shown to a member or an Elder", async () => {
  // Jamie, 2026-11-13: "Pending promotions and demotions should only be
  // visible to leaders, not elders."
  const lh = harness({ part: partClan() });
  const lc = await leader(lh);
  const base = "/api/clans/0QC8RCGY";
  // The record raises promotions here; the demotion is put beside them,
  // about the Elder who will read, once the evaluation is saved.
  await api(lh, lc, "GET", `${base}/actions`);
  await lh.ledger.putCard("#0QC8RCGY", {
    card_id: "pending-demotion",
    number: 990,
    clan_tag: "#0QC8RCGY",
    type: "demotion",
    status: "proposed",
    raised_at: new Date(NOW.getTime() - DAY).toISOString(),
    policy_version: 1,
    player_tag: "#O1",
    player_name: "Slipping",
    audience: { kind: "leaders" },
    evidence: { rationale: { headline: "Open for the test." } },
  });
  const raised = (await api(lh, lc, "GET", `${base}/actions`)).body.open;
  const pending = ["promotion", "demotion"].map((type) => {
    const a = raised.find((x) => x.type === type);
    assert.ok(a, `${type} raised: ${raised.map((x) => x.type)}`);
    return a;
  });
  for (const [role, tag] of [
    ["member", "#0RJL"],
    ["elder", "#O1"],
  ]) {
    const h = harness({
      players: [player({ player_tag: tag, name: "Someone", clan_role: role })],
      part: partClan(),
      ledger: lh.ledger,
    });
    const c = await leader(h);
    for (const path of ["/actions", "/needs?basis=1", "/home", "/me"]) {
      const r = await api(h, c, "GET", `${base}${path}`);
      assert.equal(r.status, 200, `${role} ${path}: ${JSON.stringify(r.body)}`);
      const text = JSON.stringify(r.body);
      for (const a of pending)
        for (const word of [a.card_id, a.label, `"number":${a.number}`])
          assert.ok(!text.includes(word), `${role} ${path} shows ${word}`);
    }
    assert.equal(
      (await api(h, c, "GET", `${base}/me`)).body.open_actions,
      0,
      `${role}: nothing counted`,
    );
    assert.equal(
      (await api(h, c, "GET", "/api/me")).body.open_actions,
      0,
      `${role}: the rail counts nothing`,
    );
    for (const a of pending) {
      const byNumber = await api(h, c, "GET", `${base}/actions/${a.number}`);
      assert.equal(byNumber.status, 404, `${role} #${a.number}`);
      assert.equal(byNumber.body.error, "no_action");
      const said = await api(
        h,
        c,
        "POST",
        `${base}/actions/${a.card_id}/comments`,
        { text: "hm" },
      );
      assert.equal(said.status, 404, `${role} comment ${a.type}`);
      const decided = await api(
        h,
        c,
        "POST",
        `${base}/actions/${a.card_id}/decide`,
        { status: "done" },
      );
      // Not found, as a card that does not exist (2026-11-13): a 403
      // would say the card is there.
      assert.deepEqual(
        decided,
        { status: 404, body: { error: "no_action" } },
        `${role} decide ${a.type}`,
      );
      assert.ok(
        !JSON.stringify(decided.body).includes(a.player_name),
        `${role} decide ${a.type} names no one`,
      );
    }
  }
  // Still open: the refusals above were of a live Action.
  for (const a of pending)
    assert.equal(
      (await lh.ledger.card("#0QC8RCGY", a.card_id)).status,
      "proposed",
      a.type,
    );
});

test("actions: an action from before logs were kept gets its log reconstructed from its own fields", async () => {
  const ledger = ledgerWithPolicy(
    createMemoryLedger(),
    "#0QC8RCGY",
    EXAMPLE_POLICY,
  );
  await ledger.putCard("#0QC8RCGY", {
    card_id: "legacy1",
    clan_tag: "#0QC8RCGY",
    player_tag: "#GONE",
    player_name: "Gone",
    type: "removal",
    status: "done",
    raised_at: new Date(NOW.getTime() - 3 * DAY).toISOString(),
    decided_at: new Date(NOW.getTime() - 2 * DAY).toISOString(),
    decided_by: "#098R2R0PUL",
    policy_version: 0,
    evidence: { rationale: { headline: "12 battle-free days." } },
    outcome: {
      verified_at: new Date(NOW.getTime() - DAY).toISOString(),
      classification: "member_kicked",
    },
  });
  const h = harness({ part: partClan(), ledger });
  const cookies = await leader(h);
  const view = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/actions");
  const legacy = view.body.recent.find((a) => a.card_id === "legacy1");
  assert.deepEqual(
    legacy.log.map((e) => e.kind),
    ["raised", "completed", "outcome_verified"],
  );
  assert.ok(legacy.log.every((e) => e.detail?.reconstructed === true));
  assert.equal(legacy.log[0].text, "12 battle-free days.");
});

// ---- Clan Leader Messages (Jamie, 2026-09-25) ---------------------------------

test("delivery: new promotions default to frozen clan chat, within the game's limits", async () => {
  const h = harness({ part: partClan() });
  const cookies = await leader(h);
  const view = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/actions");
  const withMessage = view.body.open.filter(
    (a) => a.channel === "clan_chat" && a.type !== "removal",
  );
  assert.ok(
    withMessage.length >= 1,
    JSON.stringify(view.body.open.map((a) => a.type)),
  );
  for (const a of withMessage) {
    assert.ok(["promotion", "demotion"].includes(a.type), a.type);
    assert.equal(a.message, null);
    assert.ok(a.copy.length <= 200, a.copy);
    assert.match(a.copy, new RegExp(a.player_name));
    assert.deepEqual(Object.keys(a.delivery.parts[0].options), ["clan_chat"]);
  }
  const removal = view.body.open.find((a) => a.type === "removal");
  assert.equal(removal.channel, "clan_chat");
  assert.equal(removal.message, null);
});

test("leader messages: saving a policy tells the clan how it runs, and a newer version replaces the open one", async () => {
  const h = harness({ part: partClan(), policy: null });
  const cookies = await leader(h);
  const v1 = await api(h, cookies, "POST", "/api/clans/0QC8RCGY/policy", {
    values: { ...EXAMPLE_POLICY, announce_rules_enabled: true },
  });
  assert.equal(v1.status, 200, JSON.stringify(v1.body));
  const first = (
    await api(h, cookies, "GET", "/api/clans/0QC8RCGY/actions")
  ).body.open.find((a) => a.type === "rules_announcement");
  assert.equal(first.label, "Tell the clan how it runs");
  assert.equal(first.channel, "clan_chat");
  assert.equal(
    first.delivery.parts[0].options.leader_message.title,
    "How our clan runs",
  );
  assert.ok(first.delivery.parts[0].options.leader_message.body.length <= 180);
  await api(h, cookies, "POST", "/api/clans/0QC8RCGY/policy", {
    values: {
      ...EXAMPLE_POLICY,
      announce_rules_enabled: true,
      at_risk_days: 6,
    },
  });
  const cards = await h.ledger.cards("#0QC8RCGY");
  const rules = cards.filter((c) => c.type === "rules_announcement");
  assert.deepEqual(rules.map((c) => c.status).sort(), [
    "proposed",
    "withdrawn",
  ]);
  const open = rules.find((c) => c.status === "proposed");
  assert.equal(open.evidence.message.title, "Our clan rules changed");
  assert.match(open.evidence.message.body, /At risk/);
  // Sent: completing needs no reason, and the log says where it went.
  const done = await api(
    h,
    cookies,
    "POST",
    `/api/clans/0QC8RCGY/actions/${open.card_id}/decide`,
    {
      status: "done",
      sent: {
        channel: "clan_chat",
        ...open.delivery.parts[0].options.clan_chat,
      },
    },
  );
  assert.equal(done.status, 200);
  const log = await h.ledger.actionLog("#0QC8RCGY", open.card_id);
  // Completed as a Leader Message, then the message shared with Elixir.
  const completed = log.find((e) => e.kind === "completed");
  assert.equal(completed.detail.channel, "clan_chat");
  assert.equal(log.at(-1).kind, "shared");
  // Declining an announcement needs no reason either.
  await api(h, cookies, "POST", "/api/clans/0QC8RCGY/policy", {
    values: {
      ...EXAMPLE_POLICY,
      announce_rules_enabled: true,
      at_risk_days: 5,
    },
  });
  const next = (await h.ledger.cards("#0QC8RCGY")).find(
    (c) => c.type === "rules_announcement" && c.status === "proposed",
  );
  const skip = await api(
    h,
    cookies,
    "POST",
    `/api/clans/0QC8RCGY/actions/${next.card_id}/decide`,
    { status: "declined" },
  );
  assert.equal(skip.status, 200);
  // A promotion, which judges a member, still needs a reason to decline.
  const promotion = (
    await api(h, cookies, "GET", "/api/clans/0QC8RCGY/actions")
  ).body.open.find((a) => a.type === "promotion");
  const noReason = await api(
    h,
    cookies,
    "POST",
    `/api/clans/0QC8RCGY/actions/${promotion.card_id}/decide`,
    { status: "declined" },
  );
  assert.equal(noReason.status, 400);
});

// ---- "You here": a member's own page (round 4) -------------------------------

test("you here: this week reads the reset's clock, and what the clan's policy makes of the numbers is unchanged by it", async () => {
  const make = (weekBattlesFor) =>
    harness({
      players: [
        player({ player_tag: "#0RJL", name: "Sleepy", clan_role: "member" }),
      ],
      part: partClan(),
      weekBattlesFor,
    });
  const read = async (h) =>
    (await api(h, await leader(h), "GET", "/api/clans/0QC8RCGY/me")).body;
  const asked = [];
  const counted = await read(
    make(async (tag, windows) => {
      asked.push(...windows);
      return windows.map((w) => ({
        ...w,
        // A number no policy would pass or fail the same way as the columns.
        members: [{ player_tag: "#0RJL", battles: 999, ranked: 999 }],
      }));
    }),
  );
  assert.equal(asked.length, 1, "one window, the running one");
  assert.equal(asked[0].from.slice(11, 16), "10:00");
  assert.equal(counted.you.this_week.battles, 999);
  assert.equal(counted.you.this_week.ranked_battles, 999);

  const failed = await read(
    make(async () => {
      throw new Error("record down");
    }),
  );
  assert.equal(failed.you.this_week.battles, null);

  // The pin: evaluations do not move, whatever this week's read says.
  const plain = await read(make(null));
  assert.deepEqual(counted.clan, plain.clan);
  assert.deepEqual(failed.clan, plain.clan);
  assert.deepEqual(counted.you.weeks, plain.you.weeks);
  assert.ok(plain.clan, "the policy is active, so there is a verdict to pin");
});

test("you here: your own numbers week by week and what your clan makes of them, nothing about anyone else", async () => {
  const h = harness({
    players: [
      player({ player_tag: "#0RJL", name: "Sleepy", clan_role: "member" }),
    ],
    part: partClan(),
  });
  const cookies = await leader(h);
  const r = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/me");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.you.player_tag, "#0RJL");
  assert.equal(r.body.you.weeks.length, 6);
  assert.equal(r.body.you.this_week.complete, false);
  assert.ok(r.body.you.this_war_week.open);
  assert.ok(r.body.you.war_weeks.some((w) => w.decks_asked === 16));
  assert.deepEqual(r.body.policy, { set: true, active: true });
  assert.deepEqual(r.body.clan.counted, ["war", "ranked", "donations"]);
  assert.deepEqual(Object.keys(r.body.clan.minimums.set), ["war", "ranked"]);
  assert.equal(r.body.clan.inactivity.state, "at_risk");
  assert.ok(r.body.clan.next.length >= 1);
  // Only the viewer: no other member's tag anywhere in the answer.
  const text = JSON.stringify(r.body);
  for (const other of ["#O1", "#O2", "#098R2R0PUL"])
    assert.ok(!text.includes(other), other);
  // Opening it raised no action.
  assert.deepEqual(await h.ledger.cards("#0QC8RCGY"), []);
});

test("you here: with no policy, or below 10 members, it is your statistics alone", async () => {
  const none = harness({ part: partClan(), policy: null });
  const nc = await leader(none);
  const a = await api(none, nc, "GET", "/api/clans/0QC8RCGY/me");
  assert.equal(a.status, 200);
  assert.deepEqual(a.body.policy, { set: false, active: false });
  assert.equal(a.body.clan, null);
  assert.ok(a.body.you.weeks.length > 0);
  const small = harness({
    part: participation([king, ...others.slice(0, 5)], {
      clan_tag: "#0QC8RCGY",
    }),
  });
  const sc = await leader(small);
  const b = await api(small, sc, "GET", "/api/clans/0QC8RCGY/me");
  assert.equal(b.status, 200);
  assert.deepEqual(b.body.policy, { set: true, active: false });
  assert.equal(b.body.members, 6);
  assert.equal(b.body.clan, null);
  assert.deepEqual(b.body.trophies, []);
});

// ---- The week in the clan (2026-09-27) ---------------------------------------

test("week: the latest closed week for any member, everyone who took part named, highlighted by the active policy", async () => {
  const h = harness({
    players: [
      player({ player_tag: "#0RJL", name: "Sleepy", clan_role: "member" }),
    ],
    part: partClan(),
  });
  const cookies = await leader(h);
  const r = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/week");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.week.iso_week, "2026-W36");
  assert.deepEqual(r.body.policy, { set: true, active: true });
  assert.equal(r.body.highlight.basis, "policy");
  const war = r.body.areas.find((a) => a.key === "war");
  assert.equal(war.highlighted, true);
  // Sleepy played no war decks: named nowhere in Clan Wars.
  assert.ok(!war.participants.some((p) => p.player_tag === "#0RJL"));
  assert.ok(war.participants.some((p) => p.player_tag === "#098R2R0PUL"));
  assert.equal(r.body.weeks.length, 5);
  // An older week by its id; a week that is not closed is none.
  const older = await api(
    h,
    cookies,
    "GET",
    "/api/clans/0QC8RCGY/week?week=2026-W33",
  );
  assert.equal(older.body.week.iso_week, "2026-W33");
  const open = await api(
    h,
    cookies,
    "GET",
    "/api/clans/0QC8RCGY/week?week=2026-W37",
  );
  assert.equal(open.status, 404);
  assert.equal(open.body.error, "no_week");
  const bad = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/week?week=x");
  assert.equal(bad.status, 400);
  // Opening it raised no action.
  assert.deepEqual(await h.ledger.cards("#0QC8RCGY"), []);
});

test("week: battles come from the record's own count for this clan; a failed read leaves the area out", async () => {
  const asked = [];
  const h = harness({
    players: [
      player({ player_tag: "#0RJL", name: "Sleepy", clan_role: "member" }),
    ],
    part: partClan(),
    weekBattlesFor: async (tag, windows) => {
      asked.push({ tag, windows });
      return windows.map((w) => ({
        ...w,
        battles: 5,
        active: 2,
        ranked: 1,
        ranked_active: 1,
        members: [
          { player_tag: "#0RJL", name: "Sleepy", battles: 3, ranked: 1 },
          { player_tag: "#9GONE", name: "Departed", battles: 2, ranked: 0 },
        ],
      }));
    },
  });
  const cookies = await leader(h);
  const r = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/week");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(asked[0].tag, "#0QC8RCGY");
  const battles = r.body.areas.find((a) => a.key === "battles");
  assert.equal(battles.total, 5, JSON.stringify(battles));
  assert.ok(battles.participants.some((p) => p.player_tag === "#9GONE"));
  // The week's own clock: Monday's reset to the next.
  assert.equal(r.body.week.reset_from.slice(11, 16), "10:00");
  assert.equal(r.body.week.reset_to.slice(11, 16), "10:00");

  const failing = harness({
    players: [
      player({ player_tag: "#0RJL", name: "Sleepy", clan_role: "member" }),
    ],
    part: partClan(),
    weekBattlesFor: async () => {
      throw new Error("read failed");
    },
  });
  const again = await api(
    failing,
    await leader(failing),
    "GET",
    "/api/clans/0QC8RCGY/week",
  );
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.ok(!again.body.areas.some((a) => a.key === "battles"));
});

test("week: with no policy, or below 10 members, the busiest areas are highlighted", async () => {
  const none = harness({ part: partClan(), policy: null });
  const a = await api(
    none,
    await leader(none),
    "GET",
    "/api/clans/0QC8RCGY/week",
  );
  assert.equal(a.status, 200);
  assert.deepEqual(a.body.policy, { set: false, active: false });
  assert.equal(a.body.highlight.basis, "activity");
  const small = harness({
    part: participation([king, ...others.slice(0, 5)], {
      clan_tag: "#0QC8RCGY",
    }),
  });
  const b = await api(
    small,
    await leader(small),
    "GET",
    "/api/clans/0QC8RCGY/week",
  );
  assert.equal(b.status, 200);
  assert.deepEqual(b.body.policy, { set: true, active: false });
  assert.equal(b.body.highlight.basis, "activity");
});

// ---- the season record -------------------------------------------------------

for (const [role, claim_status] of [
  ["leader", "verified"],
  ["member", "verified"],
  ["leader", "unverified"],
]) {
  test(`season: ${role}/${claim_status} reads the same bounded record without business writes`, async () => {
    const f = seasonRecordFixture();
    const h = harness({
      players: [player({ clan_role: role, claim_status })],
      part: f.part,
      policy: null,
      seasonCalendar: () => f.calendar,
    });
    h.clock.t = f.now.getTime();
    const cookies = await leader(h);
    const before = structuredClone(h.ledger.items);
    h.record.calls.length = 0;
    const r = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/season");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.seasons[1].decks, 84);
    assert.equal(r.body.seasons[1].contributors, 3);
    assert.equal(r.body.seasons[1].coverage.former_members, 1);
    const reads = h.record.calls.filter(
      ([name]) => name === "clans_participation",
    );
    assert.equal(reads.length, 1);
    assert.deepEqual(reads[0][1], { clan_tag: "#0QC8RCGY", weeks: 8 });
    assert.deepEqual(
      h.ledger.items,
      before,
      "no policy, evaluation, action, grant or metadata write",
    );
    assert.deepEqual(h.record.state.facts, []);
    assert.deepEqual(h.record.state.mail, []);
    assert.ok(
      !h.record.calls.some(([name]) => name === "live_fetch"),
      "the season page reads the record, never a live fetch",
    );
  });
}

test("season: unauthenticated, nonmember and cross-clan requests refuse before participation", async () => {
  const f = seasonRecordFixture();
  const h = harness({ part: f.part, seasonCalendar: () => f.calendar });
  const anon = await api(h, null, "GET", "/api/clans/0QC8RCGY/season");
  assert.equal(anon.status, 401);
  const cookies = await leader(h);
  h.record.calls.length = 0;
  const other = await api(h, cookies, "GET", "/api/clans/0JR0LRU0/season");
  assert.equal(other.status, 403);
  assert.equal(other.body.error, "not_your_clan");
  assert.ok(!h.record.calls.some(([name]) => name === "clans_participation"));
  const outsider = harness({
    players: [player({ clan_tag: null })],
    part: f.part,
    seasonCalendar: () => f.calendar,
  });
  const absent = await api(
    outsider,
    await leader(outsider),
    "GET",
    "/api/clans/0QC8RCGY/season",
  );
  assert.equal(absent.status, 403);
  assert.ok(
    !outsider.record.calls.some(([name]) => name === "clans_participation"),
  );
});

test("season: a mismatched recorded clan is refused rather than projected", async () => {
  const f = seasonRecordFixture();
  f.part.clan_tag = "#0JR0LRU0";
  const h = harness({ part: f.part, seasonCalendar: () => f.calendar });
  const r = await api(h, await leader(h), "GET", "/api/clans/0QC8RCGY/season");
  assert.equal(r.status, 502);
  assert.equal(r.body.seasons, undefined);
});

// ---- what the clan records in Elixir -------------------------------------------

test("sharing: always on, nothing to switch; a completed promotion is shared as a clan decision, logged, and answered", async () => {
  const h = harness({ part: partClan() });
  const cookies = await leader(h);
  // What the clan records in Elixir: read-only for leaders, no switches.
  const view = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/sharing");
  assert.equal(view.status, 200, JSON.stringify(view.body));
  assert.equal(view.body.values, undefined, "no switches");
  assert.match(
    view.body.types.departure_classified.sees,
    /^Everyone verified in the clan:/,
  );
  assert.equal(
    view.body.types.member_away.sees,
    "Everyone verified in the clan.",
  );
  const put = await api(h, cookies, "PUT", "/api/clans/0QC8RCGY/sharing", {
    values: { departure_classified: false },
  });
  assert.notEqual(put.status, 200, "there is nothing to save");
  // A completed promotion goes to Elixir as a clan decision, with nothing switched on.
  const target = (
    await api(h, cookies, "GET", "/api/clans/0QC8RCGY/actions")
  ).body.open.find((a) => a.type === "promotion");
  const done = await api(
    h,
    cookies,
    "POST",
    `/api/clans/0QC8RCGY/actions/${target.card_id}/decide`,
    {
      status: "done",
      sent: {
        channel: "clan_chat",
        ...target.delivery.parts[0].options.clan_chat,
      },
    },
  );
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(h.record.state.facts.length, 2);
  const [fact] = h.record.state.facts;
  assert.equal(fact.type, "role_change_made");
  assert.deepEqual(fact.detail, { from: "member", to: "elder" });
  assert.equal(fact.ref, `action:${target.card_id}`);
  assert.equal(fact.clanTag, "#0QC8RCGY");
  assert.deepEqual(done.body.shared, [
    { type: "role_change_made", ok: true, code: null },
    { type: "clan_message", ok: true, code: null },
  ]);
  const log = await h.ledger.actionLog("#0QC8RCGY", target.card_id);
  const shared = log.find((e) => e.kind === "shared");
  assert.ok(shared);
  assert.match(shared.text, /Shared with Elixir: promotions and demotions/);
});

test("sharing: a sign-in without the capability is logged and answered, never blocks the decision; only leaders read what is recorded", async () => {
  const h = harness({ part: partClan() });
  const cookies = await leader(h);
  h.record.state.factAnswer = {
    ok: false,
    status: 403,
    code: "insufficient_scope",
  };
  const view = await api(h, cookies, "GET", "/api/clans/0QC8RCGY/actions");
  const promotion = view.body.open.find((a) => a.type === "promotion");
  const done = await api(
    h,
    cookies,
    "POST",
    `/api/clans/0QC8RCGY/actions/${promotion.card_id}/decide`,
    {
      status: "done",
      sent: {
        channel: "clan_chat",
        ...promotion.delivery.parts[0].options.clan_chat,
      },
    },
  );
  assert.equal(done.status, 200, "the decision stands");
  assert.equal(done.body.shared[0].code, "insufficient_scope");
  const log = await h.ledger.actionLog("#0QC8RCGY", promotion.card_id);
  const entry = log.find((e) => e.kind === "not_shared");
  assert.ok(entry);
  assert.match(entry.text, /Sign out and in again/);
  const memberSide = harness({
    players: [
      player({ player_tag: "#0RJL", name: "Sleepy", clan_role: "member" }),
    ],
    part: partClan(),
  });
  const mc = await leader(memberSide);
  const refused = await api(
    memberSide,
    mc,
    "GET",
    "/api/clans/0QC8RCGY/sharing",
  );
  assert.equal(refused.status, 403);
});

test("sharing: a member's own away is shared while it lasts and taken back when cleared", async () => {
  const h = harness({
    players: [
      player({ player_tag: "#0RJL", name: "Sleepy", clan_role: "member" }),
    ],
    part: partClan(),
  });
  const cookies = await leader(h);
  const until = new Date(h.clock.t + 5 * DAY).toISOString();
  const set = await api(h, cookies, "PUT", "/api/clans/0QC8RCGY/me/away", {
    until,
  });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const [fact] = h.record.state.facts;
  assert.equal(fact.type, "member_away");
  assert.equal(fact.player_tag, "#0RJL");
  assert.equal(fact.ref, "away:#0RJL");
  assert.equal(fact.detail.until, until);
  await api(h, cookies, "DELETE", "/api/clans/0QC8RCGY/me/away");
  assert.deepEqual(h.record.state.removed, ["away:#0RJL"]);
});

test("sharing: each completed action attests only what happened, in the words sent; a removal's chat line is never shared", async () => {
  const { factsOfAction } = await import("@elixir-mcp/clan/manage/sharing.mjs");
  const at = "2026-09-25T12:00:00.000Z";
  const card = (type, extra = {}) => ({
    card_id: "c1",
    type,
    player_tag: "#0RJL",
    player_name: "Sleepy",
    evidence: {},
    ...extra,
  });
  const done = { status: "done", decided_at: at };
  const promo = factsOfAction(card("promotion"), done, {
    sent: { title: "New Elder!", body: "Sleepy is now an Elder." },
  });
  assert.deepEqual(
    promo.map((f) => f.type),
    ["role_change_made", "clan_message"],
  );
  assert.deepEqual(promo[0].detail, { from: "member", to: "elder" });
  assert.deepEqual(promo[1].detail, {
    channel: "leader_message",
    title: "New Elder!",
    body: "Sleepy is now an Elder.",
  });
  assert.equal(promo[1].ref, "action:c1:message");
  const demo = factsOfAction(card("demotion"), done);
  assert.deepEqual(demo[0].detail, { from: "elder", to: "member" });
  assert.equal(demo[1].detail.channel, "leader_message");
  const removal = factsOfAction(card("removal"), done, {
    sent: { line: "Sleepy was removed for inactivity." },
  });
  assert.deepEqual(
    removal.map((f) => f.type),
    ["departure_classified"],
    "the removal line names an inactive member: never a message",
  );
  const welcome = factsOfAction(card("welcome"), done, {
    sent: { line: "Welcome to the clan, Sleepy!" },
  });
  assert.deepEqual(welcome[0].detail, {
    channel: "clan_chat",
    body: "Welcome to the clan, Sleepy!",
  });
  assert.equal(welcome[0].ref, "action:c1:message");
  // A drafted welcome of two lines is two chat messages, each its own.
  const twoLines = factsOfAction(
    card("welcome"),
    {
      ...done,
      sent: {
        channel: "clan_chat",
        lines: ["Welcome to the clan, Sleepy!", "3,000 career wins already."],
      },
    },
    {
      sent: {
        lines: ["Welcome to the clan, Sleepy!", "3,000 career wins already."],
      },
    },
  );
  assert.deepEqual(
    twoLines.map((f) => [f.ref, f.detail.body]),
    [
      ["action:c1:message:chat:1", "Welcome to the clan, Sleepy!"],
      ["action:c1:message:chat:2", "3,000 career wins already."],
    ],
  );
  const left = factsOfAction(card("departure", { evidence: { left_at: at } }), {
    status: "done",
    decided_at: at,
    outcome: { classification: "member_left" },
  });
  assert.deepEqual(left[0].detail, { kind: "leave", left_at: at });
  const ignored = factsOfAction(card("departure"), {
    status: "done",
    decided_at: at,
    outcome: { classification: "ignored" },
  });
  assert.deepEqual(ignored, []);
  assert.deepEqual(
    factsOfAction(card("promotion"), { status: "declined" }),
    [],
  );
  const awards = factsOfAction(
    card("awards_announcement", {
      player_tag: null,
      evidence: {
        season_id: 131,
        message: { title: "Season 131 awards", body: "Iron Deck: Sleepy." },
      },
    }),
    done,
    {
      grants: [
        {
          season_id: 131,
          award_id: "iron",
          name: "Iron Deck",
          rank: 1,
          player_tag: "#0RJL",
        },
        {
          season_id: 130,
          award_id: "iron",
          name: "Iron Deck",
          rank: 1,
          player_tag: "#O1",
        },
      ],
    },
  );
  assert.deepEqual(
    awards.map((f) => f.type),
    ["clan_message", "award_granted"],
  );
  assert.deepEqual(awards[1].detail, {
    award: "Iron Deck",
    season_id: 131,
    place: 1,
  });
});

test("actions: completing a removal does not raise a new one while the record catches up (2026-09-25)", async () => {
  const h = harness({ part: partClan() });
  const cookies = await leader(h);
  const open = async (refresh = false) =>
    (
      await api(
        h,
        cookies,
        "GET",
        `/api/clans/0QC8RCGY/actions${refresh ? "?refresh=1" : ""}`,
      )
    ).body.open.filter((a) => a.type === "removal" && a.player_tag === "#0RJL");
  await historicalRemoval(h, "done");
  // The page re-reads at once: the member is still on the roster (the
  // kick not polled yet), and no second removal appears.
  assert.deepEqual(await open(true), []);
  h.clock.t += 60 * 60_000;
  assert.deepEqual(await open(true), [], "an hour later, still waiting");
});

test("actions: each has a number in the clan, and its own address answers it to those it is for (2026-09-25)", async () => {
  const lh = harness({ part: partClan() });
  const lc = await leader(lh);
  await historicalRemoval(lh);
  const list = await api(lh, lc, "GET", "/api/clans/0QC8RCGY/actions");
  const removal = list.body.open.find((a) => a.type === "removal");
  assert.ok(Number.isInteger(removal.number) && removal.number >= 1);
  const numbers = (await lh.ledger.cards("#0QC8RCGY")).map((c) => c.number);
  assert.equal(new Set(numbers).size, numbers.length, "numbers are unique");
  const one = await api(
    lh,
    lc,
    "GET",
    `/api/clans/0QC8RCGY/actions/${removal.number}`,
  );
  assert.equal(one.status, 200);
  assert.equal(one.body.action.card_id, removal.card_id);
  assert.equal(one.body.action.number, removal.number);
  assert.ok(one.body.action.log.length >= 1, "with its log");
  assert.ok(one.body.decline_reasons.length);
  // A number that is not the clan's, and a removal to an elder: the same
  // answer, so an address never tells anyone a removal exists.
  const missing = await api(lh, lc, "GET", "/api/clans/0QC8RCGY/actions/9999");
  assert.deepEqual(missing, { status: 404, body: { error: "no_action" } });
  const eh = harness({
    players: [player({ player_tag: "#O1", clan_role: "elder" })],
    part: partClan(),
    ledger: lh.ledger,
  });
  const ec = await leader(eh);
  assert.deepEqual(
    await api(eh, ec, "GET", `/api/clans/0QC8RCGY/actions/${removal.number}`),
    { status: 404, body: { error: "no_action" } },
  );
});

test("actions: an Elder deciding a leaders' action by its id gets the not-found a missing card gets (2026-11-13)", async () => {
  const lh = harness({ part: partClan() });
  const lc = await leader(lh);
  await historicalRemoval(lh);
  const removal = (
    await api(lh, lc, "GET", "/api/clans/0QC8RCGY/actions")
  ).body.open.find((a) => a.type === "removal");
  assert.ok(removal, "a pending removal");
  const eh = harness({
    players: [player({ player_tag: "#O1", clan_role: "elder" })],
    part: partClan(),
    ledger: lh.ledger,
  });
  const ec = await leader(eh);
  const decide = (id) =>
    api(eh, ec, "POST", `/api/clans/0QC8RCGY/actions/${id}/decide`, {
      status: "done",
    });
  const held = await decide(removal.card_id);
  const missing = await decide("no-such-card");
  assert.deepEqual(held, { status: 404, body: { error: "no_action" } });
  assert.deepEqual(held, missing, "same status, same body");
  // Nothing moved: the leaders still see it open.
  const after = (await lh.ledger.cards("#0QC8RCGY")).find(
    (c) => c.card_id === removal.card_id,
  );
  assert.equal(after.status, "proposed");
});

test("actions: those raised before numbers existed are numbered once, oldest first, and keep their numbers", async () => {
  const ledger = ledgerWithPolicy(
    createMemoryLedger(),
    "#0QC8RCGY",
    EXAMPLE_POLICY,
  );
  const old = (id, at, extra = {}) => ({
    card_id: id,
    type: "removal",
    status: "declined",
    player_tag: `#${id.toUpperCase()}`,
    player_name: id,
    raised_at: at,
    decided_at: at,
    decline_reason: "not_now",
    ...extra,
  });
  await ledger.putCard("#0QC8RCGY", old("b", "2026-09-10T00:00:00.000Z"));
  await ledger.putCard("#0QC8RCGY", old("a", "2026-09-01T00:00:00.000Z"));
  const h = harness({ part: partClan(), ledger });
  const cookies = await leader(h);
  await api(h, cookies, "GET", "/api/clans/0QC8RCGY/actions");
  const byId = async () =>
    Object.fromEntries(
      (await ledger.cards("#0QC8RCGY")).map((c) => [c.card_id, c.number]),
    );
  const first = await byId();
  assert.equal(first.a, 1);
  assert.equal(first.b, 2);
  const raised = Object.entries(first).filter(
    ([id]) => !["a", "b"].includes(id),
  );
  assert.ok(raised.length >= 1);
  assert.ok(
    raised.every(([, n]) => n > 2),
    "new actions follow them",
  );
  await api(h, cookies, "GET", "/api/clans/0QC8RCGY/actions?refresh=1");
  assert.deepEqual(await byId(), first, "numbers never move");
});

test("unverified: a Leader in the game is a member here who reads, told once after sign-in to verify", async () => {
  const h = harness({
    players: [player({ claim_status: "unverified" })],
    part: partClan(),
  });
  const { sessionCookie } = await signIn(h);
  // Straight to the notice, not the clan page.
  const cookies = cookieHeader(sessionCookie);
  const me = (await api(h, cookies, "GET", "/api/me")).body;
  assert.equal(me.ok, true);
  assert.equal(me.selected.clan_tag, "#0QC8RCGY");
  assert.equal(me.selected.role, "member");
  assert.equal(me.selected.verified, false);
  assert.equal(me.selected.unlock.role, "leader");
  assert.deepEqual(me.verify_notice, {
    acknowledged: false,
    clans: [
      {
        clan_tag: "#0QC8RCGY",
        clan_name: "Example Clan",
        player_tag: "#098R2R0PUL",
        player_name: "Ada",
        role: "leader",
        role_label: "Leader",
      },
    ],
  });

  // A member's reads work; a leader's do not.
  const base = "/api/clans/0QC8RCGY";
  assert.equal((await api(h, cookies, "GET", `${base}/standing`)).status, 200);
  assert.equal((await api(h, cookies, "GET", `${base}/me`)).status, 200);
  const manage = await api(h, cookies, "GET", `${base}/manage`);
  assert.equal(manage.status, 403);
  assert.equal(manage.body.error, "leaders_only");
  // Nothing is done in the player's name: no away, no policy, no comment.
  const away = await api(h, cookies, "GET", `${base}/me/away`);
  assert.equal(away.body.allowed, true);
  assert.equal(away.body.verified, false);
  for (const [method, path, body] of [
    ["PUT", `${base}/me/away`, { until: "2026-09-20T23:59:59Z" }],
    ["DELETE", `${base}/me/away`],
    ["POST", `${base}/policy`, { values: {} }],
    ["POST", `${base}/actions/x/comments`, { text: "hi" }],
    ["POST", `${base}/actions/x/decide`, { status: "done" }],
  ]) {
    const r = await api(h, cookies, method, path, body);
    assert.equal(r.status, 403, `${method} ${path}`);
    assert.equal(r.body.error, "unverified", `${method} ${path}`);
  }
  assert.deepEqual(await h.ledger.exceptions("#0QC8RCGY"), []);

  // "I understand": acknowledged for this session, and it stays so.
  const ack = await api(h, cookies, "POST", "/api/verify-notice", {});
  assert.equal(ack.status, 200);
  assert.equal(ack.body.verify_notice.acknowledged, true);
  const again = (await api(h, cookies, "GET", "/api/me")).body;
  assert.equal(again.verify_notice.acknowledged, true);

  // The acknowledged notice belongs to the Elixir account.
  const next = await signIn(h);
  const fresh = (
    await api(h, cookieHeader(next.sessionCookie), "GET", "/api/me")
  ).body;
  assert.equal(fresh.verify_notice.acknowledged, true);
});

test("unverified: a verified Leader sees no notice; an unverified member has nothing to unlock", async () => {
  const verified = harness({ part: partClan() });
  const v = await signIn(verified);
  const vme = (
    await api(verified, cookieHeader(v.sessionCookie), "GET", "/api/me")
  ).body;
  assert.equal(vme.verify_notice, null);
  assert.equal(vme.selected.verified, true);

  const plain = harness({
    players: [
      player({
        player_tag: "#0RJL",
        name: "Sleepy",
        clan_role: "member",
        claim_status: "unverified",
      }),
    ],
    part: partClan(),
  });
  const p = await signIn(plain);
  const pme = (
    await api(plain, cookieHeader(p.sessionCookie), "GET", "/api/me")
  ).body;
  assert.equal(pme.verify_notice, null);
  assert.equal(pme.selected.verified, false);
  assert.equal(pme.selected.unlock, null);
});

test("core policy context is narrow, current and explicitly unknown until intent is saved", async () => {
  const schema = JSON.parse(
    readFileSync(
      new URL(
        "../../contracts/clan-policy-context.schema.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const fixtures = JSON.parse(
    readFileSync(
      new URL(
        "../../contracts/test/fixtures/clan-policy-context.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const matchesFixture = (actual, name) => {
    const expected = fixtures.find((f) => f.case === name).context;
    assert.deepEqual(actual, {
      ...expected,
      clan_tag: actual.clan_tag,
      policy_version:
        expected.policy_version === null ? null : actual.policy_version,
      policy_saved_at:
        expected.policy_saved_at === null ? null : actual.policy_saved_at,
      read_at: actual.read_at,
    });
    assert.equal(actual.schema_version, schema.properties.schema_version.const);
    assert.deepEqual(Object.keys(actual).sort(), [...schema.required].sort());
    if (expected.policy_version !== null)
      assert.ok(
        Number.isInteger(actual.policy_version) && actual.policy_version > 0,
      );
    assert.ok(Number.isFinite(Date.parse(actual.read_at)));
    if (actual.policy_saved_at !== null)
      assert.ok(Number.isFinite(Date.parse(actual.policy_saved_at)));
  };
  const h = harness({ part: partClan() });
  const who = { player_tag: "#098R2R0PUL", role: "member", verified: true };
  const legacy = await h.manage.policyContext("#0QC8RCGY", who);
  assert.equal(legacy.status, "unknown");
  assert.equal(legacy.reason, "war_intent_unspecified");
  matchesFixture(legacy, "legacy_or_unspecified");
  const prior = await h.ledger.currentPolicy("#0QC8RCGY");
  await h.ledger.savePolicy("#0QC8RCGY", {
    values: {
      ...prior.values,
      war_intent: "participating",
      war_enabled: false,
    },
    by: who.player_tag,
  });
  const current = await h.manage.policyContext("#0QC8RCGY", who);
  assert.equal(current.status, "known");
  assert.equal(current.war_intent, "participating");
  matchesFixture(current, "participating");
  assert.ok(current.policy_version > legacy.policy_version);
  h.clock.t += 1000;
  const refreshed = await h.manage.policyContext("#0QC8RCGY", who);
  assert.notEqual(refreshed.read_at, current.read_at);
  assert.equal(refreshed.policy_version, current.policy_version);
  matchesFixture(await h.manage.policyContext("#0Y2V2", who), "no_policy");
  seedVersion(
    h.ledger,
    "policy",
    "#0QC8RCGY",
    {
      ...prior.values,
      war_intent: "not_participating",
      war_enabled: true,
    },
    current.policy_version + 1,
  );
  const oldPolicy = await h.manage.policyContext("#0QC8RCGY", who);
  matchesFixture(oldPolicy, "not_participating");
  assert.equal(oldPolicy.policy_saved_at, "2026-09-01T00:00:00.000Z");
  assert.equal(oldPolicy.read_at, new Date(h.clock.t).toISOString());
  assert.ok(oldPolicy.policy_version > current.policy_version);
  seedVersion(
    h.ledger,
    "policy",
    "#0QC8RCGY",
    { ...prior.values, war_intent: "unsupported_future_value" },
    oldPolicy.policy_version + 1,
  );
  matchesFixture(
    await h.manage.policyContext("#0QC8RCGY", who),
    "legacy_or_unspecified",
  );
  await assert.rejects(
    h.manage.policyContext("#0QC8RCGY", { ...who, verified: false }),
    (e) => e.status === 403,
  );
});

test("actions: a drafted entry keeps the model's words for leaders and co-leaders; an elder sees that a draft was made, never its text (2026-10-20)", async () => {
  const ledger = ledgerWithPolicy(createMemoryLedger(), "#0QC8RCGY", {
    ...EXAMPLE_POLICY,
    welcome_enabled: true,
  });
  const joined = {
    ...rosterBody(
      partClan().members.map((m) => ({ player_tag: m.player_tag })),
    ),
    recent_events: [
      {
        type: "member_joined",
        at: new Date(NOW.getTime() - DAY).toISOString(),
        detail: { player_tag: "#O3", name: "Newbie", role: "member" },
      },
    ],
  };
  const as = async (who) => {
    const h = harness({
      players: [who],
      part: partClan(),
      ledger,
      roster: joined,
    });
    const cookies = await leader(h);
    return (path) => api(h, cookies, "GET", `/api/clans/0QC8RCGY${path}`);
  };
  const elder = await as(player({ player_tag: "#O1", clan_role: "elder" }));
  const welcome = (await elder("/actions")).body.open.find(
    (a) => a.type === "welcome",
  );
  assert.ok(welcome);
  // As drafts.mjs writes it: the model's lines as it wrote them.
  const draft = {
    lines: ["Welcome aboard, {name} & friends!", "A third line, unclipped."],
  };
  await ledger.appendActionLog("#0QC8RCGY", {
    card_id: welcome.card_id,
    kind: "drafted",
    at: new Date(NOW.getTime()).toISOString(),
    by: { tag: "#098R2R0PUL", name: "Ada", role: "leader" },
    text: "Drafted clan-chat words in the clan's voice (claude-opus-5-6).",
    detail: { draft },
  });
  const drafted = (action) => action.log.find((e) => e.kind === "drafted");
  // An elder, in the list and at the Action's own address: the entry,
  // who made it and when, and nothing of what it said.
  const listed = (await elder("/actions")).body.open.find(
    (a) => a.card_id === welcome.card_id,
  );
  const own = (await elder(`/actions/${welcome.number}`)).body.action;
  for (const action of [listed, own]) {
    const entry = drafted(action);
    assert.ok(entry, "a draft was made");
    assert.equal(entry.by.tag, "#098R2R0PUL");
    assert.match(entry.text, /^Drafted clan-chat words/);
    assert.equal(entry.detail, null);
    assert.ok(!JSON.stringify(action).includes("Welcome aboard"));
  }
  // A leader and a co-leader read the words, exactly as stored.
  for (const who of [
    player(),
    player({ player_tag: "#O2", clan_role: "coLeader" }),
  ]) {
    const read = await as(who);
    const action = (await read("/actions")).body.open.find(
      (a) => a.card_id === welcome.card_id,
    );
    assert.deepEqual(drafted(action).detail, { draft }, who.clan_role);
    assert.deepEqual(
      drafted((await read(`/actions/${welcome.number}`)).body.action).detail,
      { draft },
    );
  }
});

test("Home's needs: a clan below ten members or with no policy needs nothing, as Clan's own count says", async () => {
  const lh = harness({ part: partClan() });
  const lc = await leader(lh);
  await historicalRemoval(lh);
  const open = (await api(lh, lc, "GET", "/api/clans/0QC8RCGY/home")).body;
  assert.ok(open.needs_total >= 1);

  const small = harness({ part: smallClan(8), ledger: lh.ledger });
  small.clock.t = lh.clock.t + 1000;
  const sc = await leader(small);
  // The evaluation notes the size, refuses, and moves no card.
  await assert.rejects(
    small.manage.evaluateClan({
      clanTag: "#0QC8RCGY",
      who: { player_tag: king.player_tag, role: "leader", verified: true },
      force: true,
    }),
    { code: "too_few_members" },
  );
  assert.equal((await lh.ledger.clanSize("#0QC8RCGY")).members, 8);
  const home = (await api(small, sc, "GET", "/api/clans/0QC8RCGY/home")).body;
  assert.equal(home.needs_total, 0);
  assert.deepEqual(home.needs, []);
  assert.ok(
    (await lh.ledger.cards("#0QC8RCGY")).some((c) => c.status === "proposed"),
    "still proposed: the gate is what hides it",
  );

  const none = harness({ part: partClan(), policy: null });
  const nc = await leader(none);
  await none.ledger.putCard("#0QC8RCGY", {
    card_id: "no-policy",
    clan_tag: "#0QC8RCGY",
    player_tag: idle.player_tag,
    player_name: idle.name,
    type: "removal",
    status: "proposed",
    evidence: {},
  });
  const unset = (await api(none, nc, "GET", "/api/clans/0QC8RCGY/home")).body;
  assert.equal(unset.policy_set, false);
  assert.equal(unset.needs_total, 0);
});

test("Home's needs on their own: the same answer as the card's, with no record read", async () => {
  const lh = harness({ part: partClan() });
  const lc = await leader(lh);
  await historicalRemoval(lh);
  await api(lh, lc, "GET", "/api/clans/0QC8RCGY/actions");
  const home = (await api(lh, lc, "GET", "/api/clans/0QC8RCGY/home")).body;
  assert.ok(home.needs_total >= 1);
  const asked = lh.record.calls.length;
  const needs = await api(lh, lc, "GET", "/api/clans/0QC8RCGY/needs");
  assert.equal(needs.status, 200, JSON.stringify(needs.body));
  assert.deepEqual(needs.body.needs, home.needs);
  assert.equal(needs.body.needs_total, home.needs_total);
  assert.equal(needs.body.unlock, home.unlock);
  const tools = lh.record.calls.slice(asked).map(([name]) => name);
  for (const slow of ["clans_participation", "clans_roster"])
    assert.ok(!tools.includes(slow), `${slow} in ${tools}`);

  // The rule for an unverified member, the gate and the door are the card's.
  const uh = harness({
    players: [player({ claim_status: "unverified" })],
    part: partClan(),
    ledger: lh.ledger,
  });
  const uc = await leader(uh);
  const unverified = await api(uh, uc, "GET", "/api/clans/0QC8RCGY/needs");
  assert.equal(unverified.status, 200, JSON.stringify(unverified.body));
  assert.deepEqual(unverified.body.needs, []);
  assert.equal(unverified.body.needs_total, 0);
  const oh = harness({
    players: [player({ clan_tag: "#0PY", clan_name: "Other" })],
    part: partClan(),
  });
  const stranger = await api(
    oh,
    await leader(oh),
    "GET",
    "/api/clans/0QC8RCGY/needs",
  );
  assert.equal(stranger.status, 403, JSON.stringify(stranger.body));
});

test("Home's needs: the top two of Actions' own order, only what this person can take, and reading evaluates nothing", async () => {
  const lh = harness({ part: partClan() });
  const lc = await leader(lh);
  const before = await api(lh, lc, "GET", "/api/clans/0QC8RCGY/home");
  assert.equal(before.status, 200, JSON.stringify(before.body));
  assert.equal(before.body.needs_total, 0, "Home raised nothing");
  assert.equal(before.body.role, "leader");

  await historicalRemoval(lh);
  const list = (await api(lh, lc, "GET", "/api/clans/0QC8RCGY/actions")).body
    .open;
  assert.ok(list.length >= 1);
  const home = (await api(lh, lc, "GET", "/api/clans/0QC8RCGY/home")).body;
  assert.equal(home.needs_total, list.length);
  assert.ok(home.needs.length <= 2);
  assert.deepEqual(
    home.needs.map((n) => n.number),
    inActionOrder(list)
      .slice(0, 2)
      .map((a) => a.number),
  );

  const eh = harness({
    players: [player({ player_tag: "#O1", clan_role: "elder" })],
    part: partClan(),
    ledger: lh.ledger,
  });
  const ec = await leader(eh);
  const elder = (await api(eh, ec, "GET", "/api/clans/0QC8RCGY/home")).body;
  assert.ok(!elder.needs.some((n) => n.type === "removal"));
});

test("delivery ratings tolerate a failed history read and reject a malformed write", async () => {
  const ratings = {
    mine() {
      throw new Error("unavailable");
    },
  };
  assert.deepEqual(await ratingsOf(ratings, [{ ledger_id: "post-1" }]), {});
  await assert.rejects(rateWith(ratings, "activity", "#CLAN", null), {
    status: 400,
    code: "bad_request",
  });
});
