/** Clan's routes, behind the web API's own entries (services/web-api
 * src/routes/clan.mjs), for the Elixir person it signed in. Gate and roster
 * state live only for a request; no OAuth grant or second session is
 * stored here. */
import { normalizeTag, runGate, verifyNotice } from "./gate.mjs";
import {
  withTrace,
  current,
  annotate,
  summarize,
  serverTiming,
} from "./trace.mjs";
import { roleLabel, roleRank } from "./roles.mjs";
import { confirmRole, isLeaderMutation } from "./role-freshness.mjs";

/** Run's reads (slice 8, #766): the leaders' tab, its Waiting and Decided,
 *  Discord, the model and voice, what the clan records. A member or an
 *  unverified leader is refused them here, whatever the page does, and
 *  `GET /run` is the one answer the page asks before drawing Run. */
const RUN_READS = new Set([
  "/run",
  "/history",
  "/model",
  "/voice",
  "/discord",
  "/activity-discord",
  "/sharing",
  "/year/share",
]);
const RUNS_THE_CLAN = new Set(["leader", "coLeader"]);
const runsTheClan = (who) =>
  RUNS_THE_CLAN.has(who.role) && who.verified !== false;
/** Recruit and Scout: a verified elder, co-leader or leader. */
const ELDERS_UP = new Set(["leader", "coLeader", "elder"]);
const eldersUp = (who) => ELDERS_UP.has(who.role) && who.verified !== false;

const json = (statusCode, body, extra = {}) => ({
  statusCode,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...extra.headers,
  },
  cookies: extra.cookies,
  body: JSON.stringify(body),
});

export function createHandler({
  record,
  identity,
  store,
  appUrl,
  elixirUrl,
  manage = null,
  awards = null,
  scout = null,
  recruit = null,
  /** the clan's own model: its key and its uses (`manage/model.mjs`) */
  model = null,
  /** Leader Messages drafted by the clan's model (`manage/drafts.mjs`) */
  drafts = null,
  /** the clan's Social section: the clan map (`manage/social.mjs`) */
  social = null,
  /** Actions posted to the clan's Discord (`manage/discord.mjs`) */
  discord = null,
  /** the clan's activity in a Discord channel of its own, Social's
   *  Discord item (`manage/activity.mjs`) */
  activity = null,
  /** how the clan's messages sound, one setting for the drafts and the
   *  Discord editor (`manage/voice.mjs`) */
  voice = null,
  memberActivity = null,
  /** the clan's timeline for the reader (`readClanFeed` in web-api): Clan's
   *  Feed, slice 8 (#766) */
  feed = null,
  race = null,
  /** the year the selected clan has a stored recap of, or null (web-api
   *  `hasYearRecap`, 2026-12-06): the clan's year tab */
  yearRecap = null,
  /** a leader shares the clan's year (web-api, 2026-12-06): `view(tag)`,
   *  the chat line and the Discord state, null without a recap;
   *  `post(tag)`, the year to the clan's Discord */
  yearShare = null,
  /** the clan directory's tiles for the signed-in person, read through the
   *  approved seam (`@elixir-mcp/auth/clan-context`, #768) */
  directory = null,
  /** the profile images of a page of player tags, a Map of tag to card id
   *  (web-api `verifiedAvatars`, 2026-11-14): the roster's members show
   *  theirs. None given, every member keeps initials. */
  avatars = null,
  now = () => Date.now(),
  log = console,
}) {
  for (const [k, v] of Object.entries({
    record,
    identity,
    store,
    appUrl,
    elixirUrl,
  })) {
    if (!v) throw new Error(`handler needs ${k}`);
  }
  const loadSession = (event) => identity.load(event);

  async function gateFor() {
    const gate = await runGate({ record });
    if (gate?.status === 401) return { signInRequired: true };
    if (gate?.error) return { error: "elixir_unavailable" };
    return { gate, checkedAt: now() };
  }

  /** The preference key: the primary's tag, or the first tag on the
   *  account for an account with alts but no primary. */
  const prefKey = (gate) =>
    gate.primary?.player_tag ?? gate.identities?.[0]?.player_tag ?? null;

  /**
   * Which clan this session works in. Valid only while it is in the clan
   * set; a remembered preference wins, then a lone clan; more than one
   * with nothing remembered is `null`, and the page shows the chooser.
   */
  async function selectionFor(session, gate) {
    if (!gate.ok) return null;
    const inSet = (tag) => gate.clans.find((c) => c.clan_tag === tag) ?? null;
    if (session.selected && inSet(session.selected.clan_tag))
      return inSet(session.selected.clan_tag);
    let chosen = null;
    const key = session.id;
    let pref = key ? await store.getPreference(key) : null;
    if (!pref && prefKey(gate)) pref = await store.getPreference(prefKey(gate));
    if (pref?.clan_tag) chosen = inSet(pref.clan_tag);
    if (!chosen && gate.clans.length === 1) chosen = gate.clans[0];
    if (chosen) {
      await store.updateSession(session.id, {
        selected: { clan_tag: chosen.clan_tag, player_tag: chosen.acting_as },
      });
      session.selected = {
        clan_tag: chosen.clan_tag,
        player_tag: chosen.acting_as,
      };
    }
    return chosen;
  }

  /**
   * The notice after sign-in: where an unverified player's in-game role
   * (Elder and up) waits for Settings → Players → Verify. `acknowledged` once the
   * person has said so for this very list in this session; a new one
   * (another clan, another role) is shown again.
   */
  const noticeFor = (session, gate) => {
    const notice = gate.ok ? verifyNotice(gate) : null;
    if (!notice) return null;
    return {
      clans: notice.clans,
      acknowledged: session.verifyAck === notice.key,
    };
  };

  const meBody = (session, gate, checkedAt, selected) => ({
    signed_in: true,
    ok: gate.ok,
    reason: gate.ok ? null : gate.reason,
    principal: gate.principal ?? null,
    identities: gate.identities ?? [],
    clans: gate.clans ?? [],
    primary: gate.primary ?? null,
    selected: selected
      ? {
          clan_tag: selected.clan_tag,
          name: selected.name,
          player_tag: selected.acting_as,
          player_name: selected.acting_as_name,
          role: selected.role,
          role_label: selected.role_label,
          verified: selected.verified !== false,
          unlock: selected.unlock ?? null,
          your_tags: selected.your_tags,
        }
      : null,
    verify_notice: noticeFor(session, gate),
    checked_at: new Date(checkedAt).toISOString(),
    scope: session.scope ?? null,
    elixir_url: elixirUrl,
  });

  const signedOut = (extra) => json(401, { signed_in: false, ...extra });

  async function me(event) {
    const session = await loadSession(event);
    if (!session) return signedOut();
    const answer = await gateFor();
    if (answer.signInRequired) return signedOut({ reason: "session_expired" });
    if (answer.error)
      return json(502, { signed_in: true, error: "elixir_unavailable" });
    const selected = await selectionFor(session, answer.gate);
    const body = meBody(session, answer.gate, answer.checkedAt, selected);
    return json(200, await decorateMe(body, selected));
  }

  async function decorateMe(body, selected) {
    // Which pages the selected clan's policy turns on (nothing in clan
    // management exists until a leader saves one), and the rail's Inbox
    // count for a leader: what is waiting, no evaluation.
    // Whether the selected clan's Social section is on (the rail's Map).
    if (social && selected)
      body.social = await social
        .setting(selected.clan_tag)
        .then((x) => ({ enabled: x.enabled }))
        .catch(() => ({ enabled: true }));
    // The clan's year tab shows only when its recap is stored (2026-12-06).
    if (yearRecap && selected)
      body.year_recap = await yearRecap(selected.clan_tag).catch(() => null);
    if (manage && selected) {
      body.policy = await manage
        .policySummary(selected.clan_tag)
        .catch(() => null);
      // The rail's Actions count: what waits for this person, as who they
      // are in this clan.
      body.open_actions = await manage
        .openActionCount(selected.clan_tag, {
          player_tag: selected.acting_as ?? selected.player_tag,
          role: selected.role,
        })
        .catch(() => 0);
    }
    return body;
  }

  /** "I understand": the notice after sign-in is acknowledged for this
   *  session, for the list it showed. */
  async function acknowledgeVerify(event) {
    const session = await loadSession(event);
    if (!session) return signedOut();
    const gated = await gateFor();
    if (gated.signInRequired) return signedOut({ reason: "session_expired" });
    if (gated.error) return json(502, { error: "elixir_unavailable" });
    const notice = gated.gate.ok ? verifyNotice(gated.gate) : null;
    if (notice) {
      await store.updateSession(session.id, { verifyAck: notice.key });
      session.verifyAck = notice.key;
    }
    const selected = await selectionFor(session, gated.gate);
    return json(
      200,
      await decorateMe(
        meBody(session, gated.gate, gated.checkedAt, selected),
        selected,
      ),
    );
  }

  /** Choose the clan to work in. Remembered for the next sign-in too. */
  async function select(event) {
    const session = await loadSession(event);
    if (!session) return signedOut();
    let body = {};
    try {
      body = JSON.parse(event.body ?? "{}");
    } catch {
      return json(400, { error: "bad_request" });
    }
    const tag = normalizeTag(body.clan_tag);
    if (!tag) return json(400, { error: "bad_request", hint: "clan_tag" });
    const gated = await gateFor();
    if (gated.signInRequired) return signedOut({ reason: "session_expired" });
    if (gated.error) return json(502, { error: "elixir_unavailable" });
    if (!gated.gate.ok)
      return json(403, { error: "gate", reason: gated.gate.reason });
    const chosen = gated.gate.clans.find((c) => c.clan_tag === tag);
    if (!chosen) return json(403, { error: "not_your_clan", clan_tag: tag });
    const selected = {
      clan_tag: chosen.clan_tag,
      player_tag: chosen.acting_as,
    };
    await store.updateSession(session.id, { selected });
    session.selected = selected;
    const key = session.id;
    if (key)
      await store.putPreference(key, {
        clan_tag: chosen.clan_tag,
        chosen_at: new Date(now()).toISOString(),
      });
    return json(
      200,
      await decorateMe(
        meBody(session, gated.gate, gated.checkedAt, chosen),
        chosen,
      ),
    );
  }

  async function roster(event) {
    const session = await loadSession(event);
    if (!session) return signedOut();
    const gated = await gateFor();
    if (gated.signInRequired) return signedOut({ reason: "session_expired" });
    if (gated.error) return json(502, { error: "elixir_unavailable" });
    if (!gated.gate.ok)
      return json(403, { error: "gate", reason: gated.gate.reason });

    // The clan is named in the query (the page's URL), else the selection.
    // Either way it must be one of the person's clans.
    const q = event.queryStringParameters ?? {};
    let clan = null;
    if (q.clan) {
      const tag = normalizeTag(q.clan);
      clan = tag ? gated.gate.clans.find((c) => c.clan_tag === tag) : null;
      if (!clan)
        return json(403, { error: "not_your_clan", clan_tag: tag ?? q.clan });
    } else {
      clan = await selectionFor(session, gated.gate);
      if (!clan) return json(409, { error: "no_selection" });
    }
    const got = await loadRoster(session, clan);
    if (got.response) return got.response;
    return json(200, got.body);
  }

  /** Read the named clan from the recorded facts for this request. */
  async function loadRoster(session, clan) {
    const clanTag = clan.clan_tag;
    const t = now();
    // The clan is named explicitly rather than left to the tool's default,
    // which is the first RECORDED clan among the account's claims and can
    // be an alt's clan when the primary's is not recorded.
    const r = await record.read("clans_roster", { clan_tag: clanTag });
    if (!r.ok) {
      if (r.code === "not_recorded" || r.code === "no_subject")
        return {
          body: {
            clan_tag: clanTag,
            name: clan.name,
            not_recorded: true,
            hint: r.hint ?? null,
            cached_at: new Date(t).toISOString(),
          },
        };
      log.warn?.("roster_failed", { error: r.error, code: r.code });
      return { response: json(502, { error: "elixir_unavailable" }) };
    }
    const shaped = shapeRoster(r.body, { yourTags: clan.your_tags });
    const faces = avatars
      ? await avatars(shaped.members.map((m) => m.player_tag))
      : null;
    const body = faces?.size
      ? {
          ...shaped,
          members: shaped.members.map((m) =>
            faces.has(m.player_tag)
              ? { ...m, avatar_card_id: faces.get(m.player_tag) }
              : m,
          ),
        }
      : shaped;
    // The roster read is also how the policy gate learns the clan's size.
    if (manage)
      await manage
        .noteSize(clanTag, body.member_count)
        .catch((e) =>
          log.warn?.("clan_size_note_failed", { error: e.message }),
        );
    return { body: { ...body, cached_at: new Date(t).toISOString() } };
  }

  /** A person's verified player tags: one place is written under each. */
  const verifiedTags = (gate) =>
    (gate.identities ?? [])
      .filter((i) => i.claim_status === "verified")
      .map((i) => i.player_tag);

  /** The person's own place for the clan map: read, set, cleared. One
   *  place per person, whichever of their clans they set it from. */
  async function placeRoute(event, method) {
    const session = await loadSession(event);
    if (!session) return signedOut();
    const gated = await gateFor();
    if (gated.signInRequired) return signedOut({ reason: "session_expired" });
    if (gated.error) return json(502, { error: "elixir_unavailable" });
    const tags = verifiedTags(gated.gate);
    if (!tags.length) return json(403, { error: "gate", reason: "unverified" });
    const person = { tags };
    try {
      if (method === "GET")
        return json(200, { place: await social.myPlace(person) });
      if (method === "PUT") {
        const body = parseBody(event);
        if (body === null) return json(400, { error: "bad_request" });
        return json(200, { place: await social.setMyPlace(person, body) });
      }
      if (method === "DELETE")
        return json(200, await social.clearMyPlace(person));
      return json(404, { error: "not_found" });
    } catch (err) {
      if (err?.status)
        return json(err.status, { error: err.code, ...(err.detail ?? {}) });
      throw err;
    }
  }

  /**
   * The signed-in person in one of THEIR clans: the session, the gate, the
   * clan from the set and who they are there (tag, name, role). Every
   * Manage route starts here; role checks happen in the service.
   */
  async function clanContext(event, tagInput) {
    const session = await loadSession(event);
    if (!session) return { response: signedOut() };
    const gated = await gateFor();
    if (gated.signInRequired)
      return { response: signedOut({ reason: "session_expired" }) };
    if (gated.error)
      return { response: json(502, { error: "elixir_unavailable" }) };
    if (!gated.gate.ok)
      return {
        response: json(403, { error: "gate", reason: gated.gate.reason }),
      };
    const tag = normalizeTag(tagInput);
    const clan = tag ? gated.gate.clans.find((c) => c.clan_tag === tag) : null;
    if (!clan)
      return {
        response: json(403, {
          error: "not_your_clan",
          clan_tag: tag ?? tagInput,
        }),
      };
    return {
      session,
      gate: gated.gate,
      clan,
      who: {
        player_tag: clan.acting_as,
        name: clan.acting_as_name ?? null,
        role: clan.role,
        verified: clan.verified !== false,
      },
    };
  }

  function parseBody(event) {
    try {
      return JSON.parse(event.body ?? "{}") ?? {};
    } catch {
      return null;
    }
  }

  async function manageRoute(event, method, path) {
    const m = /^\/api\/clans\/([0-9A-Za-z]{3,12})(\/.*)?$/.exec(path);
    if (!m) return null;
    const rest = m[2] ?? "";
    // Every clan route needs a session: Clan is for a
    // clan's members and publishes nothing (Jamie, 2026-09-25).
    const ctx = await clanContext(event, m[1]);
    if (ctx.response) return ctx.response;
    const { clan } = ctx;
    let { who } = ctx;
    const tag = clan.clan_tag;
    annotate({ clan: tag, role: who.role });
    // An unverified player is a member who reads (Jamie, 2026-09-26):
    // Elixir lets several accounts claim one tag unproven, so nothing is
    // done here in its name, and the map, where members say where they
    // play from, stays with verified members.
    if (!who.verified && (method !== "GET" || rest === "/map"))
      return json(403, { error: "unverified", player_tag: who.player_tag });
    const body =
      method === "GET" || method === "DELETE" ? {} : parseBody(event);
    if (body === null) return json(400, { error: "bad_request" });
    try {
      // A leader's role is the record's; before acting on it, the record
      // must have read the roster within the hour (role-freshness.mjs).
      if (isLeaderMutation(method, rest, who.role)) {
        await confirmRole({ record, clanTag: tag, now: now() });
        // A roster read admitted between the gate above and that check
        // would be fresh while `who` is not (Codex on #519): read the
        // role again, after the read that found the roster fresh.
        const again = await clanContext(event, m[1]);
        if (again.response) return again.response;
        who = again.who;
        annotate({ role: who.role });
        if (!who.verified)
          return json(403, { error: "unverified", player_tag: who.player_tag });
      }
      if (method === "GET" && RUN_READS.has(rest) && !runsTheClan(who))
        return json(403, { error: "leaders_only" });
      if (method === "GET" && rest === "/run")
        return json(200, { clan_tag: tag, run: true });
      // A leader shares the clan's year (2026-12-06): the chat line and
      // whether the Discord button shows; then the post, a leader's act.
      if (yearShare && method === "GET" && rest === "/year/share") {
        const view = await yearShare.view(tag);
        return view ? json(200, view) : json(404, { error: "not_found" });
      }
      if (yearShare && method === "POST" && rest === "/year/discord") {
        if (!runsTheClan(who)) return json(403, { error: "leaders_only" });
        const { status, ...out } = await yearShare.post(tag);
        return json(status, out);
      }
      // The Feed: the clan's timeline as this member reads it.
      if (feed && method === "GET" && rest === "/feed") {
        const view = event.queryStringParameters?.view ?? "all";
        if (
          view !== "all" &&
          view !== "news" &&
          view !== "questions" &&
          view !== "unanswered"
        )
          return json(400, { error: "bad_view" });
        return json(200, await feed(tag, { view }));
      }
      // The race now, for the clan card and the Feed's race bar (G5): the
      // clan's week as weekly facts, read as this member reads war_current.
      if (race && method === "GET" && rest === "/race")
        return json(200, await race(tag));
      const memberPath = /^\/members\/([0-9A-Za-z]{3,12})\/activity$/.exec(
        rest,
      );
      if (memberActivity && method === "GET" && memberPath)
        return json(
          200,
          await memberActivity(tag, memberPath[1], {
            cursor: event.queryStringParameters?.cursor ?? null,
            to: event.queryStringParameters?.to ?? null,
          }),
        );
      // Social (2026-09-26): the clan map for the clan's members; the
      // switch is read by every member and set by leaders.
      if (social && rest === "/social") {
        if (method === "GET") return json(200, await social.setting(tag));
        if (method === "PUT")
          return json(200, await social.setEnabled(tag, who, body.enabled));
      }
      if (social && method === "GET" && rest === "/map") {
        const got = await loadRoster(ctx.session, clan);
        if (got.response) return got.response;
        if (got.body.not_recorded)
          return json(200, { clan_tag: tag, not_recorded: true, entries: [] });
        return json(
          200,
          await social.map(tag, got.body.members ?? [], {
            tags: verifiedTags(ctx.gate),
          }),
        );
      }
      // Recruiting is the leaders' and elders' tool (Jamie, 2026-11-12,
      // DECISIONS "Members is one page; members keep Standing, and Recruit
      // and Scout are leaders' and elders' tools"): a verified elder,
      // co-leader or leader reads and copies; leaders write the pitch.
      if (recruit && rest === "/recruit") {
        if (method === "GET" && !eldersUp(who))
          return json(403, { error: "elders_only" });
        if (method === "GET")
          return json(
            200,
            await recruit.view(tag, who, {
              refresh: event.queryStringParameters?.refresh === "1",
            }),
          );
        if (method === "POST")
          return json(
            200,
            await recruit.savePitch(
              tag,
              who,
              body.values ?? {},
              body.note ?? null,
            ),
          );
      }
      // A leader drafts the pitch with the clan's own model.
      if (recruit && method === "POST" && rest === "/recruit/draft")
        return json(
          200,
          await recruit.draft(tag, who, body.note ?? null, {
            pending: body.pending ?? null,
          }),
        );
      // The clan's own model: leaders add, replace and remove its key and
      // set its monthly cap. It works for any clan, with or without a
      // policy (Recruit does). Which model each use runs on is Elixir
      // Clan's choice (2026-10-11), so a leader's choice of model is gone.
      if (model && rest === "/model") {
        if (method === "GET") return json(200, await model.status(tag, who));
        if (method === "PUT" && body.key)
          return json(200, await model.setKey(tag, who, { key: body.key }));
        if (method === "PUT" && Object.hasOwn(body ?? {}, "model"))
          return json(410, {
            error: "model_choice_retired",
            message:
              "Elixir chooses the model for each use. The clan's key and its monthly cap are the leaders' to set.",
          });
        // The clan's monthly spend cap: dollars, or null to remove it.
        if (method === "PUT" && Object.hasOwn(body ?? {}, "spend_cap_usd"))
          return json(
            200,
            await model.setSpendCap(tag, who, body.spend_cap_usd),
          );
        if (method === "DELETE") {
          await model.removeKey(tag, who);
          return json(200, { ok: true });
        }
        return json(400, { error: "bad_request" });
      }
      // How the clan's messages sound (2026-10-20): one setting, read by
      // the drafts and the Discord editor; leaders read and set it.
      if (voice && rest === "/voice") {
        if (method === "GET") return json(200, await voice.view(tag, who));
        if (method === "PUT")
          return json(200, await voice.set(tag, who, body.voice ?? null));
        return json(400, { error: "bad_request" });
      }
      // The clan's activity in its own Discord channel (Social): leaders
      // connect it and choose what is posted; its voice is the clan's.
      if (activity && rest === "/activity-discord") {
        if (method === "GET") return json(200, await activity.status(tag, who));
        if (method === "PUT")
          return json(
            200,
            await activity.save(tag, who, body, {
              clanName: clan.name ?? null,
            }),
          );
        if (method === "DELETE")
          return json(200, await activity.remove(tag, who));
        return json(400, { error: "bad_request" });
      }
      // A leader's rating of one post of the channel (2026-10-11).
      if (activity && method === "POST" && rest === "/activity-discord/rate")
        return json(200, await activity.rate(tag, who, body));
      // A leader's preview of the editor: the last few stories in a voice,
      // posted nowhere; `pending` collects one that outlasted its request.
      if (activity && method === "POST" && rest === "/activity-discord/preview")
        return json(
          200,
          await activity.preview(tag, who, {
            voice: body.voice,
            pending: body.pending ?? null,
          }),
        );
      // Actions in the clan's Discord: leaders connect and remove the
      // webhook. Any clan, with or without a policy, like the model.
      if (discord && rest === "/discord") {
        if (method === "GET") return json(200, await discord.status(tag, who));
        if (method === "PUT")
          return json(
            200,
            await discord.setWebhook(tag, who, {
              url: body.url,
              clanName: clan.name ?? null,
            }),
          );
        if (method === "DELETE")
          return json(200, await discord.removeWebhook(tag, who));
        return json(400, { error: "bad_request" });
      }
      // A leader's rating of one delivered Action (2026-10-11).
      if (discord && rest === "/discord/rate" && method === "POST")
        return json(200, await discord.rate(tag, who, body));
      // The one role a new Action mentions (2026-10-11, opt in).
      if (discord && rest === "/discord/mention" && method === "POST")
        return json(
          200,
          await discord.setMentionRole(tag, who, {
            role_id: body?.role_id ?? null,
          }),
        );
      // The key's model list, read again when it is due (Settings asks
      // after it has drawn; `refreshModels` bounds it to once a day).
      if (model && method === "POST" && rest === "/model/refresh")
        return json(200, await model.refreshModels(tag, who));
      // An action's message in the clan's voice, by the clan's own model.
      const draft = /^\/actions\/([A-Za-z0-9_-]+)\/draft$/.exec(rest);
      if (method === "POST" && draft) {
        if (!drafts) return json(404, { error: "not_found" });
        return json(
          200,
          await drafts.leaderMessage(tag, who, draft[1], {
            note: body.note ?? null,
            // A chat draft's tone, from `CHAT_TONES`.
            tone: body.tone ?? null,
            clanName: clan.name ?? null,
            expectedDraftVersion: body.expected_draft_version ?? null,
            channel: body.channel ?? null,
            // A draft that outlasted its first request: asked for again.
            pending: body.pending ?? null,
          }),
        );
      }
      if (!manage) return json(404, { error: "not_found" });
      if (method === "GET" && rest === "/manage")
        return json(
          200,
          await manage.manageView(tag, who, {
            refresh: event.queryStringParameters?.refresh === "1",
          }),
        );
      if (method === "GET" && rest === "/history")
        return json(200, await manage.history(tag, who));
      // "You here": a member's own numbers and place in this clan.
      if (method === "GET" && rest === "/me")
        return json(200, await manage.memberView(tag, who));
      // Home's clan card and "Needs you"; web-api calls it in-process.
      if (method === "GET" && rest === "/home")
        return json(200, {
          ...(await manage.homeView(tag, who)),
          name: clan.name ?? null,
          role: who.role,
          verified: who.verified !== false,
          unlock: clan.unlock ?? null,
        });
      // "Needs you" alone, so it need not wait for the card's record reads.
      // `?basis=1` (Home's clan card) adds the reader's role and what the
      // stored card was judged on, so the card's live half is this read.
      if (method === "GET" && rest === "/needs")
        return json(200, {
          ...(await manage.needsView(tag, who)),
          unlock: clan.unlock ?? null,
          ...(event.queryStringParameters?.basis === "1"
            ? {
                role: who.role,
                verified: who.verified !== false,
                basis: await manage.cardBasis(tag, who),
              }
            : {}),
        });
      // The week in the clan: every member's, any clan, any size.
      if (method === "GET" && rest === "/week") {
        const week = event.queryStringParameters?.week ?? null;
        if (week !== null && !/^[0-9]{4}-[Ww][0-9]{2}$/.test(week))
          return json(400, { error: "bad_request" });
        return json(200, await manage.weekView(tag, who, { week }));
      }
      if (method === "GET" && rest === "/season")
        return json(200, await manage.seasonView(tag, who));
      // A member's own away: their page, their word, the policy's cap.
      if (rest === "/me/away") {
        if (method === "GET") return json(200, await manage.myAway(tag, who));
        if (method === "PUT")
          return json(200, await manage.setAway(tag, who, body));
        if (method === "DELETE") {
          await manage.clearAway(tag, who);
          return json(200, { ok: true });
        }
      }
      // Core context keeps the existing person/session Clan audience and
      // requires verified membership. It is not an agent or public API door.
      if (method === "GET" && rest === "/policy/context") {
        if (who.verified !== true)
          return json(403, { error: "gate", reason: "unverified" });
        return json(200, await manage.policyContext(tag, who));
      }
      if (method === "GET" && rest === "/policy")
        return json(200, await manage.policyView(tag, who));
      if (method === "POST" && rest === "/policy")
        return json(
          200,
          await manage.savePolicy(
            tag,
            who,
            body.values ?? {},
            body.note ?? null,
            body.expected_version ?? null,
          ),
        );
      if (method === "POST" && rest === "/policy/preview")
        return json(
          200,
          await manage.previewPolicy(tag, who, body.values ?? {}),
        );
      if (method === "GET" && rest === "/actions") {
        const view = await manage.actionsView(tag, who, {
          refresh: event.queryStringParameters?.refresh === "1",
        });
        // Leaders are told whether the clan's model can draft messages,
        // and whether its Discord hears about Actions (the page nudges).
        if (model && ["leader", "coLeader"].includes(who.role))
          view.model = await model.summary(tag);
        if (discord && ["leader", "coLeader"].includes(who.role))
          view.discord = await discord.summary(tag);
        return json(200, view);
      }
      // One action by its number, for "take a look at action 37".
      const byNumber = /^\/actions\/([0-9]{1,7})$/.exec(rest);
      if (method === "GET" && byNumber) {
        const view = await manage.actionByNumber(tag, who, Number(byNumber[1]));
        if (model && ["leader", "coLeader"].includes(who.role))
          view.model = await model.summary(tag);
        return json(200, view);
      }
      const reopen = /^\/actions\/([A-Za-z0-9_-]+)\/reopen$/.exec(rest);
      if (method === "POST" && reopen)
        return json(200, await manage.reopen(tag, who, reopen[1], body));
      const decide = /^\/actions\/([A-Za-z0-9_-]+)\/decide$/.exec(rest);
      const lifecycleShare = /^\/actions\/([A-Za-z0-9_-]+)\/share$/.exec(rest);
      if (method === "POST" && lifecycleShare)
        return json(
          200,
          await manage.shareLifecycle(tag, who, lifecycleShare[1], body),
        );
      const sentMessage =
        /^\/actions\/([A-Za-z0-9_-]+)\/messages\/([0-9]{1,3})\/sent$/.exec(
          rest,
        );
      if (method === "POST" && sentMessage)
        return json(
          200,
          await manage.messageSent(
            tag,
            who,
            sentMessage[1],
            Number(sentMessage[2]),
            body,
          ),
        );
      if (method === "POST" && decide)
        return json(200, await manage.decide(tag, who, decide[1], body));
      // What the clan records in Elixir: read-only, always on.
      if (rest === "/sharing" && method === "GET")
        return json(200, await manage.sharingView(tag, who));
      const comment = /^\/actions\/([A-Za-z0-9_-]+)\/comments$/.exec(rest);
      if (method === "POST" && comment)
        return json(200, await manage.comment(tag, who, comment[1], body.text));
      // Member exceptions (2026-11-23): the clan's list, one member's,
      // and a leader setting, changing or ending one kind on a member.
      if (method === "GET" && rest === "/exceptions")
        return json(200, await manage.exceptionsView(tag, who));
      const memberExceptions =
        /^\/members\/([0-9A-Za-z]{3,12})\/exceptions$/.exec(rest);
      if (method === "GET" && memberExceptions) {
        const ptag = normalizeTag(memberExceptions[1]);
        if (!ptag) return json(400, { error: "bad_request" });
        return json(200, await manage.memberExceptions(tag, who, ptag));
      }
      const exception =
        /^\/members\/([0-9A-Za-z]{3,12})\/exceptions\/([a-z_]{1,20})$/.exec(
          rest,
        );
      if (exception) {
        const ptag = normalizeTag(exception[1]);
        if (!ptag) return json(400, { error: "bad_request" });
        if (method === "PUT")
          return json(
            200,
            await manage.setException(tag, who, ptag, exception[2], body),
          );
        if (method === "DELETE") {
          await manage.endException(tag, who, ptag, exception[2]);
          return json(200, { ok: true });
        }
      }
      // One member's history in the clan, for the leaders' member page
      // (Run › Members, 2026-11-23): private Clan state, leaders only.
      const memberHistory = /^\/members\/([0-9A-Za-z]{3,12})\/history$/.exec(
        rest,
      );
      if (method === "GET" && memberHistory) {
        if (!runsTheClan(who)) return json(403, { error: "leaders_only" });
        const ptag = normalizeTag(memberHistory[1]);
        if (!ptag) return json(400, { error: "bad_request" });
        return json(200, await manage.memberHistory(tag, who, ptag));
      }
      const notes = /^\/members\/([0-9A-Za-z]{3,12})\/notes$/.exec(rest);
      if (notes) {
        const ptag = normalizeTag(notes[1]);
        if (!ptag) return json(400, { error: "bad_request" });
        if (method === "GET")
          return json(200, { notes: await manage.notesFor(tag, who, ptag) });
        if (method === "POST")
          return json(200, await manage.addNote(tag, who, ptag, body.text));
      }
      const note = /^\/notes\/([A-Za-z0-9_-]+)$/.exec(rest);
      if (method === "DELETE" && note) {
        await manage.removeNote(tag, who, note[1]);
        return json(200, { ok: true });
      }
      if (method === "GET" && rest === "/standing")
        return json(200, await manage.standing(tag, who));
      if (awards) {
        if (method === "POST" && rest === "/awards/update")
          return json(
            200,
            await awards.currentUpdate(tag, who, body.request_id),
          );
        if (method === "GET" && ["/awards", "/awards/manage"].includes(rest))
          return json(
            200,
            await awards.manageView(tag, who, {
              refresh: event.queryStringParameters?.refresh === "1",
            }),
          );
        if (method === "POST" && rest === "/awards/config")
          return json(
            200,
            await awards.saveConfig(
              tag,
              who,
              body.values ?? {},
              body.note ?? null,
            ),
          );
        if (method === "POST" && rest === "/awards/grants") {
          const ptag = normalizeTag(String(body.player_tag ?? ""));
          if (!ptag) return json(400, { error: "bad_request" });
          return json(
            200,
            await awards.grant(tag, who, { ...body, player_tag: ptag }),
          );
        }
        const grant =
          /^\/awards\/grants\/([0-9]{1,4})\/([a-z][a-z0-9_]{1,31})\/([0-9A-Za-z]{3,12})$/.exec(
            rest,
          );
        if (method === "DELETE" && grant) {
          const ptag = normalizeTag(grant[3]);
          if (!ptag) return json(400, { error: "bad_request" });
          await awards.revoke(tag, who, {
            season_id: Number(grant[1]),
            award_id: grant[2],
            player_tag: ptag,
          });
          return json(200, { ok: true });
        }
        // The clan's trophy case, for every member.
        if (method === "GET" && rest === "/trophies")
          return json(200, await awards.trophyCase(tag, who));
        // One member's trophy case.
        const trophy = /^\/members\/([0-9A-Za-z]{3,12})\/grants$/.exec(rest);
        if (method === "GET" && trophy) {
          const ptag = normalizeTag(trophy[1]);
          if (!ptag) return json(400, { error: "bad_request" });
          return json(200, { grants: await awards.forMember(tag, ptag) });
        }
      }
      if (method === "POST" && rest === "/scout") {
        if (!eldersUp(who)) return json(403, { error: "elders_only" });
        // Scout works before a clan has a policy: the applicant's own
        // statistics, with nothing of the clan's to check them against.
        const policy = await manage.policyFor(tag);
        const r = await scout({
          tagInput: body.tag,
          policy: policy.set ? policy.values : null,
        });
        return json(r.ok ? 200 : 400, r);
      }
      return json(404, { error: "not_found" });
    } catch (err) {
      if (err?.status) {
        if (err.code === "session_expired")
          return signedOut({ reason: "session_expired" });
        return json(err.status, {
          error: err.code,
          ...(err.errors ? { errors: err.errors } : {}),
          ...(err.detail ?? {}),
        });
      }
      throw err;
    }
  }

  /**
   * One Clan request. The answer carries its story as `trace` (the route,
   * each read of the record, the table's operations, the lock): the web
   * API's one line per request folds it in (2026-11-13), so Clan writes
   * no line of its own. A thrown error is the web API's to answer.
   */
  return function handler(event, { lockMs = null } = {}) {
    const method = event.method;
    const path = mountedPath(event.path ?? "/");
    return withTrace(
      {
        http: routeKey(method, path).replace(" /api/", " /api/clan/"),
        ...(Number.isFinite(lockMs) && lockMs >= 0 ? { lock_ms: lockMs } : {}),
      },
      async () => {
        const trace = current();
        // The trusted request adapter acquired its lock before this trace.
        trace.started -= trace.meta.lock_ms ?? 0;
        const res = await dispatch(event, method, path);
        const summary = summarize(trace, res.statusCode ?? 200);
        return {
          ...res,
          headers: {
            ...(res.headers ?? {}),
            "server-timing": serverTiming(summary),
          },
          trace: summary,
        };
      },
    );
  };

  /** The clan directory: any signed-in person, a clan or none. No gate:
   *  someone looking for a clan has none to pass it with. */
  async function directoryRoute(event) {
    const session = await loadSession(event);
    if (!session) return signedOut();
    const got = await directory();
    if (got?.refused) return json(403, { error: got.refused });
    return json(200, got.directory);
  }

  async function dispatch(event, method, path) {
    if (
      (manage ||
        awards ||
        recruit ||
        social ||
        discord ||
        activity ||
        voice ||
        memberActivity ||
        feed ||
        race ||
        yearShare) &&
      path.startsWith("/api/clans/")
    ) {
      const answered = await manageRoute(event, method, path);
      if (answered) return answered;
    }
    if (method === "GET" && path === "/api/health")
      return json(200, { ok: true });
    if (method === "GET" && path === "/api/me") return await me(event);
    if (method === "POST" && path === "/api/select") return await select(event);
    if (method === "POST" && path === "/api/verify-notice")
      return await acknowledgeVerify(event);
    if (method === "GET" && path === "/api/roster") return await roster(event);
    if (directory && method === "GET" && path === "/api/directory")
      return await directoryRoute(event);
    if (social && path === "/api/me/place")
      return await placeRoute(event, method);
    return json(404, { error: "not_found" });
  }
}

/**
 * This API as Elixir serves it, under /api/clan (2026-09-28), read in the
 * form the routes name: /api/clan/* is /api/*. A path already in that
 * form is itself, as the tests and internal route helpers use it.
 */
export function mountedPath(path) {
  if (path.startsWith("/api/clan/"))
    return `/api/${path.slice("/api/clan/".length)}`;
  return path;
}

/**
 * The request as the log names it: ids and tags replaced by `*` so one
 * route is one series, never a line per member.
 */
export function routeKey(method, path) {
  const generic = path
    .replace(/^\/api\/clans\/[0-9A-Za-z]+/, "/api/clans/*")
    .replace(/\/(actions|notes|members)\/[^/]+/g, "/$1/*")
    .replace(/\/messages\/[0-9]+\/sent$/, "/messages/*/sent")
    .replace(/\/awards\/grants\/.+$/, "/awards/grants/*")
    .replace(/^(\/api\/(?:maintain\/)?feedback)\/[^/]+$/, "$1/*");
  return `${method} ${generic}`;
}

/** The roster's events the clan page shows as comings and goings: joins,
 *  departures and the clan's own race results, newest first. Role
 *  changes stay on The week. */
const COMINGS = new Set(["member_joined", "member_left", "week_resolved"]);
const COMINGS_SHOWN = 6;

/** The roster as the page wants it: grouped by role rank, then trophies,
 *  the signed-in person's row marked, the API's role spelling kept beside
 *  its label. Nothing is added that the tool did not say. The clan's own
 *  figures (what it asks of a joiner, its war trophies, its donations a
 *  week) and its newest comings and goings ride along for the clan page
 *  (the October 2026 canvas). */
export function shapeRoster(body, { yourTags = [] }) {
  const yours = new Set(yourTags);
  const members = (body.members ?? [])
    .map((m) => ({
      player_tag: m.player_tag,
      name: m.name ?? null,
      role: m.role ?? null,
      role_label: roleLabel(m.role),
      trophies: m.trophies ?? null,
      donations_this_week: m.donations_this_week ?? null,
      last_recorded_battle: m.last_recorded_battle ?? null,
      last_seen_in_game: m.last_seen_in_game ?? null,
      first_observed_in_clan: m.first_observed_in_clan ?? null,
      rejoined_observed_at: m.rejoined_observed_at ?? null,
      you: yours.has(m.player_tag),
    }))
    .sort(
      (a, b) =>
        roleRank(a.role) - roleRank(b.role) ||
        (b.trophies ?? -1) - (a.trophies ?? -1) ||
        String(a.name).localeCompare(String(b.name)),
    );
  const roleCounts = {};
  for (const m of members) roleCounts[m.role] = (roleCounts[m.role] ?? 0) + 1;
  return {
    clan_tag: body.clan_tag,
    name: body.name ?? null,
    member_count: body.member_count ?? members.length,
    type: body.type ?? null,
    description: body.description ?? null,
    required_trophies: body.required_trophies ?? null,
    clan_war_trophies: body.clan_war_trophies ?? null,
    donations_per_week: body.donations_per_week ?? null,
    scores_observed_at: body.scores_observed_at ?? null,
    role_counts: roleCounts,
    members,
    comings: (Array.isArray(body.recent_events) ? body.recent_events : [])
      .filter((e) => COMINGS.has(e?.type) && e.at)
      .sort((a, b) => String(b.at).localeCompare(String(a.at)))
      .slice(0, COMINGS_SHOWN)
      .map((e) => ({
        type: e.type,
        at: e.at,
        player_tag: e.detail?.player_tag ?? null,
        name: e.detail?.name ?? null,
        season_id: e.detail?.season_id ?? null,
        section_index: e.detail?.section_index ?? null,
        is_colosseum: e.detail?.is_colosseum === true,
        rank: e.detail?.rank ?? null,
        fame: e.detail?.fame ?? null,
        trophy_change: e.detail?.trophy_change ?? null,
      })),
    events_recorded_since: body.events_recorded_since ?? null,
    your_tags: [...yours],
    notes: Array.isArray(body.notes) ? body.notes : [],
    docs: body.docs ?? null,
    meta: {
      as_of: body.meta?.as_of ?? null,
      freshness_seconds: body.meta?.freshness_seconds ?? null,
      source_polls: body.meta?.source_polls ?? null,
      completeness_note: body.meta?.completeness_note ?? null,
      contract_version: body.meta?.contract_version ?? null,
      disclaimer: body.meta?.disclaimer ?? null,
      timezone_applied: body.meta?.timezone_applied ?? null,
    },
  };
}
