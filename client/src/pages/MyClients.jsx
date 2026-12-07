// Trainer's My Clients (any user whose role is trainer; opened from Profile).
// Requests to train waiting for an answer (Accept / Decline), then the
// trainer's clients — tap one for their workout history. Server:
// routes/trainers.js (/trainers/clients), the same data as the /trainer
// website's My Clients page. Same black look as Trainer Central
// (components/trainerUi.jsx).
import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import { useToast } from '../context/ToastContext';
import { offlineMessage } from '../queries/edits';
import { useIsTrainer, useMyClients, useMyClientActions } from '../hooks/useMyClients';
import {
  TC, TC_ROW, eb, Ico, I, Avatar, SecHead, TcPage, smallPill, initialsOf, LoadingRows, EmptyBox,
} from '../components/trainerUi';

export function lastWorkoutText(date) {
  if (!date) return 'No completed workouts yet';
  try {
    return `Last workout ${format(parseISO(date), 'EEE, MMM d')}`;
  } catch {
    return `Last workout ${date}`;
  }
}

// Line under a "Couldn't load…" title: the offline / server message.
export function failMessage(error) {
  return offlineMessage(error, error?.message || 'Check your connection and try again.');
}

const nameStyle ={ fontFamily: TC.inter, fontSize: 15.5, fontWeight: 800, letterSpacing: '-0.015em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: '#fff' };
const subStyle = { fontSize: 12, color: TC.mute, marginTop: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };

function RequestRow({ request, idx, onAnswer, busy }) {
  return (
    <div className="tc-rise" style={{ ...TC_ROW, animationDelay: `${idx * 50}ms`, padding: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 13 }}>
        <Avatar t={{ name: request.name, initials: initialsOf(request.name) }} idx={idx} size={48} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={nameStyle}>{request.name}</div>
          {request.username && <div style={subStyle}>@{request.username}</div>}
        </div>
        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            disabled={busy}
            onClick={() => onAnswer(request, false)}
            style={{ ...smallPill(false), opacity: busy ? 0.6 : 1 }}
          >
            Decline
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onAnswer(request, true)}
            style={{ ...smallPill(true), opacity: busy ? 0.6 : 1 }}
          >
            <Ico d={I.check} s={13} w={2.4} />
            Accept
          </button>
        </div>
      </div>
      {request.message && (
        <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.7)', lineHeight: 1.5, margin: '12px 0 0', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>“{request.message}”</p>
      )}
      {request.createdAt && (
        <div style={{ ...eb(TC.dim, 8), marginTop: 10 }}>Asked {format(new Date(request.createdAt), 'MMM d')}</div>
      )}
    </div>
  );
}

function ClientRow({ client, idx, onOpen }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="tc-press tc-rise"
      style={{ ...TC_ROW, animationDelay: `${Math.min(idx * 50, 400)}ms`, width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: 13, padding: 14, cursor: 'pointer', color: '#fff', fontFamily: TC.inter }}
    >
      <Avatar t={{ name: client.name, initials: initialsOf(client.name) }} idx={idx} size={54} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={nameStyle}>{client.name}</div>
        <div style={subStyle}>
          {lastWorkoutText(client.lastWorkout)} · {client.completedSessions} completed
        </div>
      </div>
      <span style={{ color: TC.mute, display: 'flex' }}><Ico d={I.chev} s={15} /></span>
    </button>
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
    <TcPage title="MY CLIENTS" backLabel="Back" onBack={() => navigate(-1)}>
      {loading ? (
        <>
          <SecHead label="Clients" />
          <LoadingRows label="Loading your clients" count={4} />
        </>
      ) : failed ? (
        <div style={{ marginTop: 10 }}>
          <EmptyBox
            title="Couldn't load your clients"
            message={failMessage(error)}
            action="Try again"
            onAction={() => refetch()}
          />
        </div>
      ) : (
        <>
          {requests.length > 0 && (
            <>
              <SecHead label={`REQUESTS (${requests.length})`} right="Waiting for you" />
              <p style={{ fontSize: 12, color: TC.mute, margin: '-4px 2px 12px', lineHeight: 1.45 }}>
                People who asked to train with you. Accept adds them to your clients.
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {requests.map((r, i) => (
                  <RequestRow key={r.id} request={r} idx={i} onAnswer={onAnswer} busy={busyId != null} />
                ))}
              </div>
            </>
          )}

          <SecHead label="Clients" right={clients.length ? `${clients.length}` : null} />
          {clients.length === 0 ? (
            <EmptyBox
              icon={I.users}
              title="No clients yet"
              message="Requests to train show up here. You can also add clients on the RepLab trainer website."
            />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {clients.map((c, idx) => (
                <ClientRow key={c.id} client={c} idx={idx} onOpen={() => navigate(`/my-clients/${c.id}`)} />
              ))}
            </div>
          )}
        </>
      )}
    </TcPage>
  );
}
