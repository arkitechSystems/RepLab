// "Add +" on a workout's card: puts that one workout on the calendar.
// Shared by the workout library and the Featured program. Same look as the
// "+ Calendar" button on My Workouts cards (Workouts.jsx).
export default function AddButton({ name, onClick }) {
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      aria-label={`Add ${name} to calendar`}
      title="Add to calendar"
      // before: = a 44px-tall tap area around the smaller box
      className="relative shrink-0 active:scale-[0.97] transition-all text-white text-[10px] font-bold uppercase px-3 py-2 whitespace-nowrap before:absolute before:content-[''] before:inset-x-0 before:top-1/2 before:-translate-y-1/2 before:h-[44px]"
      style={{
        letterSpacing: '0.15em',
        borderRadius: '2px',
        background: 'linear-gradient(135deg, rgba(239,68,68,0.9) 0%, rgba(220,38,38,0.9) 100%)',
        boxShadow: '0 4px 14px rgba(239,68,68,0.35), inset 0 1px 0 rgba(255,255,255,0.15)',
      }}
    >
      Add +
    </button>
  );
}
