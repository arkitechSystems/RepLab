// The app's "Nike style" card (Profile, History): black gradient panel with
// a colored accent line, soft glow, small eyebrow and a heavy title.
export default function NikePanel({ accent = '#f97316', eyebrow, title, right, children, className = '', style }) {
  return (
    <div
      className={`relative overflow-hidden mb-4 fade-slide-up ${className}`}
      style={{
        background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
        borderRadius: '2px',
        boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
        ...style,
      }}
    >
      <div className="h-[3px]" style={{ background: `linear-gradient(90deg, ${accent}, ${accent}40, transparent)` }} />
      <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: `radial-gradient(circle, ${accent}15 0%, transparent 60%)`, filter: 'blur(40px)' }} />
      <div className="relative p-6">
        {(eyebrow || title || right) && (
          <div className="flex items-start justify-between gap-3 mb-4">
            <div className="min-w-0">
              {eyebrow && <p className="text-[10px] uppercase font-light mb-1" style={{ color: accent, letterSpacing: '0.3em' }}>{eyebrow}</p>}
              {title && <h3 className="text-[22px] font-black text-white tracking-tight" style={{ fontFamily: 'system-ui', lineHeight: '0.95' }}>{title}</h3>}
            </div>
            {right}
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
