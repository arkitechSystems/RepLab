// Section header ("Tab"): a glowing red pill with an icon and the section name,
// a thin line to the right edge, then `action`. Shared by the workout session
// and the Featured guided session so section headers look the same everywhere.
// `action` sits at the right end (the ⋮ edit button in a workout session);
// `light` = shown on the light page; extra props (pointer handlers, etc.) go on
// the root.

// 24×24 stroked paths. Keys are the Featured step techniques plus 'warm_up'.
const LIST_ICON = 'M4 7h16M4 12h16M4 17h10';
const FLAME_ICON = 'M12 3c2 3 5 4.5 5 9a5 5 0 01-10 0c0-2 1-3.5 2-4.5 0 2 1 3 2 3 0-3-1-5 1-7.5z';
const ICONS = {
  default: LIST_ICON,
  warm_up: FLAME_ICON,
  warm_up_touch_up: FLAME_ICON,
  rest_pause: 'M4 12a8 8 0 0113.7-5.6L20 8.7M20 4v4.7h-4.7M10 9v6M14 9v6',
  ten_by_ten: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z', // grid
  pause_reps: 'M12 3a9 9 0 100 18 9 9 0 000-18zM10 9v6M14 9v6', // pause in a circle
  eccentric_5s: 'M12 4v14M6 12l6 6 6-6M5 21h14', // slow lower
  finisher: 'M5 21V4M5 4h13l-3 4 3 4H5', // flag
  superset: 'M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4', // back and forth
  cardio: 'M3 12h4l3-8 4 16 3-8h4', // pulse
};

export function sectionKind(name) {
  const n = String(name || '').toLowerCase();
  if (n.includes('warm')) return 'warm_up';
  if (n.includes('rest') && n.includes('pause')) return 'rest_pause';
  return 'default';
}

export default function SectionHeaderCard({ name, notes, action, kind, light = false, style, ...rest }) {
  const icon = ICONS[kind || sectionKind(name)] || LIST_ICON;
  return (
    <div style={style} {...rest}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0,
            height: 30, padding: '0 12px 0 9px', borderRadius: 100, boxSizing: 'border-box',
            background: 'linear-gradient(180deg, rgba(239,68,68,0.20), rgba(239,68,68,0.08))',
            border: '1px solid rgba(239,68,68,0.5)',
            boxShadow: '0 0 16px rgba(239,68,68,0.18)',
          }}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#ef4444" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
            <path d={icon} />
          </svg>
          <span
            className="xc-mono"
            style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: light ? '#141210' : '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
          >
            {name}
          </span>
        </div>
        <div aria-hidden="true" style={{ flex: 1, minWidth: 12, height: 1, background: `linear-gradient(90deg, rgba(239,68,68,0.4), ${light ? 'rgba(20,18,16,0.06)' : 'rgba(255,255,255,0.04)'})` }} />
        {action}
      </div>
      {notes && (
        <p style={{ margin: '7px 0 0 4px', fontFamily: 'system-ui', fontSize: 12, lineHeight: 1.45, color: light ? 'rgba(20,18,16,0.62)' : 'rgba(255,255,255,0.62)' }}>{notes}</p>
      )}
    </div>
  );
}
