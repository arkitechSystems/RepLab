// Query keys and the shared fetcher. A key is the API path split into its
// segments, plus the query string as an object:
//   '/schedule?from=a&to=b'          → ['schedule', { from: 'a', to: 'b' }]
//   '/sessions/by-template/835/2026-10-07' → ['sessions', 'by-template', '835', '2026-10-07']
// so related data invalidates together: ['schedule'] covers every schedule
// range, ['sessions'] every session view, ['pbs'] every PR view.
import { api } from '../api';

export function pathKey(path) {
  const [pathname, search = ''] = String(path).split('?');
  const segments = pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const params = Object.fromEntries(new URLSearchParams(search));
  return Object.keys(params).length ? [...segments, params] : segments;
}

// Named keys for the common paths (same shape as pathKey of the path).
export const keys = {
  programs: () => pathKey('/programs'),
  templates: () => pathKey('/templates'),
  sessions: () => pathKey('/sessions'),
  sessionsCompleted: () => pathKey('/sessions/completed'),
  sessionDay: (templateId, date) => pathKey(`/sessions/by-template/${templateId}/${date}`),
  lastEntries: (templateId) => pathKey(`/sessions/last-entries/${templateId}`),
  schedule: (from, to) => pathKey(`/schedule?from=${from}&to=${to}`),
  pbs: (templateId) => pathKey(`/pbs?templateId=${templateId}`),
  pbStats: () => pathKey('/pbs/stats'),
  pbsByBodyPart: () => pathKey('/pbs/by-body-part'),
  pbsAllByMuscle: () => pathKey('/pbs/all-by-muscle'),
  metrics: () => pathKey('/metrics'),
  exercises: () => pathKey('/exercises'),
  exerciseMuscles: () => pathKey('/exercises/muscles'),
  sharingPending: () => pathKey('/sharing/pending'),
  sharingAccepted: () => pathKey('/sharing/accepted'),
  trainers: () => pathKey('/trainers'),
  trainerRequests: () => pathKey('/trainers/requests'),
  // A trainer's own clients (My Clients screens, hooks/useMyClients).
  myClients: () => pathKey('/trainers/clients'),
  myClient: (clientId) => pathKey(`/trainers/clients/${clientId}`),
  myClientSession: (clientId, sessionId) => pathKey(`/trainers/clients/${clientId}/sessions/${sessionId}`),
};

// Applied to every fresh load (queries/edits: edits still waiting to sync are
// shown on top of what the server sent).
let overlay = (_key, data) => data;
export function setFetchOverlay(fn) { overlay = fn; }

// queryFn for a GET: one attempt through api() (TanStack does the retrying),
// cancelled when the query is.
export function fetchPath(path) {
  return async ({ signal }) => overlay(pathKey(path), await api(path, { signal, autoRetry: false }));
}
