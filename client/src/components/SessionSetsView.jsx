import { format, parseISO } from 'date-fns';
import StickyHeader from './StickyHeader';
import LoadingSpinnerOverlay from './LoadingSpinnerOverlay';
import { formatCardioSet } from '../utils/cardio';
import { TC, TC_ROW, eb, TcPage, StatusDot, LoadingRows, EmptyBox } from './trainerUi';

// A finished (or in-progress) workout: each exercise with its sets. Used by
// the user's own Session detail (History) and a trainer's view of a client's
// workout (My Clients). `session` is the GET /sessions/:id shape.
// showChecks adds whether each set was checked off (trainers see what was
// actually done vs. only typed in); `subtitle` overrides the date line.
// variant="trainer" uses the black Trainer Central look (components/trainerUi.jsx)
// for My Clients; the default keeps the History look.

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

export function SessionSkeleton({ variant } = {}) {
  if (variant === 'trainer') {
    return (
      <TcPage title="WORKOUT">
        <LoadingRows label="Loading workout" count={4} height={128} />
      </TcPage>
    );
  }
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

export default function SessionSetsView({ session, onBack, backLabel, showChecks = false, subtitle, variant, children }) {
  const grouped = groupSessionEntries(session.entries);
  if (variant === 'trainer') {
    return (
      <TrainerSetsView grouped={grouped} session={session} onBack={onBack} backLabel={backLabel} showChecks={showChecks} subtitle={subtitle}>
        {children}
      </TrainerSetsView>
    );
  }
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

// Trainer Central look (My Clients): black page, rounded dark cards, mono
// numbers and labels.
function TrainerSetsView({ grouped, session, onBack, backLabel = 'Back', showChecks, subtitle, children }) {
  const num = { fontFamily: TC.mono, fontSize: 15, fontWeight: 700, color: '#fff' };
  return (
    <TcPage
      title={session.templateName}
      subtitle={subtitle ?? format(parseISO(session.date), 'EEEE, MMM d, yyyy')}
      backLabel={backLabel}
      onBack={onBack}
    >
      {children}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {grouped.map((exercise, idx) => (
          <div key={exercise.name} className="tc-rise" style={{ ...TC_ROW, animationDelay: `${idx * 50}ms` }}>
            <div style={{ padding: '14px 16px', borderBottom: `1px solid ${TC.line}`, display: 'flex', alignItems: 'center', gap: 10 }}>
              <h3 style={{ flex: 1, minWidth: 0, margin: 0, fontFamily: TC.inter, fontSize: 16, fontWeight: 800, letterSpacing: '-0.015em', color: '#fff' }}>{exercise.name}</h3>
              <span style={eb(TC.dim, 8)}>{exercise.sets.length} {exercise.sets.length === 1 ? 'set' : 'sets'}</span>
            </div>
            {exercise.sets.map((set, i) => (
              <div
                key={set.id ?? `${set.setNumber}-${i}`}
                style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '12px 16px', borderTop: i ? `1px solid ${TC.line}` : 'none' }}
              >
                <span style={{ ...eb(TC.mute, 8.5), width: 46, flexShrink: 0 }}>Set {set.setNumber}</span>
                {set.cardioMetric && Number(set.cardioValue) > 0 ? (
                  <div style={{ flex: 1, fontFamily: TC.mono, fontSize: 14, fontWeight: 600, color: '#fff' }}>
                    {formatCardioSet(exercise.name, set.weight, set.cardioMetric, set.cardioValue)}
                  </div>
                ) : (
                  <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 14 }}>
                    <div style={{ textAlign: 'center' }}>
                      <div style={eb(TC.dim, 7.5)}>Weight</div>
                      <div style={{ ...num, marginTop: 3 }}>{Number(set.weight) < 0 ? 'BW' : set.weight}</div>
                    </div>
                    <span style={{ fontFamily: TC.mono, fontSize: 12, color: TC.dim, marginTop: 12 }}>×</span>
                    <div style={{ textAlign: 'center' }}>
                      <div style={eb(TC.dim, 7.5)}>Actual</div>
                      <div style={{ ...num, marginTop: 3 }}>{set.reps}</div>
                    </div>
                  </div>
                )}
                {showChecks && (
                  set.isCompleted
                    ? <StatusDot color={TC.green} textColor="#4ade80" s={8}>Done</StatusDot>
                    : <span style={eb(TC.dim, 8)}>Not checked</span>
                )}
              </div>
            ))}
          </div>
        ))}
        {grouped.length === 0 && <EmptyBox title="No sets logged in this workout." />}
      </div>
    </TcPage>
  );
}
