// One of a trainer's client's workouts: each exercise and its sets, in the
// same layout as the user's own Session detail (Trainer Central look,
// SessionSetsView variant="trainer"), plus whether each set was checked off.
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import SessionSetsView, { SessionSkeleton } from '../components/SessionSetsView';
import { TC, TcPage, StatusDot, EmptyBox } from '../components/trainerUi';
import { useIsTrainer, useClientSession } from '../hooks/useMyClients';
import { failMessage } from './MyClients';

export default function ClientSessionDetail() {
  const { clientId, sessionId } = useParams();
  const isTrainer = useIsTrainer();
  const navigate = useNavigate();
  const query = useClientSession(isTrainer ? clientId : null, isTrainer ? sessionId : null);

  if (!isTrainer) return <Navigate to="/profile" replace />;
  if (query.isPending) return <SessionSkeleton variant="trainer" />;
  if (query.failed) {
    return (
      <TcPage title="WORKOUT" backLabel="Workout history" onBack={() => navigate(-1)}>
        <EmptyBox
          title="Couldn't load this workout"
          message={failMessage(query.error)}
          action="Try again"
          onAction={() => query.refetch()}
        />
      </TcPage>
    );
  }

  const session = query.data;
  const done = session.entries.filter((e) => e.isCompleted).length;
  let date = session.date;
  try { date = format(parseISO(session.date), 'EEEE, MMM d, yyyy'); } catch { /* keep raw */ }

  return (
    <SessionSetsView
      session={session}
      onBack={() => navigate(-1)}
      backLabel="Workout history"
      showChecks
      variant="trainer"
      subtitle={[date, session.programName].filter(Boolean).join(' · ')}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', margin: '0 2px 14px' }}>
        <StatusDot color={session.completed ? TC.green : '#f59e0b'} s={8.5}>
          {session.completed ? 'Completed' : 'In progress'}
        </StatusDot>
        <span style={{ fontFamily: TC.mono, fontSize: 11, color: TC.mute }}>· {done} of {session.entries.length} sets checked off</span>
      </div>
    </SessionSetsView>
  );
}
