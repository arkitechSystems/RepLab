import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { beepCountdown, beepPhaseChange } from '../utils/sounds';
import SetRestRow from './SetRestRow';

vi.mock('../utils/sounds', () => ({ beepCountdown: vi.fn(), beepPhaseChange: vi.fn() }));

describe('SetRestRow (10 × 10 rest)', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); });
  afterEach(() => vi.useRealTimers());
  // One tick at a time, so each second is drawn as it is on screen.
  const wait = (ms) => { for (let t = 0; t < ms; t += 250) act(() => { vi.advanceTimersByTime(250); }); };

  it('beeps at 3, 2 and 1, then chimes once at 0', () => {
    render(<SetRestRow seconds={60} startedAt={Date.now()} aboveDone />);
    wait(56_500);
    expect(beepCountdown).not.toHaveBeenCalled();
    wait(1000);
    expect(beepCountdown).toHaveBeenCalledTimes(1);
    wait(2000);
    expect(beepCountdown).toHaveBeenCalledTimes(3);
    expect(beepPhaseChange).not.toHaveBeenCalled();
    wait(5000);
    expect(beepCountdown).toHaveBeenCalledTimes(3);
    expect(beepPhaseChange).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('timer')).toHaveTextContent('Rest done0:00');
  });

  it('is silent when waiting, ended early, or already over, and has no Skip button', () => {
    render(<>
      <SetRestRow seconds={60} startedAt={null} />
      <SetRestRow seconds={60} startedAt="skipped" aboveDone />
      <SetRestRow seconds={60} startedAt={Date.now() - 90_000} aboveDone />
    </>);
    wait(65_000);
    expect(beepCountdown).not.toHaveBeenCalled();
    expect(beepPhaseChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
