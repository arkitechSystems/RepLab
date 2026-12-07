// A trainer's client: their workouts, newest first (tap one for every set),
// and Remove client. Trainers only; the server also checks the client is
// theirs (403 "Not your client").
import { useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import StickyHeader from '../components/StickyHeader';
import NikePanel from '../components/NikePanel';
import LoadingSpinnerOverlay from '../components/LoadingSpinnerOverlay';
import { BackButton } from '../components/SessionSetsView';
import { useToast } from '../context/ToastContext';
import { useConfirm } from '../context/ConfirmContext';
import { offlineMessage } from '../queries/edits';
import { getWorkoutColor } from '../utils/workoutColors';
import { useIsTrainer, useClientHistory, useMyClientActions } from '../hooks/useMyClients';

const ORANGE = '#f97316';
const NO_SESSIONS = [];

function dateText(date) {
  try { return format(parseISO(date), 'EEEE, MMM d, yyyy'); } catch { return date; }
}

export default function ClientHistory() {
  const { clientId } = useParams();
  const isTrainer = useIsTrainer();
  const navigate = useNavigate();
  const showToast = useToast();
  const confirmDialog = useConfirm();
  const query = useClientHistory(isTrainer ? clientId : null);
  const { removeClient } = useMyClientActions();
  const [removing, setRemoving] = useState(false);

  if (!isTrainer) return <Navigate to="/profile" replace />;

  const client = query.data?.client;
  const sessions = query.data?.sessions || NO_SESSIONS;
  const completed = sessions.filter((s) => s.completed).length;
  const name = client?.name || 'Client';

  async function onRemove() {
    const ok = await confirmDialog({
      title: `Remove ${name}?`,
      message: `${name} won't be your client anymore and you won't see their workouts. They can send you a new request later.`,
      confirmLabel: 'Remove',
      cancelLabel: 'Keep',
      danger: true,
    });
    if (!ok) return;
    setRemoving(true);
    try {
      await removeClient(clientId);
      showToast(`${name} removed from your clients`);
      navigate('/my-clients', { replace: true });
    } catch (err) {
      showToast(offlineMessage(err, err?.message || "Couldn't remove the client"), 'error');
      setRemoving(false);
    }
  }

  return (
    <div className="pb-24">
      <BackButton onClick={() => navigate(-1)} label="My Clients" />
      <StickyHeader title={client ? name : 'CLIENT'} subtitle={client?.username ? `@${client.username}` : undefined} />

      <div className="px-4">
        {query.isPending ? (
          <div className="space-y-2 relative">
            {[...Array(5)].map((_, i) => <div key={i} className="glass-skeleton rounded-sm h-16" />)}
            <LoadingSpinnerOverlay />
          </div>
        ) : query.failed ? (
          <div className="text-center py-8">
            <p className="text-red-400 mb-3">{offlineMessage(query.error, query.error?.message || "Couldn't load this client's workouts")}</p>
            <button onClick={() => query.refetch()} className="text-wf-cyan text-sm">Tap to retry</button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 mb-4 fade-slide-up">
              {[
                { label: 'Completed', color: '#22c55e', value: completed },
                { label: 'Logged', color: ORANGE, value: sessions.length },
              ].map((s) => (
                <div key={s.label} className="px-4 py-4 relative overflow-hidden" style={{ background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)', borderRadius: '2px', boxShadow: '0 12px 40px rgba(0,0,0,0.5), inset 0 1px 0 rgba(255,255,255,0.05)' }}>
                  <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: '3px', background: `linear-gradient(90deg, ${s.color}, ${s.color}40 60%, transparent)` }} />
                  <p className="text-[9px] uppercase font-bold mt-1 mb-2" style={{ color: s.color, letterSpacing: '0.25em' }}>{s.label}</p>
                  <p className="font-black text-white tabular-nums" style={{ fontFamily: 'system-ui', fontSize: '28px', lineHeight: '1' }}>{s.value}</p>
                </div>
              ))}
            </div>

            <NikePanel accent={ORANGE} eyebrow="Sessions" title="WORKOUT HISTORY">
              {sessions.length === 0 ? (
                <div className="pt-3 border-t border-white/10 text-center py-10">
                  <p className="text-white/60 text-sm">No workouts logged yet</p>
                  <p className="text-white/40 text-xs mt-1">Workouts {client?.name?.split(' ')[0] || 'they'} log in RepLab show up here.</p>
                </div>
              ) : (
                <div className="pt-3 border-t border-white/10 space-y-2">
                  {sessions.map((s, idx) => {
                    const color = getWorkoutColor(s.templateName);
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => navigate(`/my-clients/${clientId}/sessions/${s.id}`)}
                        style={{ animationDelay: `${Math.min(idx * 40, 400)}ms`, borderRadius: '2px', background: 'rgba(255,255,255,0.04)' }}
                        className={`w-full text-left p-3 active:scale-[0.98] transition-transform fade-slide-up border-l-[3px] ${color.border}`}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <div className={`w-2 h-2 rounded-full shrink-0 ${color.dot}`} />
                              <h4 className="text-sm font-semibold text-white truncate">{s.templateName}</h4>
                            </div>
                            <p className="text-white/40 text-xs mt-0.5 ml-4">
                              {dateText(s.date)}
                            </p>
                            <p className="text-xs mt-0.5 ml-4">
                              <span className={s.completed ? 'text-green-400' : 'text-amber-400'}>{s.completed ? 'Completed' : 'In progress'}</span>
                              <span className="text-white/35"> · {s.completedSets} of {s.totalSets} sets done</span>
                            </p>
                          </div>
                          <svg className="w-4 h-4 text-white/40 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                          </svg>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </NikePanel>

            {client && (
              <button
                type="button"
                onClick={onRemove}
                disabled={removing}
                className="w-full active:scale-[0.97] transition-all text-red-400 text-[11px] font-bold uppercase py-3.5 mb-4 disabled:opacity-50"
                style={{ letterSpacing: '0.15em', borderRadius: '2px', background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.25)' }}
              >
                {removing ? 'Removing…' : 'Remove client'}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
