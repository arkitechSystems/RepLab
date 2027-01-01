import { createPortal } from 'react-dom';
import { PlateCalculatorPanel, usePlateCalculator } from './PlateCalculatorPanel';

// The plate calculator as a pop-up, for workout sessions and Featured
// Workouts. Opens loaded with the set's weight (long-press the weight box or
// tap the plate button in the card header). The calculator itself is
// PlateCalculatorPanel, shared with the Utilities page; only the pop-up frame
// and its Use / Cancel buttons live here.

export default function PlateCalculatorModal({ open, preloadWeight = 0, restoreState = null, defaults = null, onUse, onApplyToFirstUncompleted, onPersist, onClose }) {
  const calc = usePlateCalculator({ open, preloadWeight, restoreState, defaults, onPersist });
  const { target, valid, persist } = calc;

  if (!open) return null;

  // Any exit persists first (Use, Apply, X, Cancel, backdrop tap) so however
  // the user leaves the calc, this card reopens with the same weight loaded.
  const handleClose = () => {
    persist();
    if (onClose) onClose();
  };

  // Use is only allowed for a real load (not empty / 0 / below the bar) —
  // "Use 0 lbs" used to write 0 into this set and every later one.
  const canUse = valid && Number(target) > 0;
  const handleUse = () => {
    if (!canUse) return;
    persist();
    if (onUse) onUse(Number(target));
    if (onClose) onClose();
  };

  // Portal to document.body so the modal renders ABOVE the floating rest
  // timer (z-50) and the full-screen exercise overlay (z-[90]). Inline
  // rendering left it at z-50 in the same context as the rest timer, where
  // DOM order made the later-rendered rest timer paint over the modal.
  // Guard against transient HMR / SSR states where document.body is not ready.
  if (typeof document === 'undefined' || !document.body) return null;
  return createPortal(
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center px-4 py-6"
      onClick={handleClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="plate-calc-modal-title"
    >
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
      <div
        className="relative w-full max-w-sm overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
          borderRadius: '2px',
          boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
          maxHeight: 'calc(100vh - 80px)',
        }}
      >
        <div className="h-[3px] shrink-0" style={{ background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.25), transparent)' }} />
        <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.10) 0%, transparent 60%)', filter: 'blur(40px)' }} />

        {/* Close X — absolute so it doesn't disturb the title row */}
        <button
          onClick={handleClose}
          aria-label="Close"
          className="absolute top-3 right-3 z-10 text-wf-gray-400 active:opacity-70"
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>

        {/* Body — scrolls if content exceeds modal height. */}
        <div className="relative flex-1 overflow-y-auto p-5 pt-4">
          <PlateCalculatorPanel calc={calc} titleId="plate-calc-modal-title" onApply={onApplyToFirstUncompleted} />
        </div>

        {/* Footer — Use button + Cancel */}
        <div className="relative px-4 pb-4 pt-2 space-y-2 shrink-0 border-t border-white/5">
          <button
            onClick={handleUse}
            disabled={!canUse}
            className="w-full text-white font-bold uppercase active:scale-[0.98] transition-all disabled:opacity-40 disabled:active:scale-100"
            style={{
              letterSpacing: '0.15em',
              fontSize: '11px',
              padding: '14px',
              borderRadius: '2px',
              background: 'linear-gradient(135deg, rgba(239,68,68,0.9) 0%, rgba(220,38,38,0.9) 100%)',
              boxShadow: '0 4px 14px rgba(239,68,68,0.35), inset 0 1px 0 rgba(255,255,255,0.15)',
            }}
          >
            Use {Number(target) || 0} lbs
          </button>
          <button
            onClick={handleClose}
            className="w-full font-bold uppercase active:scale-[0.98] transition-all border border-white/15"
            style={{
              letterSpacing: '0.15em',
              fontSize: '11px',
              padding: '14px',
              borderRadius: '2px',
              background: 'rgba(255,255,255,0.04)',
              color: 'rgba(255,255,255,0.85)',
            }}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
