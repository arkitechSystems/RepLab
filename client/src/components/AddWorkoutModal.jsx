import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { api } from '../api';
import { useToast } from '../context/ToastContext';
import useFocusTrap from '../hooks/useFocusTrap';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// "Add Workout" to the calendar: Begin Today or Choose Date, then an overwrite
// warning when that day already has a workout. Shared by the workout library /
// My Workouts and the Featured program.
//   template   the workout ({ id, name }); null = closed
//   onAdd      ({ date, templateId }) => saves it (the page's own save + navigation)
export default function AddWorkoutModal({ template, onClose, onAdd, tutorialActive = false }) {
  const showToast = useToast();
  const [dateInput, setDateInput] = useState('');
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [conflict, setConflict] = useState(null); // { dayName, workoutName, entry }
  const dateRef = useRef(null);
  const trapRef = useFocusTrap(!!template && !conflict);
  const conflictTrapRef = useFocusTrap(!!template && !!conflict);

  useEffect(() => {
    setDateInput('');
    setShowDatePicker(false);
    setConflict(null);
  }, [template]);

  async function tryAdd(date) {
    try {
      // User-local YYYY-MM-DD — avoids the UTC rollover bug where a user in
      // Sydney logging at 11pm Monday would send Tuesday's date.
      const dateStr = date.toLocaleDateString('en-CA');
      const entry = { date: dateStr, templateId: template.id };
      // Tutorial saves nothing, so skip the conflict check — its popup sits
      // under the tutorial overlay and would leave the user stuck.
      if (!tutorialActive) {
        const schedule = await api(`/schedule?from=${dateStr}&to=${dateStr}`);
        const existing = schedule.find((s) => s.date === dateStr && s.templateId);
        if (existing) {
          setConflict({
            dayName: `${DAY_NAMES[date.getDay()]}, ${date.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`,
            workoutName: existing.templateName || 'Unknown workout',
            entry,
          });
          return;
        }
      }
      await onAdd(entry);
    } catch (err) {
      showToast(err.message || 'Failed to add workout. Please try again.', 'error');
    }
  }

  if (!template) return null;
  return (
    <>
      {template && !conflict && (
        <div
          className={`fixed inset-0 flex ${tutorialActive ? 'z-[200] items-center justify-center px-5' : 'z-50 items-start justify-center pt-24 px-5'}`}
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-labelledby="workouts-add-title"
        >
          <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
          <div
            ref={trapRef}
            className={`relative w-full max-w-sm overflow-hidden ${tutorialActive ? '' : 'animate-drop-down'}`}
            style={{
              background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
              borderRadius: '2px',
              boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Red accent line */}
            <div className="h-[3px]" style={{ background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.25), transparent)' }} />
            {/* Ambient red spotlight */}
            <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.08) 0%, transparent 60%)', filter: 'blur(40px)' }} />

            <div className="relative p-6">
              <div className="flex items-start justify-between mb-4">
                <div>
                  <p className="text-[11px] uppercase font-light mb-2" style={{ letterSpacing: '0.3em', color: 'rgba(239,68,68,0.8)' }}>Calendar</p>
                  <h3 id="workouts-add-title" className="text-[22px] font-black text-white tracking-tight" style={{ fontFamily: 'system-ui', lineHeight: '0.95' }}>ADD WORKOUT</h3>
                </div>
                <button
                  onClick={onClose}
                  aria-label="Close"
                  className="w-7 h-7 flex items-center justify-center active:scale-90 transition-all shrink-0"
                  style={{ color: 'rgba(255,255,255,0.3)' }}
                  onMouseEnter={(e) => { e.currentTarget.style.color = 'rgba(255,255,255,0.8)'; }}
                  onMouseLeave={(e) => { e.currentTarget.style.color = 'rgba(255,255,255,0.3)'; }}
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
              <p className="text-[12px] text-white/50 font-light leading-relaxed mb-5">
                Add <span className="text-white font-semibold">{template.name}</span> to your calendar.
              </p>
              {!showDatePicker ? (
                <div className="flex gap-3">
                  <button
                    onClick={() => tryAdd(new Date())}
                    className="flex-1 py-3.5 text-[11px] font-bold uppercase active:scale-[0.97] transition-all"
                    style={{
                      background: 'linear-gradient(135deg, #fff 0%, #e0e0e0 100%)',
                      color: '#000',
                      borderRadius: '2px',
                      letterSpacing: '0.2em',
                      boxShadow: '0 4px 14px rgba(255,255,255,0.1)',
                    }}
                  >
                    Begin Today
                  </button>
                  <button
                    onClick={() => {
                      flushSync(() => setShowDatePicker(true));
                      const el = dateRef.current;
                      if (el) {
                        el.focus();
                        try { el.showPicker?.(); } catch {}
                      }
                    }}
                    className="flex-1 py-3.5 text-[11px] font-bold uppercase active:scale-[0.97] transition-all border"
                    style={{
                      background: 'transparent',
                      borderColor: 'rgba(255,255,255,0.15)',
                      color: 'rgba(255,255,255,0.5)',
                      borderRadius: '2px',
                      letterSpacing: '0.2em',
                    }}
                  >
                    Choose Date
                  </button>
                </div>
              ) : (
                <div className="flex gap-2 mt-1">
                  <input
                    type="date"
                    value={dateInput}
                    min={new Date().toLocaleDateString('en-CA')}
                    onChange={(e) => setDateInput(e.target.value)}
                    className="flex-1 px-3 py-3 text-white text-sm focus:outline-none"
                    style={{
                      background: 'rgba(0,0,0,0.3)',
                      border: '1px solid rgba(255,255,255,0.08)',
                      borderRadius: '2px',
                    }}
                    onFocus={(e) => { e.currentTarget.style.borderColor = 'rgba(239,68,68,0.6)'; }}
                    onBlur={(e) => { e.currentTarget.style.borderColor = 'rgba(255,255,255,0.08)'; }}
                    ref={dateRef}
                  />
                  <button
                    onClick={() => tryAdd(new Date(`${dateInput}T00:00:00`))}
                    disabled={!dateInput}
                    className="px-5 py-3 text-[11px] font-bold uppercase active:scale-[0.97] transition-all disabled:opacity-40"
                    style={{
                      background: 'linear-gradient(135deg, #fff 0%, #e0e0e0 100%)',
                      color: '#000',
                      borderRadius: '2px',
                      letterSpacing: '0.2em',
                      boxShadow: '0 4px 14px rgba(255,255,255,0.1)',
                    }}
                  >
                    Schedule
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {conflict && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center px-5"
          onClick={() => setConflict(null)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="workouts-add-conflict-title"
        >
          <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
          <div
            ref={conflictTrapRef}
            className="relative w-full max-w-sm overflow-hidden"
            style={{
              background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
              borderRadius: '2px',
              boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Red accent line */}
            <div className="h-[3px]" style={{ background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.25), transparent)' }} />
            {/* Ambient red spotlight */}
            <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.08) 0%, transparent 60%)', filter: 'blur(40px)' }} />

            <div className="relative p-6">
              <p className="text-[11px] uppercase font-light mb-2" style={{ letterSpacing: '0.3em', color: 'rgba(239,68,68,0.8)' }}>Warning</p>
              <h3 id="workouts-add-conflict-title" className="text-[22px] font-black text-white tracking-tight mb-3" style={{ fontFamily: 'system-ui', lineHeight: '0.95' }}>OVERWRITE<br/>WORKOUT?</h3>
              <p className="text-[12px] text-white/50 font-light leading-relaxed mb-3">
                This will replace the current workout on:
              </p>
              <div className="flex items-start gap-2 mb-5">
                <div className="w-1.5 h-1.5 rounded-full bg-wf-red mt-1.5 shrink-0" />
                <div>
                  <span className="text-sm font-semibold text-wf-red">{conflict.dayName}</span>
                  <span className="text-xs text-white/50 ml-1">({conflict.workoutName})</span>
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => setConflict(null)}
                  className="flex-1 py-3 text-[11px] font-bold uppercase active:scale-[0.97] transition-all border"
                  style={{
                    background: 'transparent',
                    borderColor: 'rgba(255,255,255,0.15)',
                    color: 'rgba(255,255,255,0.5)',
                    borderRadius: '2px',
                    letterSpacing: '0.2em',
                  }}
                >
                  Cancel
                </button>
                <button
                  onClick={() => onAdd(conflict.entry)}
                  className="flex-1 py-3 text-[11px] font-bold uppercase active:scale-[0.97] transition-all"
                  style={{
                    background: 'linear-gradient(135deg, #ef4444 0%, #b91c1c 100%)',
                    color: '#fff',
                    borderRadius: '2px',
                    letterSpacing: '0.2em',
                    boxShadow: '0 4px 14px rgba(239,68,68,0.25)',
                  }}
                >
                  Overwrite
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
