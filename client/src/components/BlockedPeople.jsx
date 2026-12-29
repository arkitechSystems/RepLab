import { useEffect, useState } from 'react';
import { api } from '../api';
import { loadPathOrSaved } from '../queries/data';
import { offlineMessage } from '../queries/edits';

// Profile > RepLab Community: people this user blocked, each with Unblock.
export default function BlockedPeople() {
  const [users, setUsers] = useState(null); // null = not loaded
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    loadPathOrSaved('/community/blocks', { signal: controller.signal })
      .then((res) => setUsers(Array.isArray(res?.users) ? res.users : []))
      .catch((err) => {
        if (err?.name !== 'AbortError') setError(offlineMessage(err, "Couldn't load the people you've blocked."));
      });
    return () => controller.abort();
  }, []);

  async function unblock(person) {
    if (busyId) return;
    setBusyId(person.id);
    setError('');
    try {
      await api(`/community/blocks/${person.id}`, { method: 'DELETE' });
      setUsers((list) => list.filter((u) => u.id !== person.id));
    } catch (err) {
      setError(offlineMessage(err, `Couldn't unblock ${person.name}. Please try again.`));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <span className="text-white/70 text-sm font-medium">Blocked people</span>
      {users?.length === 0 && (
        <p className="text-[11px] text-white/40 leading-snug">You haven't blocked anyone.</p>
      )}
      {users?.map((person) => (
        <div key={person.id} className="flex items-center justify-between gap-3">
          <span className="text-sm text-white truncate">{person.name}</span>
          <button
            type="button"
            onClick={() => unblock(person)}
            disabled={busyId === person.id}
            aria-label={`Unblock ${person.name}`}
            className="shrink-0 px-3 py-1.5 rounded-sm bg-white/10 text-xs font-bold text-white active:scale-95 transition-all disabled:opacity-40"
          >
            Unblock
          </button>
        </div>
      ))}
      {error && <p role="alert" className="text-[11px] text-red-400 leading-snug">{error}</p>}
    </div>
  );
}
