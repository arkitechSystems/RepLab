// Shared look for the Trainer Central pages (directory + trainer profile)
// and the trainer's My Clients screens: black "Monolith" tokens, monogram
// avatar, verified badge, tags, rating, section headings, cards, pills and
// empty/loading states. Change here to restyle them all together.
import StickyHeader from './StickyHeader';

export const TC = {
  red: '#ef4444', green: '#22c55e',
  mute: 'rgba(255,255,255,0.5)', dim: 'rgba(255,255,255,0.32)',
  line: 'rgba(255,255,255,0.07)', line2: 'rgba(255,255,255,0.12)',
  mono: "'JetBrains Mono', ui-monospace, monospace", inter: "'Inter', system-ui, sans-serif",
};
export const TC_SLAB = 'linear-gradient(180deg, #17171a 0%, #0b0b0d 60%, #050506 100%)';
export const TC_GRAIN = "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='3' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 0.08 0'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>\")";
export const eb = (c = 'rgba(255,255,255,0.45)', s = 9) => ({ fontFamily: TC.mono, fontSize: s, letterSpacing: '0.26em', textTransform: 'uppercase', color: c });
// Training types a trainer picks when applying; Trainer Central's filter pills.
// Keep in step with server/trainerTypes.js.
export const TRAINER_TYPES = ['Fitness', 'Nutrition'];
export const FILTERS = ['All', ...TRAINER_TYPES];

export const Ico = ({ d, s = 16, c = 'currentColor', w = 2, fill }) => (
  <svg width={s} height={s} viewBox="0 0 24 24" fill={fill || 'none'} stroke={fill ? 'none' : c} strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }} aria-hidden="true">{d}</svg>
);
export const I = {
  search: <><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></>,
  chev: <path d="M9 5l7 7-7 7" />,
  back: <path d="M15 19l-7-7 7-7" />,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  star: <path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" />,
  pin: <><path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0113 0c0 5-6.5 11-6.5 11z" /><circle cx="12" cy="10" r="2.3" /></>,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  clip: <><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4V3h6v1M9 10h6M9 14h6M9 18h3" /></>,
  filter: <path d="M4 6h16M7 12h10M10 18h4" />,
  down: <path d="M6 9l6 6 6-6" />,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  flame: <path d="M12 21a6 6 0 006-6c0-3.5-2.5-5.5-3.5-8.5-.5 2-1.5 3-3 3.5.5-2.5 0-5-2.5-7 0 3.5-3 5.5-3 10a6 6 0 006 8z" />,
  list: <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />,
  eye: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="2.8" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.8a3.5 3.5 0 010 6.4M18.5 14.4c1.9.8 3 2.8 3 5.6" /></>,
  shield: <><path d="M12 3l7.5 3v5.5c0 4.5-3.2 8.2-7.5 9.5-4.3-1.3-7.5-5-7.5-9.5V6z" /><path d="M8.8 12l2.2 2.2 4.2-4.4" /></>,
};

export const Grain = ({ r = 0 }) => <div style={{ position: 'absolute', inset: 0, borderRadius: r, backgroundImage: TC_GRAIN, mixBlendMode: 'overlay', pointerEvents: 'none' }} />;
export const Edge = () => <div style={{ position: 'absolute', top: 0, left: '8%', right: '8%', height: 1, background: 'linear-gradient(90deg, transparent, rgba(255,255,255,0.45), transparent)', pointerEvents: 'none' }} />;

// Monogram medallion. Alternates red / white rim by list position. Shows the
// trainer's photo instead of initials when one is set.
export function Avatar({ t, idx = 0, size = 52, ring, spin }) {
  const red = idx % 2 === 0;
  return (
    <div style={{ position: 'relative', width: size, height: size, flexShrink: 0 }}>
      {ring && (
        <svg width={size} height={size} viewBox="0 0 100 100" className={spin ? 'tc-spin' : undefined} style={{ position: 'absolute', inset: 0 }} aria-hidden="true">
          {Array.from({ length: 48 }).map((_, i) => {
            const a = (i / 48) * Math.PI * 2, r2 = i % 4 === 0 ? 41 : 44;
            return <line key={i} x1={50 + 48 * Math.cos(a)} y1={50 + 48 * Math.sin(a)} x2={50 + r2 * Math.cos(a)} y2={50 + r2 * Math.sin(a)} stroke="rgba(255,255,255,0.35)" strokeWidth={i % 4 === 0 ? 1.4 : 0.7} />;
          })}
        </svg>
      )}
      <div style={{
        position: 'absolute', inset: ring ? size * 0.12 : 0, borderRadius: '50%', overflow: 'hidden',
        background: 'radial-gradient(circle at 35% 25%, #2c2c30 0%, #121214 60%, #050506 100%)',
        border: `1.5px solid ${red ? 'rgba(239,68,68,0.75)' : 'rgba(255,255,255,0.35)'}`,
        boxShadow: `inset 0 1px 0 rgba(255,255,255,0.18), 0 0 ${size / 4}px ${red ? 'rgba(239,68,68,0.25)' : 'rgba(255,255,255,0.08)'}`,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}>
        {t.photo ? (
          <img src={t.photo} alt={t.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        ) : (
          <span style={{ fontFamily: TC.inter, fontWeight: 900, fontSize: size * (ring ? 0.27 : 0.34), letterSpacing: '-0.03em', color: '#fff' }}>{t.initials}</span>
        )}
      </div>
    </div>
  );
}

export const Verified = ({ s = 14 }) => (
  <span title="Approved by RepLab" style={{ width: s, height: s, borderRadius: '50%', background: TC.red, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 0 8px rgba(239,68,68,0.6)', flexShrink: 0 }}>
    <Ico d={I.check} s={s * 0.64} c="#fff" w={3.4} />
  </span>
);
export const Tag = ({ children }) => (
  <span style={{ height: 22, padding: '0 8px', borderRadius: 6, display: 'inline-flex', alignItems: 'center', fontFamily: TC.mono, fontSize: 8.5, fontWeight: 600, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'rgba(255,255,255,0.7)', background: 'rgba(255,255,255,0.05)', border: `1px solid ${TC.line2}`, whiteSpace: 'nowrap' }}>{children}</span>
);
export const Rating = ({ t, s = 12 }) => (
  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontFamily: TC.mono, fontSize: s, fontWeight: 600, color: '#fff' }}>
    <Ico d={I.star} s={s} fill="#fff" />{Number(t.stats?.rating || 0).toFixed(1)}
    <span style={{ color: TC.dim, fontWeight: 500 }}>({t.stats?.reviews ?? 0})</span>
  </span>
);

export const SecHead = ({ label, right }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 12, margin: '24px 2px 12px' }}>
    <span style={eb('rgba(255,255,255,0.6)', 9.5)}>{label}</span>
    <div style={{ flex: 1, height: 1, background: TC.line }} />
    {right && <span style={eb(TC.dim, 8.5)}>{right}</span>}
  </div>
);

// ---- Shared page pieces (Trainer Central, trainer profile, My Clients) ----

// List/content card: dark gradient, hairline border, soft drop shadow.
export const TC_ROW = {
  position: 'relative', overflow: 'hidden', borderRadius: 18,
  background: 'linear-gradient(180deg, #1a1a1d 0%, #111113 100%)',
  border: `1px solid ${TC.line}`, boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.06), 0 10px 24px rgba(0,0,0,0.35)',
};

// Big pill button (46px): white primary, outlined secondary, or red-outlined danger.
export const pillBtn = (primary, danger) => ({
  flex: 1, height: 46, borderRadius: 100, fontFamily: TC.inter, fontSize: 11, fontWeight: 700,
  letterSpacing: '0.14em', textTransform: 'uppercase', cursor: 'pointer',
  background: primary ? '#fff' : danger ? 'rgba(239,68,68,0.08)' : 'transparent',
  color: primary ? '#000' : danger ? '#f87171' : '#fff',
  border: primary ? 'none' : `1px solid ${danger ? 'rgba(239,68,68,0.4)' : TC.line2}`,
});

// Small pill (32px) — the same size as the list card's Add button
// (TrainerRequestButton compact). primary = white, otherwise outlined.
export const smallPill = (primary) => ({
  height: 32, padding: '0 12px', borderRadius: 100, flexShrink: 0,
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5,
  background: primary ? '#fff' : 'rgba(255,255,255,0.05)', color: primary ? '#000' : 'rgba(255,255,255,0.8)',
  border: `1px solid ${primary ? '#fff' : TC.line2}`,
  fontFamily: TC.inter, fontSize: 11.5, fontWeight: 700, whiteSpace: 'nowrap', cursor: 'pointer',
});

// Mono uppercase "‹ Back" link under the page header.
export const BackLink = ({ label, onClick }) => (
  <button type="button" onClick={onClick} style={{ ...eb(TC.mute, 9), display: 'inline-flex', alignItems: 'center', gap: 4, background: 'none', border: 'none', padding: '0 0 14px', cursor: 'pointer' }}>
    <Ico d={I.back} s={12} />{label}
  </button>
);

// Black page with the big sticky title and an optional back link.
// overlay: inside a full-screen scrolling overlay (e.g. the Stopwatch) it
// fills the overlay instead of the viewport (the bottom nav still floats on
// top, so keep enough bottom room to scroll the last rows clear of it).
export function TcPage({ title, subtitle, backLabel, onBack, overlay, children }) {
  return (
    <div style={{ background: '#000', minHeight: overlay ? '100%' : '100vh', color: '#fff', fontFamily: TC.inter }}>
      <StickyHeader title={title} subtitle={subtitle} titleStyle={{ fontSize: '26.4px' }} />
      <div style={{ padding: '0 16px 140px' }}>
        {onBack && <BackLink label={backLabel} onClick={onBack} />}
        {children}
      </div>
    </div>
  );
}

// Initials for the monogram Avatar when a person has no `initials` field.
export function initialsOf(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return ((parts[0][0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

// Number + mono label, for the stats strip at the bottom of a profile slab.
export const Stat = ({ value, label, icon }) => (
  <div style={{ flex: 1, textAlign: 'center' }}>
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5, fontFamily: TC.mono, fontSize: 18, fontWeight: 700, color: '#fff' }}>
      {icon}{value}
    </div>
    <div style={{ ...eb(TC.dim, 8), marginTop: 6 }}>{label}</div>
  </div>
);
export const StatDivider = () => <div style={{ width: 1, height: 30, background: TC.line }} />;

// Dot + mono label ("Taking clients", "Completed", "Done").
export const StatusDot = ({ color = TC.green, textColor = 'rgba(255,255,255,0.65)', s = 7.5, children }) => (
  <span style={{ ...eb(textColor, s), display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap' }}>
    <span style={{ width: 5, height: 5, borderRadius: '50%', background: color, flexShrink: 0 }} />
    {children}
  </span>
);

// 44px red icon tile (Apply card, community counter, My Clients card).
export const IconTile = ({ d }) => (
  <span style={{ width: 44, height: 44, borderRadius: 13, flexShrink: 0, background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: TC.red }}>
    <Ico d={d} s={19} />
  </span>
);

// Placeholder rows while a list loads.
export function LoadingRows({ label = 'Loading', count = 3, height = 82 }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }} aria-busy="true" aria-label={label}>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} style={{ height, borderRadius: 18, background: 'linear-gradient(180deg, #1a1a1d 0%, #111113 100%)', border: `1px solid ${TC.line}`, opacity: Math.max(0.2, 1 - i * 0.25) }} />
      ))}
    </div>
  );
}

// Dashed empty / error box with an optional action button.
export function EmptyBox({ icon, title, message, action, onAction }) {
  return (
    <div style={{ textAlign: 'center', padding: '34px 20px', borderRadius: 18, border: '1.5px dashed rgba(255,255,255,0.12)' }}>
      {icon && <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 12 }}><Ico d={icon} s={26} c={TC.dim} /></div>}
      {title && <div style={{ fontFamily: TC.inter, fontSize: 16, fontWeight: 800, color: '#fff' }}>{title}</div>}
      {message && <div style={{ fontSize: 12.5, color: TC.mute, marginTop: 6, lineHeight: 1.45 }}>{message}</div>}
      {action && (
        <button type="button" onClick={onAction} style={{ marginTop: 16, height: 42, padding: '0 18px', borderRadius: 100, background: 'transparent', color: '#fff', border: `1px solid ${TC.line2}`, fontSize: 12, fontWeight: 600 }}>{action}</button>
      )}
    </div>
  );
}
