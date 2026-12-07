// Trainer's My Clients (any user whose role is trainer; opened from Profile).
// Requests to train waiting for an answer (Accept / Decline), then the
// trainer's clients — tap one for their workout history. Server:
// routes/trainers.js (/trainers/clients), the same data as the /trainer
// website's My Clients page.
import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import StickyHeader from '../components/StickyHeader';
import NikePanel from '../components/NikePanel';
import LoadingSpinnerOverlay from '../components/LoadingSpinnerOverlay';
import { BackButton } from '../components/SessionSetsView';
import { useToast } from '../context/ToastContext';
import { offlineMessage } from '../queries/edits';
import { useIsTrainer, useMyClients, useMyClientActions } from '../hooks/useMyClients';

const RED = '#ef4444';
const ORANGE = '#f97316';

export function lastWorkoutText(date) {
  if (!date) return 'No completed workouts yet';
  try {
    return `Last workout ${format(parseISO(date), 'EEE, MMM d')}`;
  } catch {
    return `Last workout ${date}`;
  }
}

function RequestRow({ request, onAnswer, busy }) {
  const btn = 'active:scale-[0.97] transition-all text-[11px] font-bold uppercase px-3 py-2 disabled:opacity-50';
  return (
    <div className="p-3" style={{ borderRadius: '2px', background: 'rgba(255,255,255,0.04)' }}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-white truncate">{request.name}</h4>
          {request.username && <p className="text-white/40 text-xs truncate">@{request.username}</p>}
        </div>
        <div className="flex gap-2 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={() => onAnswer(request, false)}
            className={`${btn} text-white/70`}
            style={{ letterSpacing: '0.15em', borderRadius: '2px', background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)' }}
          >
            Decline
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onAnswer(request, true)}
            className={`${btn} text-white`}
            style={{ letterSpacing: '0.15em', borderRadius: '2px', background: 'linear-gradient(135deg, rgba(34,197,94,0.9) 0%, rgba(22,163,74,0.9) 100%)', boxShadow: '0 4px 14px rgba(34,197,94,0.25)' }}
          >
            Accept
          </button>
        </div>
      </div>
      {request.message && (
        <p className="text-white/70 text-[13px] mt-2 whitespace-pre-wrap break-words">“{request.message}”</p>
      )}
      {request.createdAt && (
        <p className="text-white/30 text-[11px] mt-1">Asked {format(new Date(request.createdAt), 'MMM d')}</p>
      )}
    </div>
  );
}

export default function MyClients() {
  const isTrainer = useIsTrainer();
  const navigate = useNavigate();
  const showToast = useToast();
  const { clients, requests, loading, failed, error, refetch } = useMyClients({ enabled: isTrainer });
  const { answerRequest } = useMyClientActions();
  const [busyId, setBusyId] = useState(null);

  if (!isTrainer) return <Navigate to="/profile" replace />;

  async function onAnswer(request, accept) {
    if (busyId != null) return;
    setBusyId(request.id);
    try {
      await answerRequest(request.id, accept);
      showToast(accept ? `${request.name} is now your client` : 'Request declined');
    } catch (err) {
      showToast(offlineMessage(err, err?.message || "Couldn't answer the request"), 'error');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="pb-24">
      <BackButton onClick={() => navigate(-1)} />
      <StickyHeader title="MY CLIENTS" />

      <div className="px-4">
        {loading ? (
          <div className="space-y-2 relative">
            {[...Array(4)].map((_, i) => <div key={i} className="glass-skeleton rounded-sm h-16" />)}
            <LoadingSpinnerOverlay />
          </div>
        ) : failed ? (
          <div className="text-center py-8">
            <p className="text-red-400 mb-3">{offlineMessage(error, error?.message || "Couldn't load your clients")}</p>
            <button onClick={() => refetch()} className="text-wf-cyan text-sm">Tap to retry</button>
          </div>
        ) : (
          <>
            {requests.length > 0 && (
              <NikePanel accent={RED} eyebrow="Waiting for you" title={`REQUESTS (${requests.length})`}>
                <p className="text-white/45 text-xs -mt-2 mb-3">People who asked to train with you. Accept adds them to your clients.</p>
                <div className="pt-3 border-t border-white/10 space-y-2">
                  {requests.map((r) => (
                    <RequestRow key={r.id} request={r} onAnswer={onAnswer} busy={busyId != null} />
                  ))}
                </div>
              </NikePanel>
            )}

            <NikePanel accent={ORANGE} eyebrow="Training" title="CLIENTS">
              {clients.length === 0 ? (
                <div className="pt-3 border-t border-white/10 text-center py-8">
                  <p className="text-white/60 text-sm">No clients yet</p>
                  <p className="text-white/40 text-xs mt-1">Requests to train show up here. You can also add clients on the RepLab trainer website.</p>
                </div>
              ) : (
                <div className="pt-3 border-t border-white/10 space-y-2">
                  {clients.map((c, idx) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => navigate(`/my-clients/${c.id}`)}
                      style={{ animationDelay: `${Math.min(idx * 40, 400)}ms`, borderRadius: '2px', background: 'rgba(255,255,255,0.04)' }}
                      className="w-full text-left p-3 active:scale-[0.98] transition-transform fade-slide-up border-l-[3px] border-orange-500"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <h4 className="text-sm font-semibold text-white truncate">{c.name}</h4>
                          <p className="text-white/40 text-xs mt-0.5 truncate">
                            {lastWorkoutText(c.lastWorkout)} · {c.completedSessions} completed
                          </p>
                        </div>
                        <svg className="w-4 h-4 text-white/40 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                        </svg>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </NikePanel>
          </>
        )}
      </div>
    </div>
  );
}
