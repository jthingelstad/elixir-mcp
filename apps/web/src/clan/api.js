/** Same-origin Clan route map, using the shared session and CSRF header.
 * Model operations (and connecting Discord, which waits for Discord) get a
 * longer reply window without extending ordinary
 * reads. All answers keep the app client's envelope and retry rules. */

import { createClient } from "../client/index.ts";
import { trackEvent } from "../analytics.js";
import { routeLabel } from "./analytics.js";
import { confirmingRole } from "./lib/role.js";
import { noteWrite } from "../lib/reconcile-gate.js";

const options = {
  headers: { "x-elixir-client": "web" },
  // A failure that never reached the origin is the class of problem only
  // the browser can count (Elixir's lesson); a slow one is counted too.
  onEvent: (event, label) => trackEvent(`web.${event}`, label),
  onSlow: (info) => console.warn("[clan] slow request", info),
  // Routes carry the clan tag; the label masks it (analytics.js).
  routeLabel,
};
const client = createClient(options);
const modelClient = createClient({ ...options, timeoutMs: 30_000 });

const SLOW = /\/(?:model|draft|discord|preview)$/;
const get = (path) => client.get(path);
// A leader's change can wait on their role in the game (lib/role.js).
const post = (path, body) =>
  confirmingRole(() =>
    (SLOW.test(path) ? modelClient : client).post(path, body),
  );
// A saved place can earn On the Map: it lifts the passport's reconcile
// gate (lib/passport.js noteWrite).
const put = (path, body) =>
  confirmingRole(() =>
    (SLOW.test(path) ? modelClient : client).request("PUT", path, body),
  ).then((env) => noteWrite("PUT", path, env));
const del = (path) => confirmingRole(() => client.request("DELETE", path));

/** Where Clan's API answers on Elixir's origin. */
const API = "/api/clan";

const clanBase = (tag) => `${API}/clans/${String(tag).replace(/^#/, "")}`;

export const manageApi = {
  manage: (tag, refresh = false) =>
    get(`${clanBase(tag)}/manage${refresh ? "?refresh=1" : ""}`),
  history: (tag) => get(`${clanBase(tag)}/history`),
  // Clan as one view (slice 8): the clan's timeline, and Run's own answer
  // (403 leaders_only to anyone but a verified leader or co-leader).
  feed: (tag, view = "all") =>
    get(
      `${clanBase(tag)}/feed${view !== "all" ? `?view=${encodeURIComponent(view)}` : ""}`,
    ),
  race: (tag) => get(`${clanBase(tag)}/race`),
  // A leader shares the clan's year (2026-12-06): the chat line and the
  // Discord state (403 leaders_only to anyone else), then the post.
  yearShare: (tag) => get(`${clanBase(tag)}/year/share`),
  postYearToDiscord: (tag) => post(`${clanBase(tag)}/year/discord`, {}),
  run: (tag) => get(`${clanBase(tag)}/run`),
  policy: (tag) => get(`${clanBase(tag)}/policy`),
  savePolicy: (tag, values, note, expectedVersion = null) =>
    post(`${clanBase(tag)}/policy`, {
      values,
      note,
      ...(expectedVersion !== null
        ? { expected_version: expectedVersion }
        : {}),
    }),
  previewPolicy: (tag, values) =>
    post(`${clanBase(tag)}/policy/preview`, { values }),
  // Actions (2026-09-25): what waits for you, with each action's log.
  actions: (tag, refresh = false) =>
    get(`${clanBase(tag)}/actions${refresh ? "?refresh=1" : ""}`),
  // One action by its number: its own page, the address people share.
  action: (tag, number) => get(`${clanBase(tag)}/actions/${number}`),
  shareLifecycle: (tag, id, body) =>
    post(`${clanBase(tag)}/actions/${id}/share`, body),
  decideAction: (tag, id, body) =>
    post(`${clanBase(tag)}/actions/${id}/decide`, body),
  reopenAction: (tag, id, body) =>
    post(`${clanBase(tag)}/actions/${id}/reopen`, body),
  messageSent: (tag, id, part, body) =>
    post(`${clanBase(tag)}/actions/${id}/messages/${part}/sent`, body),
  // A Leader Message in the clan's voice, by the clan's own model.
  draftLeaderMessage: (
    tag,
    id,
    note,
    expectedDraftVersion = null,
    channel = null,
    pending = null,
    tone = null,
  ) =>
    post(`${clanBase(tag)}/actions/${id}/draft`, {
      note,
      ...(expectedDraftVersion
        ? { expected_draft_version: expectedDraftVersion }
        : {}),
      ...(channel ? { channel } : {}),
      // A chat draft's tone (`CHAT_TONES`), beside the note.
      ...(tone ? { tone } : {}),
      // A draft that outlasted its request, asked for again (`untilWritten`).
      ...(pending ? { pending } : {}),
    }),
  commentAction: (tag, id, text) =>
    post(`${clanBase(tag)}/actions/${id}/comments`, { text }),
  // Member exceptions (2026-11-23): the clan's list, one member's, and a
  // leader setting, changing or ending one kind. `body` is { length } (a
  // preset key) or { until }, with `visibility` and `note`.
  exceptions: (tag) => get(`${clanBase(tag)}/exceptions`),
  memberExceptions: (tag, playerTag) =>
    get(
      `${clanBase(tag)}/members/${String(playerTag).replace(/^#/, "")}/exceptions`,
    ),
  setException: (tag, playerTag, kind, body) =>
    put(
      `${clanBase(tag)}/members/${String(playerTag).replace(/^#/, "")}/exceptions/${kind}`,
      body,
    ),
  endException: (tag, playerTag, kind) =>
    del(
      `${clanBase(tag)}/members/${String(playerTag).replace(/^#/, "")}/exceptions/${kind}`,
    ),
  notes: (tag, playerTag) =>
    get(
      `${clanBase(tag)}/members/${String(playerTag).replace(/^#/, "")}/notes`,
    ),
  addNote: (tag, playerTag, text) =>
    post(
      `${clanBase(tag)}/members/${String(playerTag).replace(/^#/, "")}/notes`,
      { text },
    ),
  removeNote: (tag, noteId) => del(`${clanBase(tag)}/notes/${noteId}`),
  // One member's history in the clan, for the leaders' member page.
  memberHistory: (tag, playerTag) =>
    get(
      `${clanBase(tag)}/members/${String(playerTag).replace(/^#/, "")}/history`,
    ),
  standing: (tag) => get(`${clanBase(tag)}/standing`),
  // "You here": the member's own numbers and place in this clan.
  memberView: (tag) => get(`${clanBase(tag)}/me`),
  memberActivity: (tag, playerTag, cursor = null, to = null) => {
    const q = new URLSearchParams();
    if (cursor) q.set("cursor", cursor);
    if (to) q.set("to", to);
    return get(
      `${clanBase(tag)}/members/${String(playerTag).replace(/^#/, "")}/activity${q.size ? `?${q}` : ""}`,
    );
  },
  // The week in the clan: the latest closed week, or one by its ISO id.
  week: (tag, week) =>
    get(
      `${clanBase(tag)}/week${week ? `?week=${encodeURIComponent(week)}` : ""}`,
    ),
  season: (tag) => get(`${clanBase(tag)}/season`),
  scout: (tag, playerTag) => post(`${clanBase(tag)}/scout`, { tag: playerTag }),
  // Recruiting (2026-09-13): the pitch, the facts, the copy.
  recruit: (tag, refresh = false) =>
    get(`${clanBase(tag)}/recruit${refresh ? "?refresh=1" : ""}`),
  savePitch: (tag, values, note) =>
    post(`${clanBase(tag)}/recruit`, { values, note }),
  // The clan's own model (2026-09-25): its key, and a draft of the pitch.
  draftPitch: (tag, note, pending = null) =>
    post(`${clanBase(tag)}/recruit/draft`, {
      note,
      ...(pending ? { pending } : {}),
    }),
  model: (tag) => get(`${clanBase(tag)}/model`),
  setModelKey: (tag, key) => put(`${clanBase(tag)}/model`, { key }),
  // The clan's monthly spend cap, in dollars; null removes it.
  setSpendCap: (tag, usd) =>
    put(`${clanBase(tag)}/model`, { spend_cap_usd: usd }),
  // The key's model list, read again when the server says it is due.
  refreshModels: (tag) => post(`${clanBase(tag)}/model/refresh`, {}),
  removeModelKey: (tag) => del(`${clanBase(tag)}/model`),
  // What the clan records in Elixir: read-only, always on.
  sharing: (tag) => get(`${clanBase(tag)}/sharing`),
  // Actions in the clan's Discord (2026-10-10): the webhook, never shown.
  discord: (tag) => get(`${clanBase(tag)}/discord`),
  setDiscord: (tag, url) => put(`${clanBase(tag)}/discord`, { url }),
  removeDiscord: (tag) => del(`${clanBase(tag)}/discord`),
  // A leader's thumbs up or down on one delivered Action (2026-10-11).
  rateDiscord: (tag, body) => post(`${clanBase(tag)}/discord/rate`, body),
  // The one role a new Action mentions (2026-10-11), or null for none.
  setDiscordMention: (tag, roleId) =>
    post(`${clanBase(tag)}/discord/mention`, { role_id: roleId }),
  // The clan's activity in its own Discord channel (2026-10-10): a
  // separate webhook, the categories, the editor and its voice.
  activityDiscord: (tag) => get(`${clanBase(tag)}/activity-discord`),
  saveActivityDiscord: (tag, body) =>
    put(`${clanBase(tag)}/activity-discord`, body),
  removeActivityDiscord: (tag) => del(`${clanBase(tag)}/activity-discord`),
  // A leader's thumbs up or down on one post of the channel (2026-10-11).
  rateActivityDiscord: (tag, body) =>
    post(`${clanBase(tag)}/activity-discord/rate`, body),
  // The last few items in the clan's voice, by the clan's model, posted
  // nowhere.
  previewActivityDiscord: (tag, pending = null) =>
    post(
      `${clanBase(tag)}/activity-discord/preview`,
      pending ? { pending } : {},
    ),
  // How our messages sound (2026-10-20): the clan's one voice, for the
  // drafts and the Discord editor alike. "" or null clears it.
  voice: (tag) => get(`${clanBase(tag)}/voice`),
  setVoice: (tag, voice) => put(`${clanBase(tag)}/voice`, { voice }),
  // Social (2026-09-26): the clan map, and the switch leaders turn off.
  map: (tag) => get(`${clanBase(tag)}/map`),
  social: (tag) => get(`${clanBase(tag)}/social`),
  setSocial: (tag, enabled) => put(`${clanBase(tag)}/social`, { enabled }),
  // Away: the member's own word (2026-09-12).
  myAway: (tag) => get(`${clanBase(tag)}/me/away`),
  setAway: (tag, body) => put(`${clanBase(tag)}/me/away`, body),
  clearAway: (tag) => del(`${clanBase(tag)}/me/away`),
  // Awards (2026-09-12): the leader view, the document, grants by hand,
  // and a member's trophy case.
  awards: (tag, refresh = false) =>
    get(`${clanBase(tag)}/awards${refresh ? "?refresh=1" : ""}`),
  awardsUpdate: (tag, request_id) =>
    post(`${clanBase(tag)}/awards/update`, { request_id }),
  saveAwards: (tag, values, note) =>
    post(`${clanBase(tag)}/awards/config`, { values, note }),
  grantAward: (tag, body) => post(`${clanBase(tag)}/awards/grants`, body),
  revokeAward: (tag, seasonId, awardId, playerTag) =>
    del(
      `${clanBase(tag)}/awards/grants/${seasonId}/${awardId}/${String(playerTag).replace(/^#/, "")}`,
    ),
  memberAwards: (tag, playerTag) =>
    get(
      `${clanBase(tag)}/members/${String(playerTag).replace(/^#/, "")}/grants`,
    ),
};

/** Feedback is Elixir's one system (2026-10-08): Clan files on Elixir's
 *  own route with the shared session, area "clan". */
export const feedbackApi = {
  send: (body) => post("/api/feedback", body),
};

export const api = {
  me: (refresh = false) => get(`${API}/me${refresh ? "?refresh=1" : ""}`),
  roster: (clanTag, refresh = false) => {
    const q = new URLSearchParams();
    if (clanTag) q.set("clan", clanTag);
    if (refresh) q.set("refresh", "1");
    const qs = q.toString();
    return get(`${API}/roster${qs ? `?${qs}` : ""}`);
  },
  select: (clanTag) => post(`${API}/select`, { clan_tag: clanTag }),
  /** The clan directory: every clan with a saved policy (#768). */
  directory: () => get(`${API}/directory`),
  /** "I understand" on the notice after sign-in. */
  acknowledgeVerify: () => post(`${API}/verify-notice`, {}),
  // Where you play from: your clan maps, the player map and Near you (one
  // per person).
  myPlace: () => get(`${API}/me/place`),
  setMyPlace: (place) => put(`${API}/me/place`, place),
  clearMyPlace: () => del(`${API}/me/place`),
};
