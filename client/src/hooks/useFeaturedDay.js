import { useEffect, useState } from 'react';
import { queryClient } from '../queries/queryClient';
import { pathKey } from '../queries/keys';
import { loadPathOrSaved } from '../queries/data';
import { featuredSessionState } from '../utils/featuredProgram';

// For /session/:templateId/:date — the Featured guided session's navigation
// state when that workout is a day of the Featured program, else null. Every
// way of opening a workout (week strip, reminders, day arrows, home card) goes
// through that route, so a featured day always gets the guided session.
// Uses the lists already loaded; fetches them only when there are none yet
// (app opened from a notification).
export function useFeaturedDay(templateId, date, enabled) {
  const id = enabled && /^\d+$/.test(templateId || '') ? Number(templateId) : null;
  const templates = id ? queryClient.getQueryData(pathKey('/templates')) : null;
  const programs = id ? queryClient.getQueryData(pathKey('/programs')) : null;
  const known = !!(templates && programs);
  const [loaded, setLoaded] = useState(null);

  useEffect(() => {
    if (!id || known) return undefined;
    let cancelled = false;
    Promise.all([loadPathOrSaved('/templates'), loadPathOrSaved('/programs')])
      .then(([t, p]) => { if (!cancelled) setLoaded({ templates: t, programs: p }); })
      .catch(() => {}); // the regular session shows its own load error
    return () => { cancelled = true; };
  }, [id, known]);

  if (!id) return null;
  return known
    ? featuredSessionState(id, date, templates, programs)
    : loaded && featuredSessionState(id, date, loaded.templates, loaded.programs);
}
