import { format, parseISO } from 'date-fns';
import StickyHeader from './StickyHeader';
import LoadingSpinnerOverlay from './LoadingSpinnerOverlay';
import { formatCardioSet } from '../utils/cardio';

// A finished (or in-progress) workout: each exercise with its sets. Used by
// the user's own Session detail (History) and a trainer's view of a client's
// workout (My Clients). `session` is the GET /sessions/:id shape.
// showChecks adds whether each set was checked off (trainers see what was
// actually done vs. only typed in); `subtitle` overrides the date line.

// Entries grouped per exercise, in logged order.
export function groupSessionEntries(entries) {
  const grouped = [];
  const seen = new Map();
  for (const entry of entries || []) {
    if (!seen.has(entry.exerciseName)) {
      seen.set(entry.exerciseName, grouped.length);
      grouped.push({ name: entry.exerciseName, sets: [] });
    }
    grouped[seen.get(entry.exerciseName)].sets.push(entry);
  }
  return grouped;
}

export function SessionSkeleton() {
  return (
    <div className="px-4 pt-6">
      <div className="glass-skeleton rounded-xl h-12 w-48 mb-4" />
      {[...Array(4)].map((_, i) => (
        <div key={i} className="glass-skeleton rounded-xl h-32 mb-3" />
      ))}
      <LoadingSpinnerOverlay />
    </div>
  );
}

export function BackButton({ onClick, label = 'Back' }) {
  return (
    <div className="px-4 pt-6">
      <button onClick={onClick} className="flex items-center gap-1 text-wf-red text-sm font-medium mb-2 active:opacity-70">
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
        </svg>
        {label}
      </button>
    </div>
  );
}

export default function SessionSetsView({ session, onBack, backLabel, showChecks = false, subtitle, children }) {
  const grouped = groupSessionEntries(session.entries);
  return (
    <div className="pb-24">
      <BackButton onClick={onBack} label={backLabel} />

      <StickyHeader
        title={session.templateName}
        subtitle={subtitle ?? format(parseISO(session.date), 'EEEE, MMM d, yyyy')}
      />

      {children}

      <div className="px-4 space-y-3 pb-4">
        {grouped.map((exercise, idx) => (
          <div
            key={exercise.name}
            style={{ animationDelay: `${idx * 60}ms` }}
            className="glass-card rounded-xl overflow-hidden fade-slide-up"
          >
            <div className="px-4 py-3 border-b border-white/10">
              <h3 className="text-base font-semibold text-white">{exercise.name}</h3>
            </div>
            <div className="divide-y divide-white/5">
              {exercise.sets.map((set, i) => (
                <div key={set.id ?? `${set.setNumber}-${i}`} className="px-4 py-3 flex items-center gap-4">
                  <span className="text-wf-gray-400 text-sm font-medium w-10">
                    Set {set.setNumber}
                  </span>
                  {set.cardioMetric && Number(set.cardioValue) > 0 ? (
                    <div className="flex-1 text-white font-medium">
                      {formatCardioSet(exercise.name, set.weight, set.cardioMetric, set.cardioValue)}
                    </div>
                  ) : (
                  <div className="flex-1 flex items-center gap-4">
                    <div className="text-center">
                      <div className="text-[10px] text-wf-gray-400 uppercase">Weight</div>
                      <div className="text-white font-medium">{Number(set.weight) < 0 ? 'BW' : set.weight}</div>
                    </div>
                    <div className="text-wf-gray-600">x</div>
                    <div className="text-center">
                      <div className="text-[10px] text-wf-gray-400 uppercase">Actual</div>
                      <div className="text-white font-medium">{set.reps}</div>
                    </div>
                  </div>
                  )}
                  {showChecks && (
                    set.isCompleted ? (
                      <span className="text-green-400 text-xs font-bold uppercase" style={{ letterSpacing: '0.1em' }}>
                        <span aria-hidden="true">✓ </span>Done
                      </span>
                    ) : (
                      <span className="text-white/30 text-xs font-medium">Not checked</span>
                    )
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
        {grouped.length === 0 && (
          <p className="text-white/40 text-sm text-center py-8">No sets logged in this workout.</p>
        )}
      </div>
    </div>
  );
}
