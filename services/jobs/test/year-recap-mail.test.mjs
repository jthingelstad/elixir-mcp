/**
 * "Your 2026 is ready" (0327): the by-hand year_recap_mail op on a scratch
 * database. Each mail shape (leader, member, player, following), the
 * skips and their reasons (mail_off, nothing_to_show, already_sent), the
 * dry run writing nothing and naming no address, a preview, a second run
 * telling no one twice, a run stopped short carrying on, and Every email
 * off holding for this kind born after it. Invented players only.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { eventOps } from "../src/index.mjs";
import { JOB_LIMITS } from "../src/db.mjs";
import { runYearRecapMail } from "../src/email/year-recap-mail.mjs";
import { scratchDb } from "../../../packages/ingest/test/helpers.mjs";

const CLAN = "#0GRJCUV";
const LEAD = "#0PLUG2V9";
const ALT = "#0QGRJCUV2";
const MEMBER = "#0PYLQ2";
const SOLO = "#0Q2L8";
const OFF = "#0YY9P";
const ALL_OFF = "#0PQ2VY";
const NO_EMAIL = "#0CU8LG";
const HOSTILE = "<img src=x onerror=alert(1)>Fern";

let scratch;
const ids = {};

const facts = (battles) => ({
  activity: { battles },
  modes: {
    played: ["ladder", "war", "casual"],
    trophy_road: { best_trophies: 9000 },
  },
});

before(async () => {
  scratch = await scratchDb("year_recap_mail");
  const { db } = scratch;
  await db.query("insert into clan(clan_tag,name) values ($1,'Example Clan')", [
    CLAN,
  ]);
  const names = {
    [LEAD]: "Lead",
    [ALT]: "Lead Alt",
    [MEMBER]: HOSTILE,
    [SOLO]: "Solo",
    [OFF]: "Quiet",
    [ALL_OFF]: "Hush",
    [NO_EMAIL]: "Nomail",
  };
  for (const [tag, name] of Object.entries(names)) {
    await db.query("insert into player(player_tag,name) values ($1,$2)", [
      tag,
      name,
    ]);
    await db.query(
      `insert into year_recap (subject_kind, subject_tag, year, version, facts)
       values ('player', $1, 2026, 1, $2)`,
      [tag, facts(tag === MEMBER ? 800 : 300)],
    );
  }
  await db.query(
    `insert into year_recap (subject_kind, subject_tag, year, version, facts)
     values ('clan', $1, 2026, 1, $2)`,
    [CLAN, { war: { weeks: 52, first_places: 3 }, lines: [{ tag: LEAD }] }],
  );
  for (const [tag, role] of [
    [LEAD, "leader"],
    [MEMBER, "member"],
  ])
    await db.query(
      "insert into clan_membership(clan_tag,player_tag,joined_observed_at,baseline,role) values ($1,$2,'2026-01-10',true,$3)",
      [CLAN, tag, role],
    );
  const account = async (key, email = `${key}@example.com`) =>
    (ids[key] = (
      await db.query(
        `insert into account (email_hash, email, status) values ($1, $2, 'approved')
         returning account_id`,
        [key, email],
      )
    ).rows[0].account_id);
  const claim = (id, tag, rel, verified = true) =>
    db.query(
      `insert into claim(account_id,player_tag,status,relationship,is_primary)
       values ($1,$2,$3,$4,$5)`,
      [id, tag, verified ? "verified" : "unverified", rel, rel === "primary"],
    );
  await claim(await account("leader"), LEAD, "primary");
  await claim(ids.leader, ALT, "alt");
  await claim(await account("member"), MEMBER, "primary");
  await claim(await account("solo"), SOLO, "primary");
  await claim(await account("parent"), MEMBER, "friend", false);
  await claim(ids.parent, SOLO, "friend", false);
  await claim(await account("off"), OFF, "primary");
  await db.query(
    `insert into account_email_pref (account_id, kind, enabled, via)
     values ($1, 'year_recap_ready', false, 'profile')`,
    [ids.off],
  );
  // Every email off (0327's own row): holds for this kind, which has no
  // row of its own.
  await claim(await account("alloff"), ALL_OFF, "primary");
  await db.query(
    `insert into account_email_pref (account_id, kind, enabled, via)
     values ($1, 'all', false, 'profile')`,
    [ids.alloff],
  );
  await claim(await account("nomail", null), NO_EMAIL, "primary");
  await account("nothing");
});
after(async () => scratch.drop());

const run = (spec, extra = {}) => {
  const sent = [];
  return runYearRecapMail({
    databaseUrl: null,
    db: scratch.db,
    spec,
    enqueue: async (m) => sent.push(m),
    secret: "test-secret",
    ...extra,
  }).then((r) => ({ ...r, sent }));
};

test("its payload and limits: by hand only, mail's limits", () => {
  assert.deepEqual(eventOps({ year_recap_mail: { dry_run: true } }), [
    "year_recap_mail",
  ]);
  assert.deepEqual(JOB_LIMITS.year_recap_mail, JOB_LIMITS.email);
});

test("it refuses a payload that does not say dry run or not, or a bad preview id", async () => {
  await assert.rejects(run(true), /dry_run/);
  await assert.rejects(run({}), /dry_run/);
  await assert.rejects(run({ preview_account: "nope" }), /account id/);
});

test("a dry run counts each shape and every skip with its reason, writes nothing and names no address", async () => {
  const r = await run({ dry_run: true });
  assert.deepEqual(r.mailed, {
    leader: 1,
    member: 1,
    player: 1,
    following: 1,
  });
  assert.deepEqual(r.skipped, {
    mail_off: 3,
    nothing_to_show: 1,
    already_sent: 0,
  });
  assert.equal(r.sent.length, 0);
  assert.equal(r.noticed, 0);
  const { rows } = await scratch.db.query(
    "select count(*)::int as n from year_recap_notice",
  );
  assert.equal(rows[0].n, 0);
  assert.equal(JSON.stringify(r).includes("@example.com"), false);
});

test("a preview renders one account's mail and sends nothing", async () => {
  const r = await run({ preview_account: ids.leader });
  assert.equal(r.preview.shape, "leader");
  assert.equal(r.preview.subject, "Your 2026 is ready");
  assert.match(r.preview.text, /Lead’s 2026/);
  assert.match(r.preview.text, /Example Clan’s 2026/);
  assert.match(r.preview.text, /You lead this clan/i);
  assert.match(r.preview.text, /Lead Alt’s 2026/);
  assert.equal(r.sent.length, 0);
  assert.deepEqual(await run({ preview_account: ids.nothing }), {
    preview: null,
    reason: "nothing_to_show",
    sent: [],
  });
});

test("the send: one mail per shape, a notice for everyone with something to show, and a second run tells no one twice", async () => {
  // Stopped after its first account: incomplete, and the rest wait.
  let left = 2;
  const short = await run(
    { dry_run: false },
    { remainingMs: () => (left-- > 0 ? 600_000 : 0) },
  );
  assert.equal(short.incomplete, true);
  assert.equal(short.noticed + short.skipped.nothing_to_show, 1);
  const r = await run({ dry_run: false });
  assert.equal(r.incomplete, false);
  const before = short.sent.length;
  const all = [...short.sent, ...r.sent];
  assert.equal(all.length, 4);
  assert.equal(before + r.sent.length, 4);
  const to = Object.fromEntries(all.map((m) => [m.to, m]));
  assert.equal(to["leader@example.com"].subject, "Your 2026 is ready");
  assert.equal(to["member@example.com"].subject, "Your 2026 is ready");
  assert.equal(to["solo@example.com"].subject, "Your 2026 is ready");
  assert.equal(to["parent@example.com"].subject, "Their 2026 is ready");
  // Never the mail-off accounts, nor one with no address.
  for (const off of ["off@example.com", "alloff@example.com"])
    assert.equal(to[off], undefined);
  // The leader's line; nobody else's. No Discord button anywhere.
  assert.match(to["leader@example.com"].text, /You lead this clan/i);
  // The leader's Discord line points at the clan's year page, where the
  // button is (2026-12-06).
  assert.match(to["leader@example.com"].text, /post the year there/);
  assert.doesNotMatch(to["member@example.com"].text, /post the year there/);
  assert.doesNotMatch(to["member@example.com"].text, /You lead this clan/i);
  for (const m of all) {
    // Only the leader's mail names Discord, and never links to it: its
    // line points at the clan's year page (2026-12-06).
    if (m.to === "leader@example.com")
      assert.doesNotMatch(m.html, /discord\.(?:com|gg)|discordapp/i);
    else assert.doesNotMatch(m.html, /discord/i);
    assert.match(m.html, /not endorsed by Supercell/);
    assert.ok(m.unsubscribe?.url, "a one-click unsubscribe");
    assert.ok(m.text.length > 0 && m.html.length > 0);
  }
  // A hostile game name is text, never markup.
  assert.doesNotMatch(to["member@example.com"].html, /<img src=x/);
  assert.doesNotMatch(to["parent@example.com"].html, /<img src=x/);
  // The member's mail: their year and the clan's; the solo's: no clan.
  assert.match(to["member@example.com"].text, /Example Clan’s 2026/);
  assert.doesNotMatch(to["solo@example.com"].text, /Example Clan/);
  // Tracking per mail: one pixel, named by the kind and year, never the
  // reader.
  for (const m of all) {
    const pixels = m.html.match(/tinylytics\.app\/pixel\/[^"]+/g) ?? [];
    assert.equal(pixels.length, 1);
    assert.match(pixels[0], /path=%2Fmail%2Fyear_recap_ready%2F2026/);
  }
  assert.equal(to["leader@example.com"].html.includes(ids.leader), false);
  // A notice for every account with something to show, mail or not.
  const { rows } = await scratch.db.query(
    `select a.email_hash as who, n.shape, n.send_id is not null as mailed
       from year_recap_notice n join account a using (account_id)
      order by a.email_hash`,
  );
  assert.deepEqual(
    rows.map((x) => [x.who, x.shape, x.mailed]),
    [
      ["alloff", "player", false],
      ["leader", "leader", true],
      ["member", "member", true],
      ["nomail", "player", false],
      ["off", "player", false],
      ["parent", "following", true],
      ["solo", "player", true],
    ],
  );
  // Again: nothing sent, everyone already told.
  const again = await run({ dry_run: false });
  assert.equal(again.sent.length, 0);
  assert.equal(again.skipped.already_sent, 7);
  assert.equal(again.skipped.nothing_to_show, 1);
});

test("a mail sent by a run that stopped before its notice is not sent again", async () => {
  const { db } = scratch;
  // As if the notice was lost after the send: the ledger still has it.
  await db.query("delete from year_recap_notice where account_id = $1", [
    ids.solo,
  ]);
  const r = await run({ dry_run: false });
  assert.equal(r.sent.length, 0);
  assert.equal(r.noticed, 1);
  const { rows } = await db.query(
    "select count(*)::int as n from year_recap_notice where account_id = $1",
    [ids.solo],
  );
  assert.equal(rows[0].n, 1);
});

test("a late recap notice cannot recreate personal state after removal", async () => {
  const { db } = scratch;
  await db.query("delete from year_recap_notice where account_id=$1", [
    ids.solo,
  ]);
  let reached = false;
  const interrupted = {
    query: async (sql, args) => {
      if (sql.includes("insert into year_recap_notice")) {
        reached = true;
        await db.query(
          "update account set status='disabled' where account_id=$1",
          [ids.solo],
        );
      }
      return db.query(sql, args);
    },
  };
  const r = await run({ dry_run: false }, { db: interrupted });
  assert.ok(reached);
  assert.equal(r.noticed, 0);
  assert.equal(
    (
      await db.query("select from year_recap_notice where account_id=$1", [
        ids.solo,
      ])
    ).rowCount,
    0,
  );
});
