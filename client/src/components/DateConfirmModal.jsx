import { createPortal } from 'react-dom';
import { format } from 'date-fns';
import useFocusTrap from '../hooks/useFocusTrap';

// "Different Date": asked before starting a workout scheduled for another day.
// Shared by the regular workout session and the Featured guided session.
export default function DateConfirmModal({ open, date, onStart, onCancel }) {
  const trapRef = useFocusTrap(open);
  if (!open || !date) return null;
  const [y, m, d] = date.split('-').map(Number); // local date, not UTC
  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center px-5"
      onClick={onCancel}
      role="dialog"
      aria-modal="true"
      aria-labelledby="ws-date-confirm-title"
    >
      <div className="absolute inset-0 bg-black/70" />
      <div
        ref={trapRef}
        className="relative w-full max-w-xs bg-wf-gray-900 border border-white/10 rounded-2xl p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="ws-date-confirm-title" className="text-base font-bold text-white text-center mb-1">Different Date</h3>
        <p className="text-wf-gray-400 text-sm text-center mb-5">
          This workout is scheduled for {format(new Date(y, m - 1, d), 'MMMM d, yyyy')}. Are you sure you want to start it now?
        </p>
        <div className="flex flex-col gap-2">
          <button onClick={onStart} className="w-full btn-create py-3 active:scale-[0.98] transition-all">
            Start Anyway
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
