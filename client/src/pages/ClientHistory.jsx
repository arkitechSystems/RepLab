// A trainer's client: their workouts, newest first (tap one for every set),
// and Remove client. Trainers only; the server also checks the client is
// theirs (403 "Not your client"). Laid out like a Trainer Central trainer
// profile (components/trainerUi.jsx): profile slab with stats, then rows.
import { useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import { useToast } from '../context/ToastContext';
import { useConfirm } from '../context/ConfirmContext';
import { offlineMessage } from '../queries/edits';
import { getWorkoutColor } from '../utils/workoutColors';
import { useIsTrainer, useClientHistory, useMyClientActions } from '../hooks/useMyClients';
import { failMessage } from './MyClients';
import {
  TC, TC_SLAB, TC_ROW, Ico, I, Grain, Edge, Avatar, SecHead, TcPage, Stat, StatDivider, StatusDot,
  pillBtn, initialsOf, LoadingRows, EmptyBox,
} from '../components/trainerUi';

const NO_SESSIONS = [];

function dateText(date) {
  try { return format(parseISO(date), 'EEEE, MMM d, yyyy'); } catch { return date; }
}

function SessionRow({ s, idx, onOpen }) {
  const color = getWorkoutColor(s.templateName);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="tc-press tc-rise"
      style={{ ...TC_ROW, animationDelay: `${Math.min(idx * 50, 400)}ms`, width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: 12, padding: 16, cursor: 'pointer', color: '#fff', fontFamily: TC.inter }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className={`w-2 h-2 rounded-full shrink-0 ${color.dot}`} />
          <span style={{ fontFamily: TC.inter, fontSize: 16, fontWeight: 800, letterSpacing: '-0.015em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{s.templateName}</span>
        </div>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: TC.mute, marginTop: 7 }}>
          <Ico d={I.clock} s={12} />{dateText(s.date)}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8, flexWrap: 'wrap' }}>
          <StatusDot color={s.completed ? TC.green : '#f59e0b'}>{s.completed ? 'Completed' : 'In progress'}</StatusDot>
          <span style={{ fontFamily: TC.mono, fontSize: 11, color: TC.mute }}>· {s.completedSets} of {s.totalSets} sets done</span>
        </div>
      </div>
      <span style={{ color: TC.mute, display: 'flex' }}><Ico d={I.chev} s={15} /></span>
    </button>
  );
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
    <TcPage title="MY CLIENTS" backLabel="My Clients" onBack={() => navigate(-1)}>
      {query.isPending ? (
        <>
          <div style={{ height: 230, borderRadius: 22, background: TC_SLAB, border: `1px solid ${TC.line2}` }} />
          <SecHead label="Workout history" />
          <LoadingRows label="Loading this client's workouts" count={4} />
        </>
      ) : query.failed ? (
        <EmptyBox
          title="Couldn't load this client's workouts"
          message={failMessage(query.error)}
          action="Try again"
          onAction={() => query.refetch()}
        />
      ) : (
        <>
          {/* Client slab — same as the trainer profile's. */}
          <div className="tc-rise" style={{ position: 'relative', overflow: 'hidden', borderRadius: 22, background: TC_SLAB, border: `1px solid ${TC.line2}`, boxShadow: '0 20px 40px rgba(0,0,0,0.6), inset 0 1px 0 rgba(255,255,255,0.14)' }}>
            <Grain r={22} /><Edge /><span className="tc-shine" />
            <div style={{ position: 'absolute', top: -80, left: '50%', transform: 'translateX(-50%)', width: 300, height: 300, background: 'radial-gradient(closest-side, rgba(239,68,68,0.18), transparent)', pointerEvents: 'none' }} />
            <div style={{ position: 'relative', padding: '24px 20px 18px', display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center' }}>
              <Avatar t={{ name, initials: initialsOf(name) }} size={96} ring spin />
              <h2 style={{ fontFamily: TC.inter, fontSize: 24, fontWeight: 900, letterSpacing: '-0.025em', color: '#fff', margin: '14px 0 0' }}>{name}</h2>
              {client?.username && <div style={{ fontSize: 13, color: TC.mute, marginTop: 5 }}>@{client.username}</div>}
            </div>
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center', padding: '16px 8px', borderTop: `1px solid ${TC.line}` }}>
              <Stat value={completed} label="Completed" />
              <StatDivider />
              <Stat value={sessions.length} label="Logged" />
            </div>
          </div>

          <SecHead label="Workout history" right={sessions.length ? `${sessions.length}` : null} />
          {sessions.length === 0 ? (
            <EmptyBox
              icon={I.list}
              title="No workouts logged yet"
              message={`Workouts ${client?.name?.split(' ')[0] || 'they'} log in RepLab show up here.`}
            />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {sessions.map((s, idx) => (
                <SessionRow key={s.id} s={s} idx={idx} onOpen={() => navigate(`/my-clients/${clientId}/sessions/${s.id}`)} />
              ))}
            </div>
          )}

          {client && (
            <button
              type="button"
              onClick={onRemove}
              disabled={removing}
              style={{ ...pillBtn(false, true), width: '100%', marginTop: 22, opacity: removing ? 0.6 : 1 }}
            >
              {removing ? 'Removing…' : 'Remove client'}
            </button>
          )}
        </>
      )}
    </TcPage>
  );
}
