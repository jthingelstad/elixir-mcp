/** Site API client: same-origin /api/*, cookie-authed, contract header on
 *  every request (the CSRF marker web-api requires on state changes).
 *  The envelope, timeout and failure accounting are the app's client, in
 *  src/client/; this file is only the app's route map. */

import { createClient } from "./client/index.ts";
import { trackEvent } from "./analytics.js";
import { liftReconcileGate, noteWrite } from "./lib/reconcile-gate.js";

const client = createClient({
  headers: { "x-elixir-client": "web" },
  // A failure that never reached the origin is the class of problem only
  // the browser can count (2026-09-12: three stalls in front of the edge,
  // ~1 min each, no trace anywhere); a slow one is counted too.
  onEvent: (event, label) => trackEvent(`web.${event}`, label),
  onSlow: (info) => console.warn("[elixir] slow request", info),
});

// A write that could earn a Stamp lifts the passport's reconcile gate, so
// the next open of Home or the passport reads it (lib/passport.js).
const request = (method, path, body) =>
  client
    .request(method, path, body)
    .then((env) => noteWrite(method, path, env));

export const api = {
  shareItem: (input) => request("POST", "/api/me/item-shares", input),
  publicSharedItem: (id) =>
    request("GET", `/api/public/shared-items/${encodeURIComponent(id)}`),
  memberPost: (id) => request("GET", `/api/me/post/${encodeURIComponent(id)}`),
  memberItem: (id, ref) =>
    request(
      "GET",
      `/api/me/timeline-items/${encodeURIComponent(id)}?${new URLSearchParams({ item_ref: JSON.stringify(ref) })}`,
    ),
  me: () => request("GET", "/api/me"),
  // `timezone` is this browser's zone: a NEW account opens on it, an
  // existing one keeps its own (Jamie, 2026-10-08). Left out when the
  // browser will not say, and the account starts at UTC.
  // `playerTag` is the signup form's optional tag, sent only when given;
  // the server normalizes it and applies it after the email is proved.
  // `turnstile` is the page's Turnstile fields (turnstile.js fieldsFor):
  // the token, left out when Cloudflare gave none, how long the send
  // waited and, with no token, why. The server logs which, and why.
  sendLoginEmail: (
    email,
    newsletterOptIn = true,
    timezone = null,
    playerTag = "",
    turnstile = null,
    // The signup form's "I am 13 or older" (#763); plain sign-in sends none.
    age13 = false,
  ) =>
    request("POST", "/api/auth", {
      email,
      newsletter_opt_in: newsletterOptIn,
      ...(timezone ? { timezone } : {}),
      ...(playerTag?.trim() ? { player_tag: playerTag.trim() } : {}),
      ...(turnstile?.token ? { turnstile_token: turnstile.token } : {}),
      ...(Number.isFinite(turnstile?.waitedMs)
        ? { turnstile_wait_ms: turnstile.waitedMs }
        : {}),
      ...(turnstile && !turnstile.token && turnstile.reason
        ? { turnstile_reason: turnstile.reason }
        : {}),
      ...(age13 === true ? { age_13: true } : {}),
    }),
  // pollId: the id this browser was given if it is the one that asked
  // for the email, which proves the link came back to the same browser.
  redeemToken: (token, pollId = null) =>
    request("POST", "/api/auth/redeem", {
      token,
      ...(pollId ? { poll_id: pollId } : {}),
    }),
  redeemCode: (email, code) =>
    request("POST", "/api/auth/code", { email, code }),
  // The cross-context handoff (0083): the screen that asked polls; the
  // screen that opened the link from elsewhere confirms.
  pollSignIn: (poll_id) => request("POST", "/api/auth/poll", { poll_id }),
  confirmHandoff: (confirm) =>
    request("POST", "/api/auth/handoff", { confirm }),
  sessions: () => request("GET", "/api/me/sessions"),
  revokeSession: (session_id) =>
    request("POST", "/api/me/sessions/revoke", { session_id }),
  revokeSessionsEverywhere: () =>
    request("POST", "/api/me/sessions/revoke", { everywhere: true }),
  dismissRefusal: (body) =>
    request("POST", "/api/me/connections/refusals/dismiss", body),
  signOut: async () => {
    const result = await request("POST", "/api/session/signout", {});
    if (result.ok) {
      liftReconcileGate();
      try {
        for (const key of Object.keys(sessionStorage))
          if (key.startsWith("clan-delivery:")) sessionStorage.removeItem(key);
      } catch {
        /* Draft storage is optional. */
      }
    }
    return result;
  },
  /** Delete your own account (2026-11-23). `confirm` is what the
   *  person typed (their main player's name or @handle); the server
   *  checks it again. On success the session is gone, so the browser's
   *  per-session state goes with it. */
  deleteMyAccount: async (confirm) => {
    const result = await request("POST", "/api/me/account/delete", {
      confirm,
    });
    if (result.ok) {
      liftReconcileGate();
      try {
        for (const key of Object.keys(sessionStorage))
          if (key.startsWith("clan-delivery:")) sessionStorage.removeItem(key);
      } catch {
        /* Draft storage is optional. */
      }
    }
    return result;
  },
  setTimezone: (timezone) => request("POST", "/api/me/timezone", { timezone }),
  /** Your @handle (2026-11-15): set it, or with null remove it. */
  setHandle: (handle) => request("POST", "/api/me/handle", { handle }),
  /** Whether a handle is free for you; with none, a suggestion. */
  checkHandle: (handle) =>
    request(
      "GET",
      `/api/me/handle-check${handle ? `?handle=${encodeURIComponent(handle)}` : ""}`,
    ),
  /** Find's account search: accounts whose @handle starts with `q`. */
  searchAccounts: (q) =>
    request("GET", `/api/accounts?q=${encodeURIComponent(q)}`),
  /** The profile image (2026-11-14): a catalog card id, or null for
   *  initials. */
  setAvatar: (card_id) => request("POST", "/api/me/avatar", { card_id }),
  /** Disconnect the Discord linked to this account (#531). */
  unlinkDiscord: () => request("POST", "/api/me/discord/unlink", {}),
  /** Web push (2026-11-16): whether it is offered, its public key, this
   *  account's devices and each kind's switch. */
  push: () => request("GET", "/api/me/push"),
  addPushDevice: (subscription, label) =>
    request("POST", "/api/me/push/subscriptions", { subscription, label }),
  removePushDevice: (id) =>
    request("DELETE", `/api/me/push/subscriptions/${encodeURIComponent(id)}`),
  pushOff: (endpoint) => request("POST", "/api/me/push/off", { endpoint }),
  /** Whether this browser's endpoint is this account's device: a yes or
   *  no, never an endpoint back. Another account's row is dropped. */
  pushThisDevice: (endpoint) =>
    request("POST", "/api/me/push/this-device", { endpoint }),
  setPushKind: (kind, enabled) =>
    request("PUT", "/api/me/push/kinds", { kind, enabled }),
  emailPrefs: () => request("GET", "/api/me/email"),
  setEmailPref: (kind, enabled) =>
    request("PUT", "/api/me/email", { kind, enabled }),
  /** The digests' clan news on or off, for all three (the clan
   *  report's stored row, which they read). */
  setDigestClanPart: (on) => request("PUT", "/api/me/email", { clan_part: on }),
  myEmailSends: () => request("GET", "/api/me/email/sends"),
  emailRecord: (send_id) =>
    request("GET", `/api/me/email/sends/${encodeURIComponent(send_id)}`),
  addClaim: (player_tag) => request("POST", "/api/claims", { player_tag }),
  claimAction: (body) => request("POST", "/api/claims", body),
  /** What following this tag would cost, before the tap (#760): free when
   *  Elixir already records the player, else one of the pool's slots. */
  followCost: (player_tag) =>
    request(
      "GET",
      `/api/me/follow-cost?player_tag=${encodeURIComponent(player_tag)}`,
    ),
  usage: () => request("GET", "/api/me/usage"),
  // The app's own tool calls (2026-11-14): the Record tab, Find and the
  // search sheet; the server answers only the tools those make.
  tool: (tool, args) => request("POST", "/api/me/tool", { tool, args }),
  // Stats' door (2026-11-12): the same tools, for your own players and the
  // players you follow only; anyone else is refused before a tool runs.
  stats: (tool, args) => request("POST", "/api/me/stats", { tool, args }),
  // A private nickname is a WRITE through the tool bridge. The bridge
  // answers 200 with is_error for a tool's own refusal, so that is
  // turned into the failed envelope every other write returns, and
  // useWrite reads it as one.
  setNickname: async (player_tag, nickname) => {
    const r = await request("POST", "/api/me/tool", {
      tool: "elixir_nickname",
      args: { player_tag, nickname },
    });
    if (!r.ok || !r.data?.is_error) return r;
    const err = r.data.body?.error ?? {};
    return {
      ok: false,
      status: 422,
      data: {
        error: err.code ?? "refused",
        message: err.message ?? "The nickname was not saved.",
      },
    };
  },
  myFeedback: () => request("GET", "/api/me/feedback"),
  feedbackItem: (id) =>
    request("GET", `/api/me/feedback/${encodeURIComponent(id)}`),
  // One record for every page (0204): { message, category, area, refs,
  // context, follows_id }. request_id and send_id still ride as refs.
  sendFeedback: (body) => request("POST", "/api/feedback", body),
  adminFeedback: (q = {}) => {
    const params = new URLSearchParams(
      Object.entries(q).filter(
        ([, v]) => v !== undefined && v !== null && v !== "",
      ),
    ).toString();
    return request("GET", `/api/admin/feedback${params ? `?${params}` : ""}`);
  },
  adminFeedbackItem: (id) =>
    request("GET", `/api/admin/feedback/${encodeURIComponent(id)}`),
  adminCall: (request_id) =>
    request("GET", `/api/admin/calls/${encodeURIComponent(request_id)}`),
  adminEmailSends: () => request("GET", "/api/admin/email/sends"),
  adminCards: () => request("GET", "/api/admin/cards"),
  adminEmail: (send_id) =>
    request("GET", `/api/admin/email/sends/${encodeURIComponent(send_id)}`),
  adminConnections: () => request("GET", "/api/admin/connections"),
  adminRevokeConnection: (family_id) =>
    request("POST", "/api/admin/connections/revoke", { family_id }),
  adminServiceTokens: () => request("GET", "/api/admin/service-tokens"),
  adminServiceTokenAction: (body) =>
    request("POST", "/api/admin/service-tokens", body),
  // An answer: status, words, what shipped; `expected` is the status as
  // the page read it, so two answers cannot cross (409).
  answerFeedback: (body) => request("POST", "/api/admin/feedback", body),
  activity: () => request("GET", "/api/me/activity"),
  connections: () => request("GET", "/api/me/connections"),
  // Home's head, what the page paints from; each slow panel reads for itself.
  home: () => request("GET", "/api/me/home"),
  // `rebuild`: the card was served from its stored copy past fresh; build
  // it again (home_clan_card, #649).
  homeClan: (rebuild = false) =>
    request(
      "GET",
      rebuild ? "/api/me/home/clan?rebuild=1" : "/api/me/home/clan",
    ),
  // Home's feed: the timeline without your account's own lines (the bell's).
  // Thirty items a page; `cursor` reads on in the same week (G1).
  // `mode` (2026-11-17) is the mode filter, one of the four, or none for
  // All modes; a next page names the mode its cursor was cut in.
  homeFeed: (cursor, mode = null, questionsOnly = false) => {
    const q = new URLSearchParams({
      ...(mode ? { mode } : {}),
      ...(questionsOnly ? { questions: "1" } : {}),
      ...(cursor ? { cursor } : {}),
    }).toString();
    return request("GET", q ? `/api/me/home/feed?${q}` : "/api/me/home/feed");
  },
  // Home's "N new" pill: how many items the feed holds newer than `since`,
  // the newest the feed shows: the stories that moved since and the live
  // posts, never a build (2026-11-28).
  homeFeedNew: (since, questionsOnly = false) =>
    request(
      "GET",
      `/api/me/home/feed/new?${new URLSearchParams({ since, ...(questionsOnly ? { questions: "1" } : {}) })}`,
    ),
  // One of Home's items' evidence, from the week the feed showed it in.
  homeFeedEvidence: (params) =>
    request("GET", `/api/me/home/feed?${new URLSearchParams(params)}`),
  homeNeeds: () => request("GET", "/api/me/home/needs"),
  /** Your circle this week (2026-11-16): your close friends' week, or
   *  players to mark while none is. */
  homeCircle: () => request("GET", "/api/me/home/circle"),
  /** Mark or unmark a friend you follow as a close friend: private to you. */
  setClose: (player_tag, close) =>
    request("POST", "/api/claims", {
      action: close ? "close_on" : "close_off",
      player_tag,
    }),
  // The bell (2026-11-12): reactions to your items, new followers and your
  // feedback's answers; opening it moves your seen marker. Yours alone.
  bell: () => request("GET", "/api/me/bell"),
  bellSeen: () => request("PUT", "/api/me/bell/seen"),
  // Mark all read (2026-11-26): the marker, answers and conversations.
  bellReadAll: () => request("PUT", "/api/me/bell/read-all"),
  conversations: (before = null) =>
    request(
      "GET",
      `/api/me/conversations${before ? `?${new URLSearchParams({ before })}` : ""}`,
    ),
  // Your own battles read now (2026-11-14): the ask, and whether it landed.
  ownRefresh: () => request("POST", "/api/me/refresh"),
  ownRefreshStatus: () => request("GET", "/api/me/refresh"),
  // A player page's button (2026-11-23): `tap` also reads the profile and
  // answers a `since` marker; the follow-up read with it says what moved.
  refreshPlayer: (tag, { tap = false } = {}) =>
    request("POST", "/api/me/refresh", {
      player_tag: tag,
      ...(tap ? { tap: true } : {}),
    }),
  refreshPlayerStatus: (tag, since = null) =>
    request(
      "GET",
      `/api/me/refresh?${new URLSearchParams({
        player_tag: tag,
        ...(since ? { since } : {}),
      })}`,
    ),
  homeWeek: (mode) =>
    request(
      "GET",
      mode
        ? `/api/me/home/week?mode=${encodeURIComponent(mode)}`
        : "/api/me/home/week",
    ),
  /** Your own passport (#1015): its Stamps, plus your steps and exact
   *  progress, which only you see. */
  myPassport: () => request("GET", "/api/me/passport"),
  /** Anyone's passport by its id: earned Stamps and their days only. */
  passport: (id) => request("GET", `/api/passports/${encodeURIComponent(id)}`),
  /** One pass of your passport's reconciliation: Stamps a write could not
   *  grant at the time. Answers your passport plus `granted` and `more`. */
  reconcilePassport: () => request("POST", "/api/me/passport/reconcile", {}),
  /** The profile list's map step answered Not now: done, no Stamp. */
  passportMapNotNow: () =>
    request("POST", "/api/me/passport/map", { choice: "not_now" }),
  /** The profile list put away, for an account that finished the older
   *  welcome list. */
  dismissProfileList: () => request("POST", "/api/me/passport/dismiss", {}),
  /** An account's page (2026-11-15), by its page id: the players it
   *  claims or verified, its badges, place, Stamps and timeline. */
  accountPage: (id) =>
    request("GET", `/api/accounts/${encodeURIComponent(id)}`),
  /** Follow an account: its news (a verified player, a Stamp, a place)
   *  joins your feed. Free: it takes no follow slot. */
  followAccount: (id) => request("POST", "/api/me/account-follows", { id }),
  unfollowAccount: (id) =>
    request("DELETE", `/api/me/account-follows/${encodeURIComponent(id)}`),
  /** A player's page (#764): their record, follows, followers and badges. */
  playerPage: (tag) =>
    request("GET", `/api/player?tag=${encodeURIComponent(tag)}`),
  /** A player's recap of a year (0323): the stored facts, with the
   *  names and art of the cards and badges they name. 404 when none. */
  yearRecap: (tag, year) =>
    request(
      "GET",
      `/api/player/year?${new URLSearchParams({ tag, year: String(year) })}`,
    ),
  /** A clan's recap of a year (2026-12-06): the stored facts, current
   *  members by game name, and the reader's own part when they are in
   *  it. 404 when none. */
  clanYearRecap: (tag, year) =>
    request(
      "GET",
      `/api/clan/year?${new URLSearchParams({ tag, year: String(year) })}`,
    ),
  playerPair: (params) =>
    request(
      "GET",
      `/api/me/player-pair?${new URLSearchParams(Object.entries(params).filter(([, value]) => value != null))}`,
    ),
  /** A sitting's games on a player's page (View games): `tag` and the
   *  evidence params Home's timeline read takes. */
  playerEvidence: (params) =>
    request("GET", `/api/player/evidence?${new URLSearchParams(params)}`),
  /** One sitting's own page (2026-11-16): `tag`, `id`, `at` (its start),
   *  and `offset` with `expected_evidence_version` for its older games. */
  playerSession: (params) =>
    request("GET", `/api/player/session?${new URLSearchParams(params)}`),
  /** What following several players costs, before the tap: `player_tags`
   *  (a Follow me link's) or `clan_tag` (everyone in it now). */
  followPlan: ({ player_tags = null, clan_tag = null }) =>
    request(
      "GET",
      clan_tag
        ? `/api/me/follow-plan?clan_tag=${encodeURIComponent(clan_tag)}`
        : `/api/me/follow-plan?player_tags=${encodeURIComponent(player_tags.join(","))}`,
    ),
  /** Follow every one of them, in one confirmed act; refused whole at the
   *  limit. */
  followAll: (body) => request("POST", "/api/me/follow-all", body),
  /** Your follow slots, player by player: what uses a slot because of you
   *  and what is recorded anyway, as the Follow dialogs count them. */
  followSlots: () => request("GET", "/api/me/follow-slots"),
  firstAnswer: (playerTag) =>
    request(
      "GET",
      `/api/me/first-answer${playerTag ? `?player_tag=${encodeURIComponent(playerTag)}` : ""}`,
    ),
  revokeConnection: (family_id) =>
    request("POST", "/api/me/connections/revoke", { family_id }),
  setConnectionScope: (family_id, scope) =>
    request("POST", "/api/me/connections/scope", { family_id, scope }),
  adminUsage: () => request("GET", "/api/admin/usage"),
  // The Discord quality ledger (2026-10-11): a window's numbers, and one
  // clan's or one timeline's posts whole.
  adminDiscord: (days) => request("GET", `/api/admin/discord?days=${days}`),
  adminDiscordDetail: (key, feature) =>
    request(
      "GET",
      `/api/admin/discord/${encodeURIComponent(key)}${feature ? `?feature=${encodeURIComponent(feature)}` : ""}`,
    ),
  adminGateways: () => request("GET", "/api/admin/gateways"),
  adminGatewayAction: (gateway_id, action) =>
    request("POST", "/api/admin/gateways", { gateway_id, action }),
  myGateways: () => request("GET", "/api/me/gateways"),
  raiseGateway: (name, card) =>
    request("POST", "/api/gateways", { name, card }),
  gatewayCards: () => request("GET", "/api/gateways/cards"),
  pickGatewayCard: (id, card) =>
    request("POST", "/api/me/gateway-card", { id, card }),
  adminAccounts: () => request("GET", "/api/admin/accounts"),
  adminEfficiency: () => request("GET", "/api/admin/efficiency"),
  adminClearHandle: (account_id) =>
    request("POST", "/api/admin/accounts/handle-clear", { account_id }),
  /** Delete an account from Admin (2026-11-23): a dry run unless
   *  dry_run is false. */
  adminRemoveAccount: (account_id, dry_run = true) =>
    request("POST", "/api/admin/accounts/remove", { account_id, dry_run }),
  adminSetRole: (account_id, role) =>
    request("POST", "/api/admin/accounts", { account_id, role }),
  myClans: () => request("GET", "/api/me/clans"),
  verifyList: () => request("GET", "/api/me/verify"),
  verifyStart: (player_tag) =>
    request("POST", "/api/me/verify", { player_tag }),
  verifyStatus: (id) =>
    request("GET", `/api/me/verify/${encodeURIComponent(id)}`),
  publicStatus: () => request("GET", "/api/public/status"),
  publicCards: () => request("GET", "/api/public/cards"),
  memberBattle: (ref) =>
    request("GET", `/api/me/battles/${encodeURIComponent(ref)}`),
  myRequests: () => request("GET", "/api/me/requests"),
  callRecord: (request_id) =>
    request("GET", `/api/me/activity/calls/${encodeURIComponent(request_id)}`),
  // Your cheer on a timeline item (#765): one of six, or null to take it
  // back. The item's subject tags let the server find it in your feed.
  cheer: ({ item_id, cheer, subjects, item }) =>
    request("PUT", "/api/me/cheers", { item_id, cheer, subjects, item }),
  // Which of a player page's or a battle page's items take your cheers.
  pageCheers: ({ player = null, battle = null }) =>
    request(
      "GET",
      player
        ? `/api/me/cheers?player=${encodeURIComponent(player)}`
        : `/api/me/cheers?battle=${encodeURIComponent(battle)}`,
    ),
  // Comments (2026-11-16): one item's, by its id and the subject tags the
  // server rebuilds to find it in your feed; a post goes through the
  // check first. Every one answers 404 comments_off while comments are
  // off.
  comments: ({ item_id, subjects, item, before = null, around = null }) =>
    request(
      "GET",
      `/api/me/comments?${new URLSearchParams({
        item: item_id,
        ...(item ? { item_ref: JSON.stringify(item) } : {}),
        ...(before ? { before } : {}),
        ...(around ? { around } : {}),
        subjects: (subjects ?? []).join(","),
      })}`,
    ),
  postComment: ({ item_id, subjects, text, item }) =>
    request("POST", "/api/me/comments", { item_id, subjects, text, item }),
  deleteComment: (id, target) =>
    request("DELETE", `/api/me/comments/${encodeURIComponent(id)}`, target),
  reportComment: (id, reason, subjects = [], item) =>
    request("POST", "/api/me/comment-reports", { id, reason, subjects, item }),
  commentSetting: () => request("GET", "/api/me/comment-setting"),
  setCommentSetting: (who) =>
    request("PUT", "/api/me/comment-setting", { who }),
  // Blocks: by an account's page id, a player (its verified owner) or a
  // comment (its author). Silent both ways.
  blocks: () => request("GET", "/api/me/blocks"),
  block: (target) => request("POST", "/api/me/blocks", target),
  unblock: (accountId) =>
    request("DELETE", `/api/me/blocks/${encodeURIComponent(accountId)}`),
  // Posts (2026-11-17): a person's own short posts. A post about nothing
  // in the record answers 404 posts_off while posts are off; a post about a battle (what was a
  // highlight, 0292) works either way.
  trial: (id, battleId) =>
    request(
      "GET",
      `/api/me/posts?${new URLSearchParams({ tried: id, ...(battleId ? { match: battleId } : {}) })}`,
    ),
  posts: ({ player, account, mine }) =>
    request(
      "GET",
      `/api/me/posts?${new URLSearchParams(
        player ? { player } : account ? { account } : { mine: mine ? "1" : "" },
      )}`,
    ),
  writePost: ({ text, question, deck_link, cards, moment }) =>
    request("POST", "/api/me/posts", {
      text,
      question,
      deck_link,
      cards,
      moment,
    }),
  // The battle page's panel: your posts about this battle and the
  // verified players you may post it as.
  postsOnBattle: (battle) =>
    request("GET", `/api/me/posts?battle=${encodeURIComponent(battle)}`),
  writeBattlePost: ({ battle, player_tag, text }) =>
    request("POST", "/api/me/posts", { battle, player_tag, text }),
  setQuestionAnswered: (id, answered) =>
    request("PUT", `/api/me/posts/${id}`, { answered }),
  editPost: (id, text) =>
    request("PUT", `/api/me/posts/${encodeURIComponent(id)}`, { text }),
  // A post about a battle gets its public link, /h/<id>.
  // A shared post about a battle in its player's clan's Discord, once
  // (#767).
  postToClanDiscord: (id) => request("POST", "/api/me/post-discord", { id }),
  deletePost: (id) =>
    request("DELETE", `/api/me/posts/${encodeURIComponent(id)}`),
  reportPost: (id, reason) =>
    request("POST", "/api/me/post-reports", { id, reason }),
  adminRemovePost: (id) => request("POST", "/api/admin/posts/remove", { id }),
  adminDismissPost: (id) => request("POST", "/api/admin/posts/dismiss", { id }),
  // Admin's comment queue.
  adminComments: () => request("GET", "/api/admin/comments"),
  adminRemoveComment: (id) =>
    request("POST", "/api/admin/comments/remove", { id }),
  adminDismissComment: (id) =>
    request("POST", "/api/admin/comments/dismiss", { id }),
  adminSuspendCommenting: (account_id, days) =>
    request("POST", "/api/admin/comment-suspensions", { account_id, days }),
  // People to follow ("suggested"), Find's From your battles ("battles")
  // and Your clan ("clan").
  people: (which) => request("GET", `/api/me/people/${which}`),
  onboardingPeople: () => request("GET", "/api/me/people/onboarding"),
  requestOnboardingPeople: () =>
    request("POST", "/api/me/people/onboarding", {}),
  // The player map (#768): everyone who has set a place, at that place.
  playerMap: () => request("GET", "/api/me/player-map"),
  // Home's suggested follows' "Not now": off Home's top for 30 days.
  followedMoment: (tags) =>
    request(
      "GET",
      `/api/me/people/followed-moment?${new URLSearchParams({ players: tags.join(",") })}`,
    ),
  hideStarter: () => request("POST", "/api/me/people/starter/hide", {}),
  // Your timeline's private RSS link (#765): whether it is on; making or
  // resetting it answers the link, the one time it is shown; off ends it.
  rssLink: () => request("GET", "/api/me/rss"),
  resetRssLink: () => request("POST", "/api/me/rss"),
  rssLinkOff: () => request("DELETE", "/api/me/rss"),
  // The app's own place in the timeline (2026-10-20): the window end
  // the page showed. Never the MCP read pointer.
  markTimelineSeen: (to) => request("POST", "/api/me/timeline/seen", { to }),
  // The timeline cross-posted to Discord: { enabled, webhook (shortened),
  // ... }; saving takes { url?, enabled }.
  timelineDiscord: () => request("GET", "/api/me/timeline/discord"),
  saveTimelineDiscord: (body) =>
    request("PUT", "/api/me/timeline/discord", body),
  // A thumbs up or down on one cross-posted line: { ledger_id, rating,
  // note? }, filed as feedback (2026-10-11).
  rateTimelineDiscord: (body) =>
    request("POST", "/api/me/timeline/discord/rate", body),
  // A POST: claiming spends a one-time credential, so it must not be
  // reachable by a link scanner, a prefetch, or a cross-site top-level
  // navigation (#31).
  gatewayEnv: (id) => request("POST", "/api/me/gateway-env", { id }),
  // The operator stages a fresh token for their own collector (#540); it
  // replaces the one the machine holds.
  gatewayToken: (id) => request("POST", "/api/me/gateway-token", { id }),
  gatewayDetail: (id) =>
    request("GET", `/api/me/gateway-detail?id=${encodeURIComponent(id)}`),
  myClanAction: (body) => request("POST", "/api/me/clans", body),
  setRelationship: (player_tag, relationship) =>
    request("POST", "/api/claims", {
      action: "relationship",
      player_tag,
      relationship,
    }),
};
