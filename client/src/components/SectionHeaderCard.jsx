// Section header bar ("SECTION  Warm Up"). Shared by the workout session and
// the Featured guided session so section headers look the same everywhere.
// `action` sits at the right end (the ⋮ edit button in a workout session);
// extra props (pointer handlers, etc.) go on the card itself.
export default function SectionHeaderCard({ name, notes, action, style, ...rest }) {
  return (
    <div
      className="overflow-hidden"
      style={{
        borderRadius: '2px',
        background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
        boxShadow: '0 8px 24px rgba(0,0,0,0.4), inset 0 1px 0 rgba(255,255,255,0.04)',
        position: 'relative',
        ...style,
      }}
      {...rest}
    >
      {/* Red top accent bar */}
      <div style={{ height: '3px', background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.4), transparent)' }} />
      {/* Ambient red spotlight */}
      <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.08) 0%, transparent 60%)', filter: 'blur(40px)' }} />

      <div className="relative px-4 py-3">
        <div className="flex items-center gap-3">
          <span className="text-[9px] uppercase font-light" style={{ color: 'rgba(239,68,68,0.7)', letterSpacing: '0.3em' }}>Section</span>
          <span className="text-[16px] font-black text-white uppercase tracking-tight min-w-0 flex-1" style={{ fontFamily: 'system-ui' }}>{name}</span>
          {action}
        </div>
        {notes && (
          <p className="text-[11px] font-light mt-2" style={{ color: 'rgba(255,255,255,0.4)', lineHeight: 1.5 }}>{notes}</p>
        )}
      </div>
    </div>
  );
}
