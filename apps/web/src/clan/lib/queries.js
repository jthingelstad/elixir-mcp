/**
 * Clan's queries: one place for keys and one hook per read.
 *
 * All private Clan reads start under ["me", "clan"], distinct from the
 * root account envelope at ["me"]. Invalidating the shared session reaches
 * every private Clan view; a clan's record reads add "record" and its tag.
 *
 * Most of this app's reads gate on status - 401 is the session gone,
 * 403 is the role refusing - so they keep the ENVELOPE (answered()) and
 * useGated() turns it into the { loading, signedOut, forbidden, error,
 * data } shape the views were written against. `load(true)` is the
 * server-side refresh (?refresh=1: the Lambda re-reads Elixir) and
 * writes the answer into the cache; `load()` is a plain refetch.
 */
import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  answered,
  transportFailed,
  unwrap,
  sessionGeneration,
} from "../../client/index.ts";
import { api, manageApi } from "../api.js";

export const keys = {
  me: ["me", "clan"],
  away: (tag) => ["me", "clan", "away", tag],
  place: ["me", "clan", "place"],
  directory: ["me", "clan", "directory"],
  clan: (tag) => ["me", "clan", "record", tag],
  roster: (tag) => ["me", "clan", "record", tag, "roster"],
  manage: (tag) => ["me", "clan", "record", tag, "manage"],
  yearShare: (tag) => ["me", "clan", "record", tag, "year-share"],
  history: (tag) => ["me", "clan", "record", tag, "history"],
  feed: (tag, view = "all") => [
    "me",
    "clan",
    "record",
    tag,
    "feed",
    ...(view !== "all" ? [view] : []),
  ],
  race: (tag) => ["me", "clan", "record", tag, "race"],
  run: (tag) => ["me", "clan", "record", tag, "run"],
  policy: (tag) => ["me", "clan", "record", tag, "policy"],
  awards: (tag) => ["me", "clan", "record", tag, "awards"],
  recruit: (tag) => ["me", "clan", "record", tag, "recruit"],
  model: (tag) => ["me", "clan", "record", tag, "model"],
  sharing: (tag) => ["me", "clan", "record", tag, "sharing"],
  map: (tag) => ["me", "clan", "record", tag, "map"],
  social: (tag) => ["me", "clan", "record", tag, "social"],
  discord: (tag) => ["me", "clan", "record", tag, "discord"],
  activityDiscord: (tag) => ["me", "clan", "record", tag, "activity-discord"],
  voice: (tag) => ["me", "clan", "record", tag, "voice"],
  standing: (tag) => ["me", "clan", "record", tag, "standing"],
  actions: (tag) => ["me", "clan", "record", tag, "actions"],
  action: (tag, number) => ["me", "clan", "record", tag, "actions", number],
  memberView: (tag) => ["me", "clan", "record", tag, "me"],
  memberActivity: (tag, player, cursor, to) => [
    "me",
    "clan",
    "record",
    tag,
    "member",
    player,
    "activity",
    cursor,
    to,
  ],
  week: (tag, week) => ["me", "clan", "record", tag, "week", week ?? "latest"],
  season: (tag) => ["me", "clan", "record", tag, "season"],
  exceptions: (tag) => ["me", "clan", "record", tag, "exceptions"],
  memberExceptions: (tag, player) => [
    "me",
    "clan",
    "record",
    tag,
    "member",
    player,
    "exceptions",
  ],
  memberNotes: (tag, player) => [
    "me",
    "clan",
    "record",
    tag,
    "member",
    player,
    "notes",
  ],
  memberHistory: (tag, player) => [
    "me",
    "clan",
    "record",
    tag,
    "member",
    player,
    "history",
  ],
  memberAwards: (tag, player) => [
    "me",
    "clan",
    "record",
    tag,
    "member",
    player,
    "awards",
  ],
};

const payload = (call) => () => call().then(unwrap);

/** The session envelope: 401 is "signed out", and the view reads it. */
export const useMeQuery = (enabled = true) =>
  useQuery({ queryKey: keys.me, queryFn: answered(() => api.me()), enabled });

function gate(env) {
  if (env.status === 401) return { signedOut: true };
  if (env.status === 403) return { forbidden: env.data?.error ?? true };
  if (!env.ok) return { error: env.data?.error ?? env.error ?? "failed" };
  return { data: env.data };
}

/** A gated read with a server-side refresh. `read(refresh)` is the
 *  api call; `state` is the shape the views read; `load(true)` asks the
 *  Lambda to re-read Elixir and puts the answer in the cache. */
function useGated(queryKey, read, { enabled = true, refetchInterval } = {}) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey,
    queryFn: answered(() => read(false)),
    enabled,
    refetchInterval,
  });
  const [refreshing, setRefreshing] = useState(false);
  const keyId = JSON.stringify(queryKey);
  const { refetch } = query;
  const load = useCallback(
    async (refresh = false) => {
      if (!refresh) return refetch();
      setRefreshing(true);
      const generation = sessionGeneration(queryClient);
      const r = await read(true);
      if (generation === sessionGeneration(queryClient) && !transportFailed(r))
        queryClient.setQueryData(JSON.parse(keyId), r);
      setRefreshing(false);
      return r;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read is keyed by keyId
    [keyId, refetch, queryClient],
  );
  const env = query.data;
  // A read that fails after a good answer keeps the good answer: a refetch
  // that Elixir was too slow for never blanks a panel that had drawn. With
  // no good answer, `failed` is the ApiError, for words that name the cause.
  const lost = query.isError && !env?.ok;
  const state = {
    loading: query.isFetching || refreshing,
    ...(lost ? { error: query.error.message, failed: query.error } : {}),
    ...(env ? gate(env) : {}),
  };
  return { state, load, updatedAt: query.dataUpdatedAt, query };
}

/** The clan directory (#768): any signed-in person, a clan or none. */
export const useDirectory = (enabled = true) =>
  useGated(keys.directory, () => api.directory(), { enabled });

export const useRoster = (tag) =>
  useGated(keys.roster(tag), (refresh) => api.roster(tag, refresh));

/** One member's history in the clan: the leaders' member page. */
export const useMemberHistory = (tag, player, enabled = true) =>
  useGated(
    keys.memberHistory(tag, player),
    () => manageApi.memberHistory(tag, player),
    { enabled },
  );

/** A leader's share of the clan's year (2026-12-06): the chat line and
 *  whether the Discord button shows. Asked only for a leader. */
export const useClanYearShare = (tag, enabled = true) =>
  useQuery({
    queryKey: keys.yearShare(tag),
    queryFn: answered(() => manageApi.yearShare(tag)),
    enabled: Boolean(tag) && enabled,
    staleTime: 60_000,
  });

export const useManage = (tag, enabled = true) =>
  useGated(keys.manage(tag), (refresh) => manageApi.manage(tag, refresh), {
    enabled,
  });

export const useAwards = (tag) =>
  useGated(keys.awards(tag), (refresh) => manageApi.awards(tag, refresh));

/** A pending live read asks again after Elixir's retry_after_s. */
export const useRecruit = (tag) =>
  useGated(keys.recruit(tag), (refresh) => manageApi.recruit(tag, refresh), {
    refetchInterval: (q) => {
      const s = q.state.data?.data?.pending?.retry_after_s;
      return s ? Math.min(60, s) * 1000 : false;
    },
  });

/** The clan's own model: its key (never the key itself) and its uses. */
export const useModel = (tag) =>
  useGated(keys.model(tag), () => manageApi.model(tag));

/** Actions in the clan's Discord: whether a webhook is connected, and by
 *  whom (never the webhook itself). */
export const useDiscord = (tag) =>
  useGated(keys.discord(tag), () => manageApi.discord(tag));

/** The clan's activity in its own Discord channel: the connection (never
 *  the webhook), the policy's word on each category, the clan's key. */
export const useActivityDiscord = (tag) =>
  useGated(keys.activityDiscord(tag), () => manageApi.activityDiscord(tag));

/** How our messages sound: the clan's one voice, for its leaders. */
export const useVoice = (tag) =>
  useGated(keys.voice(tag), () => manageApi.voice(tag));

/** What the clan records in Elixir, and who sees it there (read-only). */
export const useSharing = (tag) =>
  useGated(keys.sharing(tag), () => manageApi.sharing(tag));

/** Social (2026-09-26): the clan map, the clan's switch, your place. */
export const useClanMap = (tag) =>
  useGated(keys.map(tag), () => manageApi.map(tag));
export const useSocial = (tag) =>
  useGated(keys.social(tag), () => manageApi.social(tag));
/** Your place, gated: 403 `unverified` is a person with no verified
 *  player, which Settings' Location says in words (2026-11-12). */
export const useMyPlace = (enabled = true) =>
  useGated(keys.place, () => api.myPlace(), { enabled });

/** The Feed's timeline: the clan's items, its members' moments and
 *  posts, newest first, as this reader reads them. */
export const useFeed = (tag, view = "all") =>
  useGated(keys.feed(tag, view), () => manageApi.feed(tag, view));

/** The race now (the clan card's chip, the Feed's bar): weekly facts,
 *  `{race: null}` between races or before any is recorded. */
export const useRace = (tag, enabled = true) =>
  useGated(keys.race(tag), () => manageApi.race(tag), { enabled });

/** Whether the server lets this person into Run: 403 is its refusal. */
export const useRunGate = (tag, enabled = true) =>
  useGated(keys.run(tag), () => manageApi.run(tag), { enabled });

export const useHistory = (tag) =>
  useQuery({
    queryKey: keys.history(tag),
    queryFn: payload(() => manageApi.history(tag)),
  });

export const usePolicy = (tag) =>
  useQuery({
    queryKey: keys.policy(tag),
    queryFn: payload(() => manageApi.policy(tag)),
  });

export const useStanding = (tag) =>
  useQuery({
    queryKey: keys.standing(tag),
    queryFn: answered(() => manageApi.standing(tag)),
  });

export const useMemberView = (tag) =>
  useGated(keys.memberView(tag), () => manageApi.memberView(tag));

export const useMemberActivity = (tag, player, cursor = null, to = null) =>
  useGated(keys.memberActivity(tag, player, cursor, to), () =>
    manageApi.memberActivity(tag, player, cursor, to),
  );

export const useWeek = (tag, week, options) =>
  useGated(keys.week(tag, week), () => manageApi.week(tag, week), options);

export const useSeason = (tag) =>
  useGated(keys.season(tag), () => manageApi.season(tag));

export const useActions = (tag) =>
  useGated(keys.actions(tag), (refresh) => manageApi.actions(tag, refresh));

/** One action by its number; under the list's key, so a change to the
 *  list refetches it too. */
export const useAction = (tag, number) =>
  useGated(keys.action(tag, number), () => manageApi.action(tag, number));

export const useMyAway = (tag) =>
  useQuery({
    queryKey: keys.away(tag),
    queryFn: payload(() => manageApi.myAway(tag)),
    enabled: Boolean(tag),
  });

/** The clan's running exceptions: all of them for its leaders, the
 *  clan-visible ones (kind and end date only) for everyone else. */
export const useExceptions = (tag, enabled = true) =>
  useGated(keys.exceptions(tag), () => manageApi.exceptions(tag), {
    enabled: Boolean(tag) && enabled,
  });

/** One member's exceptions, running and past, as this reader may see them. */
export const useMemberExceptions = (tag, player, enabled = true) =>
  useQuery({
    queryKey: keys.memberExceptions(tag, player),
    queryFn: payload(() => manageApi.memberExceptions(tag, player)),
    enabled: Boolean(tag && player) && enabled,
  });

export const useMemberNotes = (tag, player) =>
  useQuery({
    queryKey: keys.memberNotes(tag, player),
    queryFn: async () => {
      const r = await manageApi.notes(tag, player);
      return r.ok ? r.data.notes : [];
    },
  });

export const useMemberAwards = (tag, player) =>
  useQuery({
    queryKey: keys.memberAwards(tag, player),
    queryFn: async () => {
      const r = await manageApi.memberAwards(tag, player);
      return r.ok ? r.data.grants : [];
    },
  });

/** `invalidate(keys.clan(tag))` after a decision: every read of that
 *  clan refetches. No key is the session and everything the reader's. */
export function useInvalidate() {
  const queryClient = useQueryClient();
  return (queryKey = keys.me, options = {}) =>
    queryClient.invalidateQueries({ queryKey, ...options });
}
