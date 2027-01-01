import { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useExercises } from '../hooks/useExercises';
import LoadingSpinnerOverlay from '../components/LoadingSpinnerOverlay';
import { compareExerciseNames, exerciseDetailUrl } from '../utils/exerciseOrder';
import { searchExercises, CLOSEST_MATCHES_LABEL } from '../utils/exerciseSearch';
import { savedFirst } from '../utils/savedExercises';

// Equipment derivation from the tags array. The master library doesn't have
// a dedicated equipment column — instead each exercise carries a tags array
// where equipment-flavored tags (barbell, dumbbell, cable, machine, etc.)
// live alongside other descriptors. Library row cards render a single
// equipment label after the muscle group; getEquipment finds the first tag
// that matches a known equipment keyword. Substring match so tag values
// like "barbell-row" or "Dumbbell Only" still resolve. Returns null when
// the exercise has no equipment tag (rare — usually bodyweight-only
// exercises that just lack the tag).
const EQUIPMENT_KEYWORDS = ['barbell', 'dumbbell', 'cable', 'machine', 'bodyweight', 'kettlebell', 'band', 'smith'];
function getEquipment(tags) {
  if (!Array.isArray(tags)) return null;
  for (const t of tags) {
    const lower = String(t).toLowerCase();
    if (EQUIPMENT_KEYWORDS.some((kw) => lower.includes(kw))) return t;
  }
  return null;
}

export default function ExerciseLibrary() {
  const navigate = useNavigate();
  const { exercises, muscleGroups, loading } = useExercises();
  const [search, setSearch] = useState('');
  const [selectedMuscle, setSelectedMuscle] = useState('');
  // Hide the stat strip while the search field is in focus OR carries text,
  // freeing vertical space for results. Restored when blurred AND empty.
  const [searchFocused, setSearchFocused] = useState(false);

  // Special pseudo-muscle value that filters the list to the user's custom
  // exercises only (everything else hides customs to keep the master-library
  // browse view clean). Driven by the "Custom" pill in the filter row and
  // by tapping the Custom stat-strip card.
  const CUSTOM_FILTER = 'custom';
  // Pseudo-muscle for the "Saved" pill: the user's bookmarked exercises,
  // master and custom alike.
  const SAVED_FILTER = 'saved';

  // Search results come back as { list, closest }: `list` is what's shown
  // (search matches, or the whole filtered library), `closest` the
  // spelling-fallback rows shown under "Closest matches" when fewer than 3
  // exercises match.
  const { list: filtered, closest } = useMemo(() => {
    // Default: master library only — exclude user-created custom exercises.
    // The "Custom" stat card inverts this to show ONLY the user's own
    // custom exercises. Per-muscle pills also stay master-only since
    // customs don't belong to a single global muscle group in the same
    // canonical sense.
    const showOnlyCustom = selectedMuscle === CUSTOM_FILTER;
    const showOnlySaved = selectedMuscle === SAVED_FILTER;
    // hiddenFromLibrary: program-only variants kept in the DB for their
    // programs but not listed here.
    let result = (exercises || []).filter((e) => !e.hiddenFromLibrary && (
      showOnlySaved ? e.isFavorite : (showOnlyCustom ? e.isCustom : !e.isCustom)
    ));
    if (selectedMuscle && !showOnlyCustom && !showOnlySaved) {
      result = result.filter(e => e.muscle === selectedMuscle);
    }
    // The user's saved (bookmarked) exercises are pinned first, then the
    // rest; each part alphabetical, numbered names last (see
    // utils/exerciseOrder). Muscle groups below preserve this order, so a
    // muscle filter shows its pinned exercises first too. Pins are per user
    // (isFavorite) and never change the master library order.
    const sorted = result.sort((a, b) =>
      (b.isFavorite ? 1 : 0) - (a.isFavorite ? 1 : 0) || compareExerciseNames(a.name, b.name)
    );
    // Deduplicate by name (after sorting, so a saved copy wins)
    const seen = new Set();
    const unique = sorted.filter(e => {
      if (seen.has(e.name)) return false;
      seen.add(e.name);
      return true;
    });
    if (!search.trim()) return { list: unique, closest: [] };
    // Search within the current filter (abbreviations + misspellings, see
    // utils/exerciseSearch): best matches first, saved first within that.
    const { matches, suggestions } = searchExercises(unique, search);
    return { list: savedFirst(matches), closest: suggestions };
  }, [exercises, search, selectedMuscle]);

  // Group by muscle for display when not searching: [[title, exercises], ...].
  // Sections follow the pill order (most popular first); groups only customs
  // use go last. In the All view the user's saved exercises get their own
  // "Saved" section at the very top (A–Z) and are left out of the muscle
  // sections below. With a muscle filter there's one section, and `filtered`
  // already puts its saved exercises first.
  const grouped = useMemo(() => {
    if (search.trim()) return null;
    const pinSaved = !selectedMuscle;
    const saved = pinSaved ? filtered.filter((e) => e.isFavorite) : [];
    const groups = {};
    for (const ex of filtered) {
      if (pinSaved && ex.isFavorite) continue;
      if (!groups[ex.muscle]) groups[ex.muscle] = [];
      groups[ex.muscle].push(ex);
    }
    const rank = (m) => {
      const i = (muscleGroups || []).indexOf(m);
      return i === -1 ? Infinity : i;
    };
    const sections = Object.entries(groups).sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
    return saved.length ? [['Saved', saved], ...sections] : sections;
  }, [filtered, search, selectedMuscle, muscleGroups]);

  // Detail URLs of the current list, in the order it's shown, handed to the
  // detail page so its ‹ › arrows step through exactly what's listed here
  // (current filter/search included).
  const navList = useMemo(
    () => (grouped ? grouped.flatMap(([, exs]) => exs) : [...filtered, ...closest]).map((e) => exerciseDetailUrl(e.name)),
    [grouped, filtered, closest]
  );

  // ── Tactile theme tokens ──
  const LB_CARD = 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)';
  const LB_BORDER = '1px solid rgba(255,255,255,0.06)';
  const LB_HAIRLINE = '1px solid rgba(255,255,255,0.06)';
  const LB_INPUT = '1px solid rgba(255,255,255,0.08)';
  const RED = '#ef4444';
  const MONO = "'JetBrains Mono', ui-monospace, monospace"; // mono labels; falls back to system mono if not loaded

  // counts for the stat strip
  const exerciseCount = filtered.length;
  const groupCount = (muscleGroups || []).length;
  const customCount = (exercises || []).filter((e) => e.isCustom).length;

  // shared row renderer so search + grouped views stay identical. Every row
  // is tappable now: static (hand-authored) exercises route to their canonical
  // slug; everything else falls back to slugify(name) and ExerciseDetail's
  // master-library fallback path builds the page from there.
  // Card layout is exercise name on top, "muscle · equipment" meta line on
  // bottom — the old tag-chip row is gone per design feedback. The showMuscle
  // arg is kept for backward call-site compat but is no longer consulted;
  // muscle group renders on every card unconditionally because the bottom
  // meta line is a single line of text per the spec.
  const renderRow = (ex, _showMuscle) => {
    const detailUrl = exerciseDetailUrl(ex.name);
    const equipment = getEquipment(ex.tags);
    const metaStyle = { fontFamily: MONO, fontSize: 9, letterSpacing: '0.2em', color: 'rgba(255,255,255,0.45)', textTransform: 'uppercase' };
    return (
      <button
        key={ex.id}
        onClick={() => navigate(detailUrl, { state: { navList } })}
        className="active:scale-[0.98] transition-transform"
        style={{
          width: '100%', textAlign: 'left', position: 'relative', overflow: 'hidden',
          borderRadius: 2, padding: '13px 14px', display: 'flex', alignItems: 'center', gap: 12,
          background: LB_CARD, border: LB_BORDER, boxShadow: '0 8px 30px rgba(0,0,0,0.4), 0 2px 8px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.04)',
          cursor: 'pointer',
        }}
      >
        {ex.isCustom && <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 2.5, background: RED }} />}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <span style={{ fontSize: 14.5, fontWeight: 600, color: '#fff', letterSpacing: '-0.012em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{ex.name}</span>
            {ex.isCustom && (
              <span style={{ fontFamily: MONO, fontSize: 8, letterSpacing: '0.2em', padding: '2px 6px', borderRadius: 100, background: 'rgba(239,68,68,0.14)', color: '#f5a3a3', textTransform: 'uppercase', border: '1px solid rgba(239,68,68,0.25)', flexShrink: 0 }}>Custom</span>
            )}
          </div>
          {/* Meta line: muscle group · equipment. Single line of text, no
              tag chips. Equipment falls back to nothing when the exercise
              has no equipment-flavored tag (most often bodyweight-only). */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 7 }}>
            {ex.muscle && <span style={metaStyle}>{ex.muscle}</span>}
            {ex.muscle && equipment && <span style={{ color: 'rgba(255,255,255,0.2)' }}>·</span>}
            {equipment && <span style={metaStyle}>{equipment}</span>}
          </div>
        </div>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.35)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}><path d="M9 5l7 7-7 7" /></svg>
      </button>
    );
  };

  return (
    <div style={{ minHeight: '100vh', color: '#fff' }} className="pb-24">
      {/* ── Header ── */}
      <div style={{ padding: '20px 20px 0' }}>
        {/* back pill */}
        <button
          onClick={() => navigate('/utilities')}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 12px 7px 9px', borderRadius: 100, background: 'rgba(255,255,255,0.04)', border: LB_INPUT, color: 'rgba(255,255,255,0.7)', fontSize: 11.5, fontWeight: 600, letterSpacing: '0.02em', marginBottom: 18 }}
          className="active:scale-95 transition-transform"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 19l-7-7 7-7" /></svg>
          Utilities
        </button>

        {/* Title block. Read-only browse/filter surface — exercise
            creation happens in the workout-building flow, not here. */}
        <div>
          <div style={{ fontFamily: MONO, fontSize: 9.5, letterSpacing: '0.32em', color: RED, textTransform: 'uppercase' }}>Library</div>
          <h1 style={{ fontSize: 32, fontWeight: 800, color: '#fff', margin: '8px 0 0', letterSpacing: '-0.028em', lineHeight: 0.98, whiteSpace: 'nowrap' }}>Exercise Library</h1>
        </div>
      </div>

      {/* ── Count stat strip ── Hidden while the search field is in focus
          or carries text, so the user gets more vertical real estate for
          results once they engage with search. The Custom card is a
          tappable cell that flips the muscle filter to a special CUSTOM
          value; the rest of the cells are informational. */}
      {!(searchFocused || search.trim()) && (
        <div style={{ margin: '18px 16px 0' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', borderRadius: 2, padding: '13px 4px', background: 'rgba(255,255,255,0.03)', border: LB_BORDER }}>
            {[
              { n: exerciseCount, l: 'Exercises', onClick: null },
              { n: groupCount,    l: 'Groups',    onClick: null },
              { n: customCount,   l: 'Custom',    onClick: () => setSelectedMuscle(selectedMuscle === CUSTOM_FILTER ? '' : CUSTOM_FILTER) },
            ].map((s, i, arr) => {
              const isCustomCard = !!s.onClick;
              const selected = isCustomCard && selectedMuscle === CUSTOM_FILTER;
              return (
                <button
                  key={i}
                  type="button"
                  onClick={s.onClick || undefined}
                  disabled={!s.onClick}
                  className={isCustomCard ? 'active:scale-[0.97] transition-transform' : ''}
                  style={{
                    background: selected ? 'rgba(239,68,68,0.10)' : 'transparent',
                    border: 'none',
                    textAlign: 'center',
                    padding: '2px 8px',
                    borderRight: i < arr.length - 1 ? LB_HAIRLINE : 'none',
                    cursor: isCustomCard ? 'pointer' : 'default',
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: 22, color: selected ? '#ef4444' : '#fff', lineHeight: 1, letterSpacing: '-0.02em' }}>{s.n}</div>
                  <div style={{ fontSize: 10, color: selected ? 'rgba(239,68,68,0.85)' : 'rgba(255,255,255,0.5)', marginTop: 5 }}>{s.l}</div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Search ── */}
      <div style={{ margin: '16px 16px 0', position: 'relative' }}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.4)" strokeWidth="2" strokeLinecap="round" style={{ position: 'absolute', left: 14, top: '50%', transform: 'translateY(-50%)' }}><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></svg>
        <input
          type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search exercises…"
          onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)}
          style={{ width: '100%', boxSizing: 'border-box', borderRadius: 2, padding: '13px 14px 13px 40px', background: 'rgba(0,0,0,0.35)', border: LB_INPUT, color: '#fff', fontSize: 16, outline: 'none' }} // 16px: iOS Safari zooms into inputs under 16px
        />
        {search && (
          <button onClick={() => setSearch('')} aria-label="Clear" style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', width: 26, height: 26, borderRadius: '50%', background: 'rgba(255,255,255,0.06)', border: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.6)" strokeWidth="2.2" strokeLinecap="round"><path d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        )}
      </div>

      {/* ── Muscle pills ── "Saved" + "All" + every muscle group. Styled red
          (fill when selected, red-tinted border/text when not) so this filter
          row reads as distinct from the white/gray stat strip and search
          bar above it. The Custom filter lives on the stat-strip card
          only now — no separate "Custom" chip in this row. */}
      <div style={{ display: 'flex', gap: 8, overflowX: 'auto', padding: '16px 16px 4px' }} className="scrollbar-none">
        {['Saved', 'All', ...(muscleGroups || [])].map((g) => {
          const val = g === 'All' ? '' : g === 'Saved' ? SAVED_FILTER : g;
          const sel = selectedMuscle === val;
          return (
            <button
              key={g}
              onClick={() => setSelectedMuscle(sel ? '' : val)}
              style={{ flexShrink: 0, padding: '8px 15px', borderRadius: 100, fontSize: 11.5, fontWeight: 600, letterSpacing: '0.02em', background: sel ? RED : 'rgba(239,68,68,0.06)', color: sel ? '#fff' : 'rgba(239,68,68,0.85)', border: sel ? `1px solid ${RED}` : '1px solid rgba(239,68,68,0.22)', boxShadow: sel ? '0 4px 14px rgba(239,68,68,0.35)' : 'none' }}
              className="active:scale-[0.97] transition-all"
            >
              {g}
            </button>
          );
        })}
      </div>

      {/* ── Loading ── */}
      {loading && (
        <>
          <div style={{ padding: '8px 16px 0', display: 'flex', flexDirection: 'column', gap: 8 }}>
            {[...Array(6)].map((_, i) => <div key={i} className="glass-skeleton" style={{ borderRadius: 2, height: 64 }} />)}
          </div>
          <LoadingSpinnerOverlay />
        </>
      )}

      {/* ── Custom filter explainer ── Shown only when the Custom pill /
          stat card is active, so the user knows they're looking at THEIR
          exercises (not in the global RepLab library) and that the list
          comes from rows they authored themselves. */}
      {!loading && selectedMuscle === CUSTOM_FILTER && (
        <div style={{ padding: '16px 16px 0' }}>
          <p style={{ fontSize: 12.5, lineHeight: 1.5, color: 'rgba(255,255,255,0.55)', margin: 0 }}>
            These are exercises that you have created that aren't in the RepLab exercise library.
          </p>
        </div>
      )}

      {/* ── Saved empty state ── */}
      {!loading && selectedMuscle === SAVED_FILTER && !search.trim() && filtered.length === 0 && (
        <p style={{ textAlign: 'center', color: 'rgba(255,255,255,0.45)', fontSize: 13.5, lineHeight: 1.5, padding: '36px 32px 0', margin: 0 }}>
          Tap the bookmark on any exercise to save it here.
        </p>
      )}

      {/* ── Search results (flat) ── */}
      {!loading && search.trim() && (
        <div style={{ padding: '0 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '20px 4px 12px' }}>
            <span style={{ fontFamily: MONO, fontSize: 10, letterSpacing: '0.3em', color: 'rgba(255,255,255,0.55)', textTransform: 'uppercase' }}>{filtered.length} Results</span>
            <div style={{ flex: 1, height: 1, background: 'rgba(255,255,255,0.06)' }} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {filtered.map((ex) => renderRow(ex, true))}
          </div>
          {closest.length > 0 && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '20px 4px 12px' }}>
                <span style={{ fontFamily: MONO, fontSize: 10, letterSpacing: '0.3em', color: 'rgba(255,255,255,0.4)', textTransform: 'uppercase' }}>{CLOSEST_MATCHES_LABEL}</span>
                <div style={{ flex: 1, height: 1, background: 'rgba(255,255,255,0.06)' }} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {closest.map((ex) => renderRow(ex, true))}
              </div>
            </>
          )}
          {filtered.length === 0 && closest.length === 0 && <p style={{ textAlign: 'center', color: 'rgba(255,255,255,0.4)', fontSize: 14, padding: '32px 0' }}>No exercises found</p>}
        </div>
      )}

      {/* ── Grouped by muscle ── */}
      {!loading && !search.trim() && grouped && (
        <div style={{ padding: '0 16px' }}>
          {grouped.map(([muscle, exs]) => (
            <div key={muscle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '20px 4px 10px' }}>
                <span style={{ fontFamily: MONO, fontSize: 10, letterSpacing: '0.3em', color: 'rgba(255,255,255,0.55)', textTransform: 'uppercase' }}>{muscle}</span>
                <span style={{ fontFamily: MONO, fontSize: 9, letterSpacing: '0.2em', color: 'rgba(255,255,255,0.3)' }}>{String(exs.length).padStart(2, '0')}</span>
                <div style={{ flex: 1, height: 1, background: 'rgba(255,255,255,0.06)' }} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {exs.map((ex) => renderRow(ex, false))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
