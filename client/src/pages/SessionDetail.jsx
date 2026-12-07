import { useParams, useNavigate } from 'react-router-dom';
import { useApiQuery } from '../queries/status';
import SessionSetsView, { SessionSkeleton } from '../components/SessionSetsView';

export default function SessionDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const sessionQuery = useApiQuery(`/sessions/${id}`);
  const session = sessionQuery.data ?? null;
  const loading = sessionQuery.isPending;
  const loadError = sessionQuery.failed ? 'Failed to load session' : null;

  if (loading) return <SessionSkeleton />;

  if (loadError) {
    return (
      <div className="px-4 pt-6 text-center">
        <p className="text-red-400 mb-3">{loadError}</p>
        <button onClick={() => sessionQuery.refetch()} className="text-wf-cyan text-sm">Tap to retry</button>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="px-4 pt-6 text-center text-wf-gray-400">
        <p>Session not found</p>
      </div>
    );
  }

  return <SessionSetsView session={session} onBack={() => navigate(-1)} />;
}
