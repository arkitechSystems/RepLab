import { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useConfirm } from '../context/ConfirmContext';
import { useTrainerRequests } from '../hooks/useTrainerRequests';
import { offlineMessage } from '../queries/edits';
import { lightTap } from '../utils/haptics';
import { TC, Ico, I } from './trainerUi';

// "Request to train" button (server/trainerRequests.js), in two sizes:
// - compact: the Add pill at the far right of a Trainer Central list card —
//   one tap sends the request (no note).
// - full: the profile page's Request to train button, which first opens a
//   short optional note ("My goals are…") before sending.
// States: Add → Requested (tap to withdraw, confirmed in-app) → Your trainer
// once the trainer accepts on their dashboard. A declined request shows Add
// again. Hidden on the signed-in trainer's own card.
const PLUS = <path d="M12 5v14M5 12h14" />;
const NOTE_MAX = 500;

export default function TrainerRequestButton({ trainer, variant = 'compact' }) {
  const { user } = useAuth();
  const showToast = useToast();
  const confirmDialog = useConfirm();
  const { statuses, requestTrainer, cancelRequest } = useTrainerRequests();
  const [busy, setBusy] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState('');

  const trainerId = trainer?.userId;
  if (trainerId == null || (user && String(user.id) === String(trainerId))) return null;
  const status = statuses[String(trainerId)];
  const full = variant === 'full';

  async function send(message) {
    if (busy) return;
    setBusy(true);
    lightTap();
    try {
      await requestTrainer(trainerId, message);
      setNoteOpen(false);
      setNote('');
      showToast(`Request sent to ${trainer.name}`);
    } catch (err) {
      showToast(offlineMessage(err, err?.message || "Couldn't send your request"), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (busy) return;
    const ok = await confirmDialog({
      title: 'Withdraw request?',
      message: `${trainer.name} won't see your request anymore.`,
      confirmLabel: 'Withdraw',
      cancelLabel: 'Keep',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await cancelRequest(trainerId);
      showToast('Request withdrawn');
    } catch (err) {
      showToast(offlineMessage(err, err?.message || "Couldn't withdraw your request"), 'error');
    } finally {
      setBusy(false);
    }
  }

  function onClick(e) {
    e.stopPropagation(); // a list card opens the profile on click
    if (status === 'client') return;
    if (status === 'pending') { withdraw(); return; }
    if (full) { setNoteOpen(true); return; }
    send('');
  }

  const look = status === 'client'
    ? { label: 'Your trainer', icon: I.check, bg: 'rgba(34,197,94,0.12)', color: '#4ade80', border: 'rgba(34,197,94,0.4)' }
    : status === 'pending'
      ? { label: 'Requested', icon: I.check, bg: 'rgba(255,255,255,0.05)', color: 'rgba(255,255,255,0.8)', border: TC.line2 }
      : { label: full ? 'Request to train' : 'Add', icon: PLUS, bg: '#fff', color: '#000', border: '#fff' };
  const aria = status === 'client'
    ? `${trainer.name} is your trainer`
    : status === 'pending'
      ? `Requested — withdraw your request to ${trainer.name}`
      : `Request ${trainer.name} as your trainer`;

  const button = (
    <button
      type="button"
      onClick={onClick}
      disabled={busy || status === 'client'}
      aria-label={aria}
      style={{
        height: full ? 48 : 32,
        width: full ? '100%' : 'auto',
        padding: full ? '0 20px' : '0 12px',
        borderRadius: full ? 14 : 100,
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: full ? 8 : 5,
        background: look.bg, color: look.color, border: `1px solid ${look.border}`,
        fontFamily: TC.inter, fontSize: full ? 14 : 11.5, fontWeight: 700, whiteSpace: 'nowrap',
        cursor: status === 'client' ? 'default' : 'pointer', opacity: busy ? 0.6 : 1, flexShrink: 0,
      }}
    >
      <Ico d={look.icon} s={full ? 16 : 13} w={2.4} />
      {look.label}
    </button>
  );

  if (!full || !noteOpen) return button;

  // Profile: optional note, then send.
  return (
    <div style={{ width: '100%', textAlign: 'left' }} onClick={(e) => e.stopPropagation()}>
      <label htmlFor={`trainer-note-${trainerId}`} style={{ display: 'block', fontSize: 12, fontWeight: 600, color: TC.mute, marginBottom: 6 }}>
        Add a note for {trainer.name} (optional)
      </label>
      <textarea
        id={`trainer-note-${trainerId}`}
        value={note}
        onChange={(e) => setNote(e.target.value.slice(0, NOTE_MAX))}
        placeholder="Your goals, experience, schedule…"
        rows={3}
        // 16px keeps iOS from auto-zooming the page on focus.
        style={{ width: '100%', boxSizing: 'border-box', resize: 'none', borderRadius: 12, padding: '10px 12px', background: '#111113', border: `1px solid ${TC.line2}`, color: '#fff', fontFamily: TC.inter, fontSize: 16, outline: 'none' }}
      />
      <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
        <button
          type="button"
          onClick={() => { setNoteOpen(false); setNote(''); }}
          disabled={busy}
          style={{ flex: 1, height: 44, borderRadius: 12, background: 'transparent', color: '#fff', border: `1px solid ${TC.line2}`, fontFamily: TC.inter, fontSize: 13, fontWeight: 600 }}
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => send(note.trim())}
          disabled={busy}
          style={{ flex: 1, height: 44, borderRadius: 12, background: '#fff', color: '#000', border: 'none', fontFamily: TC.inter, fontSize: 13, fontWeight: 700, opacity: busy ? 0.6 : 1 }}
        >
          {busy ? 'Sending…' : 'Send request'}
        </button>
      </div>
    </div>
  );
}
