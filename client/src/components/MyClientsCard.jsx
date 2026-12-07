// Profile's entry to My Clients — shown only to trainers (users.role), not
// behind any feature flag. Shows how many clients and waiting requests.
// Trainer Central look (components/trainerUi.jsx): dark rounded card, red
// icon tile, mono eyebrow.
import { useNavigate } from 'react-router-dom';
import { useIsTrainer, useMyClientsSummary } from '../hooks/useMyClients';
import { TC, TC_ROW, eb, Ico, I, IconTile } from './trainerUi';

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
      className="mb-4 tc-press tc-rise"
      style={{
        ...TC_ROW, width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: 14,
        padding: 16, cursor: 'pointer', color: '#fff', fontFamily: TC.inter, animationDelay: '40ms',
      }}
    >
      <IconTile d={I.users} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={eb(TC.red, 8.5)}>Trainer</div>
        <h3 style={{ margin: '5px 0 0', fontFamily: TC.inter, fontSize: 17, fontWeight: 900, letterSpacing: '-0.02em', color: '#fff' }}>MY CLIENTS</h3>
        <p style={{ margin: '4px 0 0', fontSize: 12, color: TC.mute, lineHeight: 1.4 }}>
          {line}
          {loaded && requestCount > 0 && (
            <span style={{ color: '#f87171', fontWeight: 600 }}> · {requestCount} new request{requestCount === 1 ? '' : 's'}</span>
          )}
        </p>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
        {loaded && requestCount > 0 && (
          <span
            aria-label={`${requestCount} new requests`}
            style={{ minWidth: 22, height: 22, padding: '0 6px', borderRadius: 100, background: TC.red, color: '#fff', fontFamily: TC.mono, fontSize: 11, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 0 8px rgba(239,68,68,0.6)' }}
          >
            {requestCount}
          </span>
        )}
        <span style={{ color: TC.mute, display: 'flex' }}><Ico d={I.chev} s={15} /></span>
      </div>
    </button>
  );
}
