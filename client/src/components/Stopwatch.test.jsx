import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import Stopwatch from './Stopwatch';
import {
  initialStopwatch, startStopwatch, stopStopwatch, lapStopwatch, lapRows,
  elapsedMs, formatStopwatch,
} from '../utils/stopwatch';

describe('stopwatch math', () => {
  it('counts from timestamps, pauses on stop and resumes on start', () => {
    let s = startStopwatch(initialStopwatch, 1000);
    expect(elapsedMs(s, 6000)).toBe(5000);
    s = stopStopwatch(s, 6000);
    expect(elapsedMs(s, 60000)).toBe(5000); // frozen while stopped
    s = startStopwatch(s, 100000);
    expect(elapsedMs(s, 102500)).toBe(7500);
  });

  it('records lap splits and marks fastest/slowest only with 2+ laps', () => {
    let s = startStopwatch(initialStopwatch, 0);
    s = lapStopwatch(s, 3000);
    let rows = lapRows(s, 4000);
    expect(rows.map((r) => [r.number, r.ms, r.current])).toEqual([[2, 1000, true], [1, 3000, false]]);
    expect(rows.some((r) => r.fastest || r.slowest)).toBe(false);
    s = lapStopwatch(s, 5000); // lap 2 = 2000
    s = lapStopwatch(s, 9000); // lap 3 = 4000
    rows = lapRows(s, 9500);
    expect(rows.map((r) => r.ms)).toEqual([500, 4000, 2000, 3000]);
    expect(rows.find((r) => r.fastest).number).toBe(2);
    expect(rows.find((r) => r.slowest).number).toBe(3);
    expect(rows[0].fastest || rows[0].slowest).toBe(false); // live lap never marked
  });

  it('formats mm:ss.cc and adds hours when needed', () => {
    expect(formatStopwatch(0)).toBe('00:00.00');
    expect(formatStopwatch(65432)).toBe('01:05.43');
    expect(formatStopwatch(3723450)).toBe('1:02:03.45');
  });
});

describe('Stopwatch screen', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-07T10:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  const time = () => screen.getByTestId('stopwatch-time').textContent;
  const advance = (ms) => act(() => { vi.advanceTimersByTime(ms); });

  it('starts, laps, stops, resumes and resets like the iOS stopwatch', () => {
    const onClose = vi.fn();
    render(<Stopwatch onClose={onClose} />);
    expect(time()).toBe('00:00.00');
    expect(screen.getByText('Reset').closest('button')).toBeDisabled();

    fireEvent.click(screen.getByText('Start'));
    advance(2000);
    expect(time()).toBe('00:02.00');

    fireEvent.click(screen.getByText('Lap')); // lap 1 = 2.00
    advance(1000);
    fireEvent.click(screen.getByText('Lap')); // lap 2 = 1.00
    advance(3000);
    fireEvent.click(screen.getByText('Lap')); // lap 3 = 3.00
    advance(500);

    const rows = screen.getAllByTestId('lap-row');
    expect(rows.map((r) => r.textContent)).toEqual([
      'Lap 400:00.50', 'Lap 300:03.00', 'Lap 200:01.00', 'Lap 100:02.00',
    ]);
    expect(rows.map((r) => r.dataset.lap)).toEqual(['current', 'slowest', 'fastest', 'lap']);

    fireEvent.click(screen.getByText('Stop'));
    expect(time()).toBe('00:06.50');
    advance(10000);
    expect(time()).toBe('00:06.50'); // frozen while stopped

    fireEvent.click(screen.getByText('Start')); // resume
    advance(1500);
    expect(time()).toBe('00:08.00');

    fireEvent.click(screen.getByText('Stop'));
    fireEvent.click(screen.getByText('Reset'));
    expect(time()).toBe('00:00.00');
    expect(screen.queryAllByTestId('lap-row')).toHaveLength(0);

    fireEvent.click(screen.getByText('Back'));
    expect(onClose).toHaveBeenCalled();
  });

  it('stays accurate when ticks are missed (app backgrounded)', () => {
    render(<Stopwatch onClose={() => {}} />);
    fireEvent.click(screen.getByText('Start'));
    // Clock jumps 90s without any interval ticks firing, then one tick.
    act(() => { vi.setSystemTime(Date.now() + 90000); });
    advance(25);
    expect(time()).toBe('01:30.02');
  });
});
