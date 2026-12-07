import { useCallback, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../context/AuthContext';
import { keys, pathKey, fetchPath } from '../queries/keys';
import { useApiQuery } from '../queries/status';
import { requireOnline } from '../queries/edits';
import { api } from '../api';

// A trainer's My Clients screens (pages/MyClients, ClientHistory,
// ClientSessionDetail) — server: routes/trainers.js + trainerClients.js.
// Shown to every user whose role is trainer (not behind a feature flag).
//
// Loads: GET /trainers/clients ({ clients, requests }), GET
// /trainers/clients/:id ({ client, sessions }) and GET
// /trainers/clients/:id/sessions/:sid. Saved on the device like every query,
// so a trainer can look at clients offline after the first load. Clients log
// workouts on their own phones, so these refresh on focus / every minute
// rather than on the trainer's own saves (refreshOnWritesTo '/trainers').
//
// Accept / Decline / Remove need a connection (like sharing invites and
// "Request to train"): they aren't queued, and offline says "You're
// offline — try again when connected". The list updates right away; the
// api() write then reloads it (a newly accepted client appears).

export const isTrainerRole = (role) => String(role || '').trim().toLowerCase() === 'trainer';

const STALE_MS = 30 * 1000;
const REFRESH_MS = 60 * 1000;
const META = { refreshOnWritesTo: '/trainers' };
const EMPTY = [];

// Whether the signed-in user is a trainer. The role saved at sign-in, kept
// current by a quiet /auth/me check (an account made a trainer after signing
// in gets My Clients without signing out and back in).
const ME_STALE_MS = 10 * 60 * 1000;
export function useIsTrainer() {
  const { user, updateUser } = useAuth();
  const me = useQuery({
    queryKey: pathKey('/auth/me'),
    queryFn: ({ signal }) => api('/auth/me', { signal, noRetryPrompt: true }),
    enabled: !!user,
    staleTime: ME_STALE_MS,
    retry: false,
    meta: { quiet: true, refreshOnWritesTo: '/auth' },
  });
  const serverRole = me.data?.user?.role;
  useEffect(() => {
    if (user && serverRole && serverRole !== user.role) updateUser({ ...user, role: serverRole });
  }, [serverRole, user, updateUser]);
  return isTrainerRole(serverRole ?? user?.role);
}

const myClientsOptions = { staleTime: STALE_MS, refetchInterval: REFRESH_MS, meta: META };

// Full screen: shows "Showing saved data" while an old copy is up.
export function useMyClients({ enabled = true } = {}) {
  const q = useApiQuery('/trainers/clients', { enabled, ...myClientsOptions });
  return {
    clients: q.data?.clients ?? EMPTY,
    requests: q.data?.requests ?? EMPTY,
    loading: enabled && q.isPending,
    failed: q.failed,
    error: q.error,
    refetch: q.refetch,
  };
}

// Profile entry card: just the counts, from the same cached copy.
export function useMyClientsSummary({ enabled = true } = {}) {
  const q = useQuery({ queryKey: keys.myClients(), queryFn: fetchPath('/trainers/clients'), enabled, ...myClientsOptions });
  return {
    clientCount: q.data?.clients?.length ?? 0,
    requestCount: q.data?.requests?.length ?? 0,
    loaded: q.data !== undefined,
  };
}

export function useClientHistory(clientId) {
  return useApiQuery(`/trainers/clients/${clientId}`, { enabled: clientId != null, staleTime: STALE_MS, meta: META });
}

export function useClientSession(clientId, sessionId) {
  return useApiQuery(`/trainers/clients/${clientId}/sessions/${sessionId}`, {
    enabled: clientId != null && sessionId != null, staleTime: STALE_MS, meta: META,
  });
}

// Each throws (with the server's message, or the offline message) when it
// can't be done.
export function useMyClientActions() {
  const queryClient = useQueryClient();

  const patchList = useCallback((fn) => {
    queryClient.setQueryData(keys.myClients(), (old) => (old ? fn(old) : old));
  }, [queryClient]);

  const answerRequest = useCallback(async (requestId, accept) => {
    requireOnline();
    await api(`/trainers/clients/requests/${requestId}/${accept ? 'accept' : 'decline'}`, { method: 'POST', autoRetry: false });
    patchList((old) => ({ ...old, requests: (old.requests || []).filter((r) => r.id !== requestId) }));
  }, [patchList]);

  const removeClient = useCallback(async (clientId) => {
    requireOnline();
    await api(`/trainers/clients/${clientId}`, { method: 'DELETE', autoRetry: false });
    patchList((old) => ({ ...old, clients: (old.clients || []).filter((c) => String(c.id) !== String(clientId)) }));
    // Their workouts shouldn't stay saved on this phone.
    queryClient.removeQueries({ queryKey: keys.myClient(clientId) });
  }, [patchList, queryClient]);

  return { answerRequest, removeClient };
}
