// Profile's entry to My Clients — shown only to trainers (users.role), not
// behind any feature flag. Shows how many clients and waiting requests.
import { useNavigate } from 'react-router-dom';
import { useIsTrainer, useMyClientsSummary } from '../hooks/useMyClients';

const RED = '#ef4444';

export default function MyClientsCard() {
  const isTrainer = useIsTrainer();
  const navigate = useNavigate();
  const { clientCount, requestCount, loaded } = useMyClientsSummary({ enabled: isTrainer });
  if (!isTrainer) return null;

  const line = !loaded
    ? 'See your clients and every workout they log'
    : `${clientCount} client${clientCount === 1 ? '' : 's'}${requestCount ? '' : ' · tap to see their workouts'}`;

  return (
    <button
      type="button"
      onClick={() => navigate('/my-clients')}
      className="relative overflow-hidden mb-4 fade-slide-up w-full text-left active:scale-[0.98] transition-transform"
      style={{
        background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
        borderRadius: '2px',
        boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
        animationDelay: '40ms',
      }}
    >
      <div className="h-[3px]" style={{ background: `linear-gradient(90deg, ${RED}, ${RED}40, transparent)` }} />
      <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: `radial-gradient(circle, ${RED}15 0%, transparent 60%)`, filter: 'blur(40px)' }} />
      <div className="relative p-6 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[10px] uppercase font-light mb-1" style={{ color: 'rgba(239,68,68,0.85)', letterSpacing: '0.3em' }}>Trainer</p>
          <h3 className="text-[22px] font-black text-white tracking-tight" style={{ fontFamily: 'system-ui', lineHeight: '0.95' }}>MY CLIENTS</h3>
          <p className="text-white/45 text-xs mt-2">
            {line}
            {loaded && requestCount > 0 && (
              <span className="text-red-400 font-semibold"> · {requestCount} new request{requestCount === 1 ? '' : 's'}</span>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {loaded && requestCount > 0 && (
            <span className="min-w-[22px] h-[22px] px-1.5 rounded-full bg-wf-red text-white text-[11px] font-bold flex items-center justify-center" aria-label={`${requestCount} new requests`}>
              {requestCount}
            </span>
          )}
          <svg className="w-5 h-5 text-white/40" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
          </svg>
        </div>
      </div>
    </button>
  );
}
