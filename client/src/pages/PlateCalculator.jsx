import { useNavigate } from 'react-router-dom';
import StickyHeader from '../components/StickyHeader';
import { PlateCalculatorPanel, usePlateCalculator } from '../components/PlateCalculatorPanel';

// Utilities > Plate Calculator. The same calculator workouts open
// (components/PlateCalculatorPanel.jsx), on its own page. Starts as an empty
// 45 lb bar.
export default function PlateCalculator() {
  const navigate = useNavigate();
  const calc = usePlateCalculator();

  return (
    <div className="pb-24">
      <StickyHeader title="PLATE CALCULATOR">
        <button
          onClick={() => navigate(-1)}
          className="text-[11px] uppercase font-bold text-wf-gray-400 active:text-white"
          style={{ letterSpacing: '0.2em' }}
        >
          Back
        </button>
      </StickyHeader>

      <div className="px-4 pt-1">
        <div
          className="relative overflow-hidden fade-slide-up"
          style={{
            background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
            borderRadius: '2px',
            boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
          }}
        >
          <div className="h-[3px]" style={{ background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.25), transparent)' }} />
          <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.10) 0%, transparent 60%)', filter: 'blur(40px)' }} />
          <div className="relative p-5 pt-4">
            <PlateCalculatorPanel calc={calc} />
          </div>
        </div>
      </div>
    </div>
  );
}
