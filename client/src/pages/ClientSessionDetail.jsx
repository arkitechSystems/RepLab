// One of a trainer's client's workouts: each exercise and its sets, in the
// same layout as the user's own Session detail, plus whether each set was
// checked off.
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import SessionSetsView, { SessionSkeleton } from '../components/SessionSetsView';
import { offlineMessage } from '../queries/edits';
import { useIsTrainer, useClientSession } from '../hooks/useMyClients';

export default function ClientSessionDetail() {
  const { clientId, sessionId } = useParams();
  const isTrainer = useIsTrainer();
  const navigate = useNavigate();
  const query = useClientSession(isTrainer ? clientId : null, isTrainer ? sessionId : null);

  if (!isTrainer) return <Navigate to="/profile" replace />;
  if (query.isPending) return <SessionSkeleton />;
  if (query.failed) {
    return (
      <div className="px-4 pt-6 text-center">
        <p className="text-red-400 mb-3">{offlineMessage(query.error, query.error?.message || 'Failed to load session')}</p>
        <button onClick={() => query.refetch()} className="text-wf-cyan text-sm">Tap to retry</button>
      </div>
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
      showChecks
      subtitle={[date, session.programName].filter(Boolean).join(' · ')}
    >
      <div className="px-4 mb-3">
        <p className="text-xs">
          <span className={session.completed ? 'text-green-400 font-semibold' : 'text-amber-400 font-semibold'}>
            {session.completed ? 'Completed' : 'In progress'}
          </span>
          <span className="text-white/40"> · {done} of {session.entries.length} sets checked off</span>
        </p>
      </div>
    </SessionSetsView>
  );
}
