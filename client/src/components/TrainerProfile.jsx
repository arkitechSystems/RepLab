import { useState, useRef } from 'react';
import { flushSync } from 'react-dom';
import StickyHeader from './StickyHeader';
import { TC, TC_SLAB, eb, Ico, I, Grain, Edge, Avatar, Verified, Tag, SecHead } from './trainerUi';
import TrainerRequestButton from './TrainerRequestButton';

// Social icon SVGs
const SOCIAL_ICONS = {
  instagram: (
    <svg className="w-4 h-4 text-wf-gray-400" viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 100 12.324 6.162 6.162 0 000-12.324zM12 16a4 4 0 110-8 4 4 0 010 8zm6.406-11.845a1.44 1.44 0 100 2.881 1.44 1.44 0 000-2.881z" />
    </svg>
  ),
  youtube: (
    <svg className="w-4 h-4 text-wf-gray-400" viewBox="0 0 24 24" fill="currentColor">
      <path d="M23.498 6.186a3.016 3.016 0 00-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 00.502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 002.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 002.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
    </svg>
  ),
  x: (
    <svg className="w-4 h-4 text-wf-gray-400" viewBox="0 0 24 24" fill="currentColor">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  ),
};

export default function TrainerProfile({
  trainer,
  bioExpanded,
  setBioExpanded,
  expandedWorkoutCard,
  setExpandedWorkoutCard,
  onBack,
  onPreviewWorkout,
  onAddToday,
  onChooseDate,
  showAddDatePicker,
  setShowAddDatePicker,
  addDateInput,
  setAddDateInput,
  onAddDate,
  addConflictInfo,
  setAddConflictInfo,
  onApplyAddWorkout,
}) {
  // Trainers come from the database (GET /trainers); profile fields a
  // trainer hasn't filled in yet may be empty, and none have workouts yet.
  const t = trainer;
  const stats = t.stats || {};
  const tags = t.tags || [];
  const workouts = t.workouts || [];
  const socialKeys = t.socials ? Object.keys(t.socials).filter((k) => t.socials[k] && SOCIAL_ICONS[k]) : [];
  const trainerDateRef = useRef(null);

  // Same black "Monolith" look as the Trainer Central directory
  // (components/trainerUi.jsx).
  const statCell = (value, label, icon) => (
    <div style={{ flex: 1, textAlign: 'center' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5, fontFamily: TC.mono, fontSize: 18, fontWeight: 700, color: '#fff' }}>
        {icon}{value}
      </div>
      <div style={{ ...eb(TC.dim, 8), marginTop: 6 }}>{label}</div>
    </div>
  );
  const pillBtn = (primary) => ({
    flex: 1, height: 46, borderRadius: 100, fontFamily: TC.inter, fontSize: 11, fontWeight: 700,
    letterSpacing: '0.14em', textTransform: 'uppercase', cursor: 'pointer',
    background: primary ? '#fff' : 'transparent', color: primary ? '#000' : '#fff',
    border: primary ? 'none' : `1px solid ${TC.line2}`,
  });
  const rowCard = {
    position: 'relative', overflow: 'hidden', borderRadius: 18,
    background: 'linear-gradient(180deg, #1a1a1d 0%, #111113 100%)',
    border: `1px solid ${TC.line}`, boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.06), 0 10px 24px rgba(0,0,0,0.35)',
  };

  return (
    <div style={{ background: '#000', minHeight: '100vh', color: '#fff', fontFamily: TC.inter }}>
      <StickyHeader title="TRAINER CENTRAL" titleStyle={{ fontSize: '26.4px' }} />

      <div style={{ padding: '0 16px 140px' }}>
        <button onClick={onBack} style={{ ...eb(TC.mute, 9), display: 'inline-flex', alignItems: 'center', gap: 4, background: 'none', border: 'none', padding: '0 0 14px', cursor: 'pointer' }}>
          <Ico d={I.back} s={12} />Trainer Central
        </button>

        {/* Profile slab */}
        <div className="tc-rise" style={{ position: 'relative', overflow: 'hidden', borderRadius: 22, background: TC_SLAB, border: `1px solid ${TC.line2}`, boxShadow: '0 20px 40px rgba(0,0,0,0.6), inset 0 1px 0 rgba(255,255,255,0.14)' }}>
          <Grain r={22} /><Edge /><span className="tc-shine" />
          <div style={{ position: 'absolute', top: -80, left: '50%', transform: 'translateX(-50%)', width: 300, height: 300, background: 'radial-gradient(closest-side, rgba(239,68,68,0.18), transparent)', pointerEvents: 'none' }} />

          <div style={{ position: 'relative', padding: '26px 20px 20px', display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center' }}>
            {t.featured && (
              <span style={{ ...eb('#fff', 8.5), display: 'flex', alignItems: 'center', gap: 7, marginBottom: 14 }}>
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: TC.red, boxShadow: `0 0 8px ${TC.red}` }} />Featured
              </span>
            )}
            <Avatar t={t} size={112} ring spin />
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 14 }}>
              <h2 style={{ fontFamily: TC.inter, fontSize: 26, fontWeight: 900, letterSpacing: '-0.025em', color: '#fff', margin: 0 }}>{t.name}</h2>
              <Verified s={16} />
            </div>
            <div style={{ fontSize: 13, color: TC.mute, marginTop: 5, lineHeight: 1.4 }}>{t.title}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: TC.mute }}>
                <Ico d={I.pin} s={12} />{t.location || 'Online'}
              </span>
              <span style={{ ...eb(t.acceptingClients !== false ? 'rgba(255,255,255,0.65)' : TC.dim, 8), display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 5, height: 5, borderRadius: '50%', background: t.acceptingClients !== false ? TC.green : 'rgba(255,255,255,0.25)' }} />
                {t.acceptingClients !== false ? 'Taking clients' : 'Waitlist'}
              </span>
            </div>

            {/* Request to train (optional note first). */}
            <div style={{ width: '100%', marginTop: 16 }}>
              <TrainerRequestButton trainer={t} variant="full" />
            </div>

            {socialKeys.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 16 }}>
                {socialKeys.map((key) => (
                  <a key={key} href={t.socials[key]} aria-label={key} style={{ width: 34, height: 34, borderRadius: '50%', border: `1px solid ${TC.line2}`, background: 'rgba(255,255,255,0.04)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    {SOCIAL_ICONS[key]}
                  </a>
                ))}
              </div>
            )}
          </div>

          {/* Stats */}
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center', padding: '16px 8px', borderTop: `1px solid ${TC.line}` }}>
            {statCell(stats.years || '—', 'Years')}
            <div style={{ width: 1, height: 30, background: TC.line }} />
            {statCell(stats.clients || '—', 'Clients')}
            <div style={{ width: 1, height: 30, background: TC.line }} />
            {statCell(stats.rating ? Number(stats.rating).toFixed(1) : '—', `Rating${stats.reviews ? ` (${stats.reviews})` : ''}`, <Ico d={I.star} s={14} fill="#fff" />)}
          </div>

          {/* Specialties */}
          {tags.length > 0 && (
            <div style={{ position: 'relative', display: 'flex', flexWrap: 'wrap', gap: 6, padding: '14px 20px', borderTop: `1px solid ${TC.line}` }}>
              {tags.map((tag) => <Tag key={tag}>{tag}</Tag>)}
            </div>
          )}
        </div>

        {/* About */}
        {(t.credentials || t.bio) && (
          <>
            <SecHead label="About" />
            <div style={{ ...rowCard, padding: 16 }}>
              {t.credentials && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: t.bio ? 12 : 0 }}>
                  <Ico d={I.shield} s={16} c={TC.green} />
                  <span style={{ fontSize: 12, fontWeight: 600, color: TC.green }}>{t.credentials}</span>
                </div>
              )}
              {t.bio && (
                <>
                  <div style={{ position: 'relative', ...(bioExpanded ? {} : { maxHeight: '4.4em', overflow: 'hidden' }) }}>
                    <p style={{ fontSize: 13.5, color: 'rgba(255,255,255,0.7)', lineHeight: 1.6, margin: 0 }}>{t.bio}</p>
                    {!bioExpanded && <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 28, background: 'linear-gradient(to top, #141416, transparent)' }} />}
                  </div>
                  <button onClick={() => setBioExpanded(!bioExpanded)} style={{ ...eb('rgba(255,255,255,0.7)', 8.5), background: 'none', border: 'none', padding: 0, marginTop: 10, cursor: 'pointer' }}>
                    {bioExpanded ? 'Show less' : 'Read more'}
                  </button>
                </>
              )}
            </div>
          </>
        )}

        {/* Community counter */}
        {stats.communityWorkouts > 0 && (
          <div style={{ ...rowCard, marginTop: 10, padding: 14, display: 'flex', alignItems: 'center', gap: 13 }}>
            <span style={{ width: 44, height: 44, borderRadius: 13, flexShrink: 0, background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: TC.red }}>
              <Ico d={I.flame} s={19} />
            </span>
            <div>
              <div style={{ fontFamily: TC.mono, fontSize: 18, fontWeight: 700, color: '#fff' }}>{stats.communityWorkouts.toLocaleString()}</div>
              <div style={{ ...eb(TC.dim, 8), marginTop: 4 }}>Workouts completed by community</div>
            </div>
          </div>
        )}

        {/* Workouts */}
        <SecHead label="Workouts" right={workouts.length ? `${workouts.length}` : null} />

        {workouts.length === 0 && (
          <div style={{ textAlign: 'center', padding: '30px 20px', borderRadius: 18, border: '1.5px dashed rgba(255,255,255,0.12)', fontSize: 13, color: TC.mute }}>
            {t.name} hasn't posted any workouts yet.
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {workouts.map((workout, wIdx) => {
            const workoutKey = workout.id;
            const isExpanded = expandedWorkoutCard === workoutKey;
            const exercises = workout.exercises || [];
            const templateObj = {
              id: `__${workout.id}__`,
              name: workout.name,
              description: workout.description,
              trainerName: t.name,
              exercises,
              isRest: false,
            };
            const meta = (icon, text) => text ? (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: TC.mute, whiteSpace: 'nowrap' }}>
                <Ico d={icon} s={12} />{text}
              </span>
            ) : null;

            return (
              <div key={workout.id} className="tc-rise" style={{ ...rowCard, animationDelay: `${wIdx * 50}ms` }}>
                <div style={{ padding: 16 }}>
                  {/* Header — tap to expand */}
                  <div style={{ cursor: 'pointer' }} onClick={() => setExpandedWorkoutCard(isExpanded ? null : workoutKey)}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span style={{ flex: 1, minWidth: 0, fontFamily: TC.inter, fontSize: 16, fontWeight: 800, letterSpacing: '-0.015em', color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{workout.name}</span>
                      {workout.difficulty && <Tag>{workout.difficulty}</Tag>}
                      <span style={{ color: TC.mute, display: 'flex', transform: isExpanded ? 'rotate(180deg)' : 'none', transition: 'transform .15s' }}>
                        <Ico d={I.down} s={15} />
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 8, flexWrap: 'wrap' }}>
                      {meta(I.clock, workout.duration)}
                      {meta(I.flame, workout.calories)}
                      {meta(I.list, `${exercises.length} exercises`)}
                    </div>
                  </div>

                  {/* Exercise list */}
                  {isExpanded && (
                    <>
                      <div style={{ borderTop: `1px solid ${TC.line}`, marginTop: 14, paddingTop: 12 }}>
                        <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                          <span style={{ ...eb(TC.dim, 8), flex: 1 }}>Exercise</span>
                          <span style={{ ...eb(TC.dim, 8), width: 40, textAlign: 'center' }}>Sets</span>
                          <span style={{ ...eb(TC.dim, 8), width: 56, textAlign: 'center' }}>Reps</span>
                        </div>
                        {exercises.map((ex) => (
                          <div key={ex.name} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0' }}>
                            <span style={{ flex: 1, fontSize: 13.5, color: 'rgba(255,255,255,0.8)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{ex.name}</span>
                            <span style={{ width: 40, textAlign: 'center', fontFamily: TC.mono, fontSize: 13, color: TC.mute }}>{(ex.sets || []).length}</span>
                            <span style={{ width: 56, textAlign: 'center', fontFamily: TC.mono, fontSize: 13, color: TC.mute }}>{ex.repRange}</span>
                          </div>
                        ))}
                      </div>
                      <button onClick={() => onPreviewWorkout(templateObj)} style={{ ...pillBtn(false), width: '100%', marginTop: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                        <Ico d={I.eye} s={15} />Preview
                      </button>
                    </>
                  )}

                  {/* Add to calendar */}
                  {!showAddDatePicker ? (
                    <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
                      <button onClick={() => onAddToday(workout)} style={pillBtn(true)}>Add to Today</button>
                      <button
                        onClick={() => {
                          // flushSync mounts the input inside the user-gesture window
                          // so showPicker() actually opens the native calendar.
                          flushSync(() => setShowAddDatePicker(true));
                          const el = trainerDateRef.current;
                          if (el) {
                            el.focus();
                            try { el.showPicker?.(); } catch {}
                          }
                        }}
                        style={pillBtn(false)}
                      >
                        Choose Date
                      </button>
                    </div>
                  ) : (
                    <div style={{ position: 'relative', marginTop: 14 }}>
                      <button
                        onClick={() => { setShowAddDatePicker(false); setAddDateInput(''); }}
                        aria-label="Cancel date selection"
                        style={{ position: 'absolute', top: -6, right: -6, width: 24, height: 24, borderRadius: '50%', background: 'rgba(255,255,255,0.1)', border: 'none', color: TC.mute, display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1 }}
                      >
                        <Ico d={I.x} s={12} />
                      </button>
                      <div style={{ display: 'flex', gap: 8, paddingTop: 16 }}>
                        <input
                          type="date"
                          value={addDateInput}
                          min={new Date().toISOString().slice(0, 10)}
                          onChange={(e) => setAddDateInput(e.target.value)}
                          ref={trainerDateRef}
                          style={{ flex: 1, minWidth: 0, height: 46, borderRadius: 14, background: '#111113', border: `1px solid ${TC.line2}`, color: '#fff', padding: '0 12px', fontFamily: TC.inter, fontSize: 16, outline: 'none', colorScheme: 'dark' }}
                        />
                        <button onClick={() => onAddDate(workout)} disabled={!addDateInput} style={{ ...pillBtn(true), flex: '0 0 auto', padding: '0 20px', opacity: addDateInput ? 1 : 0.4 }}>
                          Schedule
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {/* Conflict modal */}
      {addConflictInfo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center px-5" onClick={() => setAddConflictInfo(null)}>
          <div className="absolute inset-0 bg-black/70" />
          <div
            className="relative w-full max-w-sm bg-wf-gray-900 border border-white/10 rounded-2xl p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-black text-white mb-2">Overwrite existing workout?</h3>
            <p className="text-wf-gray-400 text-sm mb-3">This will replace the current workout on:</p>
            <p className="text-sm font-semibold text-wf-red flex items-center gap-2 mb-5">
              <span className="w-1.5 h-1.5 rounded-full bg-wf-red" />
              {addConflictInfo.dayName}
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => setAddConflictInfo(null)}
                className="flex-1 glass-card text-white font-semibold py-3 rounded-xl text-sm active:scale-[0.98] transition-all"
              >
                Cancel
              </button>
              <button
                onClick={() => onApplyAddWorkout(addConflictInfo.entry)}
                className="flex-1 bg-wf-red/90 hover:bg-wf-red text-white font-semibold py-3 rounded-xl text-sm active:scale-[0.98] transition-all"
              >
                Overwrite
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
