import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { keys, fetchPath } from '../queries/keys';
import { requireOnline } from '../queries/edits';
import { api } from '../api';

// "Request to train" (server/trainerRequests.js). GET /trainers/requests says
// where the signed-in user stands with each trainer: 'client' (already their
// trainer), 'pending' (asked, waiting) or 'declined'; no entry = never asked
// (or withdrew). Trainers answer on the web dashboard, so the status is
// re-checked every 30 seconds while a screen shows it.
//
// Sending and withdrawing need a connection (like sharing invites): they're
// not queued, and offline says "You're offline — try again when connected".
// Either change goes through api(), whose write refresh reloads this query
// (refreshOnWritesTo '/trainers'); the cache is also updated right away so
// the button changes without waiting.
const STALE_MS = 30 * 1000;
const requestsQuery = {
  queryKey: keys.trainerRequests(),
  queryFn: fetchPath('/trainers/requests'),
  staleTime: STALE_MS,
  refetchInterval: STALE_MS,
  meta: { refreshOnWritesTo: '/trainers' },
};
const EMPTY = {};

function toMap(data) {
  if (!Array.isArray(data)) return EMPTY;
  const map = {};
  for (const r of data) if (r && r.trainerId != null) map[String(r.trainerId)] = r.status;
  return map;
}

export function useTrainerRequests() {
  const queryClient = useQueryClient();
  const result = useQuery(requestsQuery);

  const setStatus = useCallback((trainerId, status) => {
    queryClient.setQueryData(keys.trainerRequests(), (old) => {
      const rest = (Array.isArray(old) ? old : []).filter((r) => String(r.trainerId) !== String(trainerId));
      return status ? [...rest, { trainerId: Number(trainerId), status }] : rest;
    });
  }, [queryClient]);

  // Throws (with the server's message) when it can't be sent.
  const requestTrainer = useCallback(async (trainerId, message = '') => {
    requireOnline();
    await api(`/trainers/${trainerId}/request`, {
      method: 'POST',
      body: JSON.stringify(message ? { message } : {}),
      autoRetry: false,
    });
    setStatus(trainerId, 'pending');
  }, [setStatus]);

  const cancelRequest = useCallback(async (trainerId) => {
    requireOnline();
    await api(`/trainers/${trainerId}/request`, { method: 'DELETE', autoRetry: false });
    setStatus(trainerId, null);
  }, [setStatus]);

  return {
    // { [trainerUserId]: 'client' | 'pending' | 'declined' }
    statuses: toMap(result.data),
    loading: result.isPending,
    requestTrainer,
    cancelRequest,
  };
}
