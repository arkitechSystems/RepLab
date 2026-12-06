// Trainer Central directory — black "Monolith" page listing approved
// trainers: Featured row (or a "coming soon" card), live search, specialty
// chips and a no-results state. Rendered by Workouts.jsx (selectedGroup
// 'partners') so it stays behind the FF_TRAINERS feature flag; tapping a
// trainer opens the existing TrainerProfile sub-view there.
//
// Trainers come from the database (GET /trainers, useTrainers): every user
// whose role is "trainer", with the profile set on /admin/trainers (title,
// specialties, location, featured, ...).
import { useState } from 'react';
import StickyHeader from '../components/StickyHeader';
import { useTrainers } from '../hooks/useTrainers';
import { TC, TC_SLAB, eb, FILTERS, Ico, I, Grain, Edge, Avatar, Verified, Tag, Rating, SecHead } from '../components/trainerUi';

// Featured section (hand-picked trainers row, or the "coming soon" card) is
// switched off for now (2026-12-05, Will). Set to true to bring it back; the
// code below and the Featured toggle on /admin/trainers are kept.
export const SHOW_FEATURED = false;


function SearchBar({ q, setQ }) {
  const on = !!q;
  return (
    <div style={{ position: 'relative', height: 52, borderRadius: 16, background: '#111113', border: `1px solid ${on ? 'rgba(239,68,68,0.6)' : TC.line2}`, boxShadow: on ? '0 0 0 3px rgba(239,68,68,0.12), inset 0 1px 0 rgba(255,255,255,0.05)' : 'inset 0 1px 0 rgba(255,255,255,0.05)', display: 'flex', alignItems: 'center', gap: 10, padding: '0 8px 0 16px' }}>
      <Ico d={I.search} s={17} c={on ? '#fff' : TC.mute} />
      <input
        value={q} onChange={(e) => setQ(e.target.value)}
        placeholder="Search name, specialty or city"
        aria-label="Search trainers"
        className="tc-input"
        // 16px keeps iOS from auto-zooming the page on focus.
        style={{ flex: 1, minWidth: 0, height: '100%', background: 'transparent', border: 'none', outline: 'none', color: '#fff', fontFamily: TC.inter, fontSize: 16 }}
      />
      {on ? (
        <button onClick={() => setQ('')} aria-label="Clear search" style={{ width: 36, height: 36, borderRadius: 10, background: 'rgba(255,255,255,0.08)', border: 'none', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Ico d={I.x} s={14} />
        </button>
      ) : (
        <span style={{ width: 36, height: 36, borderRadius: 10, background: 'rgba(255,255,255,0.05)', border: `1px solid ${TC.line2}`, display: 'flex', alignItems: 'center', justifyContent: 'center', color: TC.mute }}>
          <Ico d={I.filter} s={15} />
        </span>
      )}
    </div>
  );
}

function Chips({ f, setF }) {
  return (
    <div className="tc-noscroll" style={{ display: 'flex', gap: 7, overflowX: 'auto', margin: '12px -16px 0', padding: '0 16px 2px' }}>
      {FILTERS.map((x) => {
        const on = x === f;
        return (
          <button key={x} onClick={() => setF(x)} style={{ height: 36, padding: '0 14px', borderRadius: 100, flexShrink: 0, fontFamily: TC.inter, fontSize: 12.5, fontWeight: 600, background: on ? '#fff' : 'rgba(255,255,255,0.05)', color: on ? '#000' : 'rgba(255,255,255,0.78)', border: `1px solid ${on ? '#fff' : TC.line2}` }}>{x}</button>
        );
      })}
    </div>
  );
}

// STATE 1 — no featured trainers yet
function FeaturedEmpty() {
  return (
    <div style={{ position: 'relative', overflow: 'hidden', borderRadius: 20, background: TC_SLAB, border: '1.5px dashed rgba(255,255,255,0.14)', padding: '22px 20px' }}>
      <Grain r={20} /><span className="tc-shine" />
      <div style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 16 }}>
        <div style={{ position: 'relative', width: 60, height: 60, flexShrink: 0 }}>
          <svg width="60" height="60" viewBox="0 0 100 100" className="tc-spin" style={{ position: 'absolute', inset: 0 }} aria-hidden="true">
            {Array.from({ length: 60 }).map((_, i) => {
              const a = (i / 60) * Math.PI * 2, r2 = i % 5 === 0 ? 40 : 43;
              return <line key={i} x1={50 + 46 * Math.cos(a)} y1={50 + 46 * Math.sin(a)} x2={50 + r2 * Math.cos(a)} y2={50 + r2 * Math.sin(a)} stroke="rgba(255,255,255,0.3)" strokeWidth={i % 5 === 0 ? 1.2 : 0.6} />;
            })}
          </svg>
          <div style={{ position: 'absolute', inset: 13, borderRadius: '50%', border: '1.5px solid rgba(239,68,68,0.7)', boxShadow: '0 0 16px rgba(239,68,68,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Ico d={I.star} s={15} fill="#fff" />
          </div>
        </div>
        <div style={{ flex: 1 }}>
          <span style={eb(TC.red)}>Featured · coming soon</span>
          <div style={{ fontFamily: TC.inter, fontSize: 18, fontWeight: 800, letterSpacing: '-0.02em', marginTop: 6, color: '#fff' }}>Featured coaches land here</div>
          <div style={{ fontSize: 12, color: TC.mute, marginTop: 5, lineHeight: 1.45 }}>Hand-picked RepLab trainers will appear first. Browse every approved trainer below.</div>
        </div>
      </div>
    </div>
  );
}

// STATE 2 — featured row (292×214 cards, swipe horizontally)
function FeaturedCard({ t, idx, onOpen }) {
  return (
    <div onClick={() => onOpen(t)} className="tc-press" style={{ position: 'relative', flex: '0 0 292px', height: 214, borderRadius: 22, overflow: 'hidden', background: TC_SLAB, border: '1.5px solid #ef4444', boxShadow: '0 0 0 3px rgba(239,68,68,0.1), 0 0 22px rgba(239,68,68,0.22), 0 20px 40px rgba(0,0,0,0.6), inset 0 1px 0 rgba(255,255,255,0.14)', cursor: 'pointer' }}>
      <Grain r={22} /><Edge /><span className="tc-shine" />
      <div style={{ position: 'absolute', top: -60, right: -50, width: 220, height: 220, background: 'radial-gradient(closest-side, rgba(239,68,68,0.22), transparent)' }} />
      <div style={{ position: 'relative', padding: 18, height: '100%', display: 'flex', flexDirection: 'column', boxSizing: 'border-box' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ ...eb('#fff', 8.5), display: 'flex', alignItems: 'center', gap: 7 }}>
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#fff', boxShadow: '0 0 8px #fff' }} />Featured
          </span>
          <Rating t={t} s={11} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: 16 }}>
          <Avatar t={t} idx={idx} size={74} ring spin />
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontFamily: TC.inter, fontSize: 21, fontWeight: 900, letterSpacing: '-0.025em', whiteSpace: 'nowrap', color: '#fff' }}>{t.name}</span><Verified />
            </div>
            <div style={{ fontSize: 12, color: TC.mute, marginTop: 4, lineHeight: 1.35 }}>{t.title}</div>
          </div>
        </div>
        <div style={{ flex: 1 }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {(t.tags || []).slice(0, 2).map((x) => <Tag key={x}>{x}</Tag>)}
          <span style={{ flex: 1 }} />
          <span style={{ ...eb('rgba(255,255,255,0.7)', 8.5), display: 'flex', alignItems: 'center', gap: 4 }}>View<Ico d={I.chev} s={11} /></span>
        </div>
      </div>
    </div>
  );
}

function hl(text, q) {
  if (!q || !text) return text;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return text;
  return <>{text.slice(0, i)}<mark style={{ background: 'rgba(239,68,68,0.3)', color: '#fff', borderRadius: 3, padding: '0 1px' }}>{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>;
}

function TrainerRow({ t, idx, q, onOpen }) {
  const open = t.acceptingClients !== false;
  return (
    <div onClick={() => onOpen(t)} className="tc-press tc-rise" style={{ animationDelay: `${idx * 50}ms`, position: 'relative', overflow: 'hidden', display: 'flex', alignItems: 'center', gap: 13, padding: 14, borderRadius: 18, cursor: 'pointer', background: 'linear-gradient(180deg, #1a1a1d 0%, #111113 100%)', border: `1px solid ${TC.line}`, boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.06), 0 10px 24px rgba(0,0,0,0.35)' }}>
      <Avatar t={t} idx={idx} size={54} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontFamily: TC.inter, fontSize: 15.5, fontWeight: 800, letterSpacing: '-0.015em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: '#fff' }}>{hl(t.name, q)}</span>
          <Verified s={13} />
        </div>
        <div style={{ fontSize: 12, color: TC.mute, marginTop: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{hl(t.title, q)}</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8 }}>
          <Rating t={t} s={10.5} />
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, color: TC.mute, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>
            <Ico d={I.pin} s={11} />{hl(t.location || 'Online', q)}
          </span>
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 10, flexShrink: 0 }}>
        <span style={{ ...eb(open ? 'rgba(255,255,255,0.65)' : TC.dim, 7.5), display: 'flex', alignItems: 'center', gap: 5 }}>
          <span style={{ width: 5, height: 5, borderRadius: '50%', background: open ? TC.green : 'rgba(255,255,255,0.25)' }} />
          {open ? 'Taking clients' : 'Waitlist'}
        </span>
        <span style={{ width: 30, height: 30, borderRadius: '50%', border: `1px solid ${TC.line2}`, background: 'rgba(255,255,255,0.04)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: TC.mute }}>
          <Ico d={I.chev} s={13} />
        </span>
      </div>
    </div>
  );
}

// Placeholder rows while the list loads.
function LoadingRows() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }} aria-busy="true" aria-label="Loading trainers">
      {[0, 1, 2].map((i) => (
        <div key={i} style={{ height: 82, borderRadius: 18, background: 'linear-gradient(180deg, #1a1a1d 0%, #111113 100%)', border: `1px solid ${TC.line}`, opacity: 1 - i * 0.25 }} />
      ))}
    </div>
  );
}

// Couldn't load and nothing saved on the device to show.
function LoadError({ offline, onRetry }) {
  return (
    <div style={{ textAlign: 'center', padding: '34px 20px', borderRadius: 18, border: '1.5px dashed rgba(255,255,255,0.12)' }}>
      <div style={{ fontFamily: TC.inter, fontSize: 16, fontWeight: 800 }}>
        {offline ? "You're offline" : "Couldn't load trainers"}
      </div>
      <div style={{ fontSize: 12.5, color: TC.mute, marginTop: 6 }}>
        {offline ? 'Trainer Central needs a connection the first time.' : 'Check your connection and try again.'}
      </div>
      <button onClick={onRetry} style={{ marginTop: 16, height: 42, padding: '0 18px', borderRadius: 100, background: 'transparent', color: '#fff', border: `1px solid ${TC.line2}`, fontSize: 12, fontWeight: 600 }}>Try again</button>
    </div>
  );
}

function ApplyCard({ onApply }) {
  return (
    <div style={{ position: 'relative', overflow: 'hidden', borderRadius: 18, border: `1px solid ${TC.line2}`, background: 'rgba(255,255,255,0.02)', padding: 16, display: 'flex', alignItems: 'center', gap: 14 }}>
      <span style={{ width: 44, height: 44, borderRadius: 13, flexShrink: 0, background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: TC.red }}>
        <Ico d={I.clip} s={19} />
      </span>
      <div style={{ flex: 1 }}>
        <div style={{ fontFamily: TC.inter, fontSize: 14.5, fontWeight: 800, color: '#fff' }}>Are you a trainer?</div>
        <div style={{ fontSize: 11.5, color: TC.mute, marginTop: 3, lineHeight: 1.4 }}>Apply to coach on RepLab. Approved trainers appear in this directory.</div>
      </div>
      <button onClick={onApply} style={{ height: 40, padding: '0 14px', borderRadius: 100, background: '#fff', color: '#000', border: 'none', fontFamily: TC.inter, fontSize: 10.5, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase' }}>Apply</button>
    </div>
  );
}

// Props:
//   onOpen(trainer) — open a trainer's profile
//   onBack()        — return to All Workouts
//   showApply       — show the apply section (false for users who are already trainers)
//   onApply()       — the Apply button on the default "Are you a trainer?" card
//   applySlot       — replaces that card (application form / pending / denied status)
export default function TrainerCentral({ onOpen, onBack, showApply = true, onApply, applySlot }) {
  const [q, setQ] = useState('');
  const [f, setF] = useState('All');

  const { trainers, loading, error, refetch } = useTrainers();
  const approved = trainers.filter((t) => t.approved !== false);
  const featured = approved.filter((t) => t.featured);
  const list = approved.filter((t) =>
    (f === 'All' || (t.tags || []).includes(f)) &&
    (!q || [t.name, t.title, t.location, ...(t.tags || [])].join(' ').toLowerCase().includes(q.toLowerCase()))
  );
  const searching = !!q || f !== 'All';

  return (
    <div style={{ background: '#000', minHeight: '100vh', color: '#fff', fontFamily: TC.inter }}>
      <StickyHeader title="TRAINER CENTRAL" titleStyle={{ fontSize: '26.4px' }} />
      <div style={{ padding: '0 16px 140px' }}>
        {onBack && (
          <button onClick={onBack} style={{ ...eb(TC.mute, 9), display: 'inline-flex', alignItems: 'center', gap: 4, background: 'none', border: 'none', padding: '0 0 14px', cursor: 'pointer' }}>
            <Ico d={I.back} s={12} />All Workouts
          </button>
        )}
        <SearchBar q={q} setQ={setQ} />
        <Chips f={f} setF={setF} />

        {SHOW_FEATURED && !searching && (
          <>
            <SecHead label="Featured" right={featured.length ? 'Swipe →' : null} />
            {loading || error ? null : featured.length ? (
              <div className="tc-noscroll" style={{ display: 'flex', gap: 12, overflowX: 'auto', margin: '0 -16px', padding: '4px 16px 8px' }}>
                {featured.map((t, i) => <FeaturedCard key={t.id} t={t} idx={i} onOpen={onOpen} />)}
              </div>
            ) : <FeaturedEmpty />}
          </>
        )}

        <SecHead
          label={searching ? `${list.length} result${list.length === 1 ? '' : 's'}` : 'All trainers'}
          right={searching || loading || error ? null : `${approved.length} approved`}
        />

        {loading ? <LoadingRows /> : error ? (
          <LoadError offline={!!error?.isConnectionError} onRetry={() => refetch()} />
        ) : list.length ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {list.map((t, i) => <TrainerRow key={t.id + q + f} t={t} idx={i} q={q} onOpen={onOpen} />)}
          </div>
        ) : (
          <div style={{ textAlign: 'center', padding: '34px 20px', borderRadius: 18, border: '1.5px dashed rgba(255,255,255,0.12)' }}>
            <div style={{ display: 'flex', justifyContent: 'center' }}><Ico d={I.search} s={26} c={TC.dim} /></div>
            <div style={{ fontFamily: TC.inter, fontSize: 16, fontWeight: 800, marginTop: 12 }}>
              {q ? <>No trainers match “{q}”</> : searching ? <>No {f} trainers yet</> : <>No trainers yet</>}
            </div>
            <div style={{ fontSize: 12.5, color: TC.mute, marginTop: 6 }}>
              {searching ? 'Try Fitness or Nutrition, or a city.' : 'Approved RepLab trainers will be listed here.'}
            </div>
            {searching && (
              <button onClick={() => { setQ(''); setF('All'); }} style={{ marginTop: 16, height: 42, padding: '0 18px', borderRadius: 100, background: 'transparent', color: '#fff', border: `1px solid ${TC.line2}`, fontSize: 12, fontWeight: 600 }}>Clear search</button>
            )}
          </div>
        )}

        {!searching && showApply && (
          <div style={{ marginTop: 22 }}>
            {applySlot || <ApplyCard onApply={onApply} />}
          </div>
        )}
      </div>
    </div>
  );
}
