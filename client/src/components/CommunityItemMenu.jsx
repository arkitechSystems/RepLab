import { useEffect, useState } from 'react';
import useFocusTrap from '../hooks/useFocusTrap';
import { api } from '../api';
import { offlineMessage } from '../queries/edits';
import { track } from '../utils/analytics';

// Keep the keys in step with REPORT_REASONS in server/communityItems.js.
const REASONS = [
  ['offensive', 'Offensive or inappropriate'],
  ['harassment', 'Harassment or bullying'],
  ['profile', 'Offensive username or photo'],
  ['spam', 'Spam or fake'],
  ['other', 'Something else'],
];

const primary = 'w-full py-3 rounded-sm bg-wf-red text-sm font-bold text-white active:scale-[0.98] transition-all disabled:opacity-40';
const secondary = 'w-full py-3 rounded-sm bg-white/10 text-sm font-semibold text-white active:scale-[0.98] transition-all disabled:opacity-40';

// The "…" menu on someone else's Community item: report the item, or block
// the person. onReported / onBlocked fire once the server has it, so the page
// can take the activity off the screen.
export default function CommunityItemMenu({ item, onClose, onReported, onBlocked }) {
  const [step, setStep] = useState('menu'); // menu | report | reported | block | blocked
  const [reason, setReason] = useState('');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const trapRef = useFocusTrap(true);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  function go(next) {
    setError('');
    setStep(next);
  }

  async function submit(request, onDone, next, fallback) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await request();
      onDone(item);
      setStep(next);
    } catch (err) {
      setError(offlineMessage(err, err?.message || fallback));
    } finally {
      setBusy(false);
    }
  }

  const report = () => submit(async () => {
    try {
      await api('/community/reports', {
        method: 'POST',
        body: JSON.stringify({ itemKey: item.id, reason, details: details.trim() }),
      });
    } catch (err) {
      // Already gone from the feed (or an earlier try got through).
      if (err?.status !== 404) throw err;
    }
    track('community_report', { kind: item.kind, reason });
  }, onReported, 'reported', "Couldn't send your report. Please try again.");

  const block = () => submit(async () => {
    await api(`/community/blocks/${item.userId}`, { method: 'PUT' });
    track('community_block');
  }, onBlocked, 'blocked', `Couldn't block ${item.author}. Please try again.`);

  const title = {
    menu: item.author,
    report: 'Report this activity',
    reported: 'Thanks for telling us',
    block: `Block ${item.author}?`,
    blocked: `${item.author} is blocked`,
  }[step];

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center px-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="community-menu-title"
    >
      <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" />
      <div
        ref={trapRef}
        className="relative w-full max-w-sm shadow-2xl p-5 max-h-[85vh] overflow-y-auto"
        style={{
          background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
          border: '1px solid rgba(255,255,255,0.08)',
          borderRadius: '2px',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="community-menu-title" className="text-xl font-black text-white leading-tight mb-3" style={{ letterSpacing: '-0.01em' }}>
          {title}
        </h3>

        {step === 'menu' && (
          <div className="space-y-2">
            <button type="button" className={secondary} onClick={() => go('report')}>Report this activity</button>
            <button type="button" className={secondary} onClick={() => go('block')}>Block {item.author}</button>
            <button type="button" className="w-full py-3 text-sm font-semibold text-white/50" onClick={onClose}>Cancel</button>
          </div>
        )}

        {step === 'report' && (
          <>
            <p className="text-sm text-white/55 mb-3">What's wrong with it? {item.author} won't know who reported it.</p>
            <div className="space-y-1" role="radiogroup" aria-labelledby="community-menu-title">
              {REASONS.map(([key, label]) => (
                <label key={key} className="flex items-center gap-3 py-2 text-sm text-white cursor-pointer">
                  <input
                    type="radio"
                    name="report-reason"
                    value={key}
                    checked={reason === key}
                    onChange={() => setReason(key)}
                    className="w-4 h-4 accent-red-500"
                  />
                  {label}
                </label>
              ))}
            </div>
            <textarea
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              maxLength={500}
              rows={2}
              aria-label="More details (optional)"
              placeholder="More details (optional)"
              className="w-full glass-input rounded-md px-3 py-2.5 mt-2 text-white text-base placeholder:text-wf-gray-500 focus:outline-none"
            />
            {error && <p role="alert" className="text-xs text-red-400 mt-2">{error}</p>}
            <div className="flex gap-3 mt-4">
              <button type="button" className={secondary} disabled={busy} onClick={() => go('menu')}>Back</button>
              <button type="button" className={primary} disabled={busy || !reason} onClick={report}>{busy ? 'Sending…' : 'Send Report'}</button>
            </div>
          </>
        )}

        {step === 'reported' && (
          <>
            <p className="text-sm text-white/55 mb-4">
              We'll review it within 24 hours. You won't see this activity anymore.
            </p>
            <div className="space-y-2">
              <button type="button" className={primary} onClick={onClose}>Done</button>
              <button type="button" className={secondary} onClick={() => go('block')}>Also block {item.author}</button>
            </div>
          </>
        )}

        {step === 'block' && (
          <>
            <p className="text-sm text-white/55 mb-4">
              You won't see each other in the RepLab Community, and neither of you can share workouts with the other. We won't tell them. You can unblock them in your Profile settings.
            </p>
            {error && <p role="alert" className="text-xs text-red-400 mb-3">{error}</p>}
            <div className="flex gap-3">
              <button type="button" className={secondary} disabled={busy} onClick={onClose}>Cancel</button>
              <button type="button" className={primary} disabled={busy} onClick={block}>{busy ? 'Blocking…' : 'Block'}</button>
            </div>
          </>
        )}

        {step === 'blocked' && (
          <button type="button" className={primary} onClick={onClose}>Done</button>
        )}
      </div>
    </div>
  );
}
