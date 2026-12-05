import { useQuery } from '@tanstack/react-query';
import { keys, fetchPath } from '../queries/keys';

// Trainer Central directory (GET /trainers): approved trainers and their
// public profiles, from the database. Profiles are edited on the admin
// dashboard (/admin/trainers), never from the app, so app saves don't need to
// reload it (refreshOnWritesTo) and screens share one copy for 5 minutes. Like
// every query it's saved on the device and shown offline.
const TRAINERS_STALE_MS = 5 * 60 * 1000;
const trainersQuery = {
  queryKey: keys.trainers(),
  queryFn: fetchPath('/trainers'),
  staleTime: TRAINERS_STALE_MS,
  meta: { refreshOnWritesTo: '/trainers' },
};
const EMPTY = [];

export function useTrainers() {
  const result = useQuery(trainersQuery);
  return {
    trainers: Array.isArray(result.data) ? result.data : EMPTY,
    loading: result.isPending,
    // Only an error when there's nothing (not even a saved copy) to show.
    error: result.isError && result.data === undefined ? result.error : null,
    refetch: result.refetch,
  };
}
