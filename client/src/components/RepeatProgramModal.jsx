import { createPortal } from 'react-dom';
import useFocusTrap from '../hooks/useFocusTrap';

// Asked when a user starts a guided program they've already finished: which
// numbers to show as each set's goal. onPick('best' | 'first').
export default function RepeatProgramModal({ open, saving = false, onPick, onCancel }) {
  const trapRef = useFocusTrap(open);
  if (!open) return null;
  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center px-5"
      onClick={onCancel}
      role="dialog"
      aria-modal="true"
      aria-labelledby="repeat-program-title"
    >
      <div className="absolute inset-0 bg-black/70" />
      <div
        ref={trapRef}
        className="relative w-full max-w-sm bg-wf-gray-900 border border-white/10 rounded-2xl p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="repeat-program-title" className="text-base font-bold text-white text-center mb-2">You've completed this program before</h3>
        <p className="text-wf-gray-400 text-sm text-center mb-5">
          Would you like your goal weight and reps to be your best PR for each set, or your actual weight and reps from your first time completing each workout?
        </p>
        <div className="flex flex-col gap-2">
          <button onClick={() => onPick('best')} disabled={saving} className="w-full btn-create py-3 active:scale-[0.98] transition-all disabled:opacity-50">
            Best PR for Each Set
          </button>
          <button onClick={() => onPick('first')} disabled={saving} className="w-full py-3 rounded-xl border border-white/20 text-white text-sm font-semibold active:scale-[0.98] transition-all disabled:opacity-50">
            My First-Time Numbers
          </button>
          <button onClick={onCancel} className="w-full text-wf-gray-400 font-medium py-2 text-sm active:opacity-70 transition-all">
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
