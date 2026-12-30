import { createPortal } from 'react-dom';
import useFocusTrap from '../hooks/useFocusTrap';

// Shown once, before a user's first Week 2 (or later) workout of the Featured
// program: from here on the goals are their own numbers.
export default function WeekTwoGoalsModal({ open, onStart }) {
  const trapRef = useFocusTrap(open);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-center justify-center px-5" role="dialog" aria-modal="true" aria-labelledby="week-two-goals-title">
      <div className="absolute inset-0 bg-black/70" />
      <div ref={trapRef} className="relative w-full max-w-xs bg-wf-gray-900 border border-white/10 rounded-2xl p-5 shadow-2xl">
        <h3 id="week-two-goals-title" className="text-base font-bold text-white text-center mb-2">Your New Goals</h3>
        <p className="text-wf-gray-400 text-sm text-center mb-3">
          From now on, your goal weight and reps will be your personal best for each set from the previous weeks.
        </p>
        <p className="text-wf-gray-400 text-sm text-center mb-5">
          They're already filled in. If you hit them, just check off the set. If you don't, or you beat them, change the numbers first.
        </p>
        <button onClick={onStart} className="w-full btn-create py-3 active:scale-[0.98] transition-all">
          Let's Go
        </button>
      </div>
    </div>,
    document.body
  );
}
