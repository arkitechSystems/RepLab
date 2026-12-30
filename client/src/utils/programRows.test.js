import { describe, expect, it } from 'vitest';
import { keepProgramFields, keepProgramSetFields, restText, withProgramRows } from './programRows';

describe('withProgramRows', () => {
  it('returns an ordinary exercise untouched', () => {
    const ex = { name: 'Squat', sets: [{ setNumber: 1, plannedReps: 5 }] };
    expect(withProgramRows(ex)).toBe(ex);
  });

  it('adds the technique band, rest lines between sets and time limits', () => {
    const ex = { name: 'Dips', technique: 'finisher', sets: [
      { setNumber: 1, restSeconds: 60 }, { setNumber: 2, setTimerSeconds: 120, restSeconds: 90 },
    ] };
    const out = withProgramRows(ex);
    expect(out.sets[0].groupHeader).toBe('Finisher');
    expect(out.sets[0].restLineBefore).toBeUndefined();
    expect(out.sets[1]).toMatchObject({ groupHeader: 'Time limit 2 minutes', restLineBefore: 'Rest 60 seconds' });
    expect(withProgramRows(ex)).toBe(out); // same object, so the memoized card doesn't re-render
    expect(ex.sets[0].groupHeader).toBeUndefined(); // the workout itself is never changed
  });

  it('shows a first-set time limit beside the technique', () => {
    const out = withProgramRows({ technique: 'finisher', sets: [{ setTimerSeconds: 45 }] });
    expect(out.sets[0]).toMatchObject({ groupHeader: 'Finisher', groupHeaderTag: 'Time limit 45 seconds' });
  });

  it('ignores an unknown technique', () => {
    const ex = { technique: 'nope', sets: [{}] };
    expect(withProgramRows(ex)).toBe(ex);
  });
});

it('restText', () => {
  expect([30, 60, 90, 120, 150].map(restText)).toEqual(['30 seconds', '60 seconds', '1:30', '2 minutes', '2:30']);
});

it('keeps only the program fields that are set', () => {
  expect(keepProgramFields({ name: 'x', programNotes: 'cue', technique: 'abs' })).toEqual({ programNotes: 'cue', technique: 'abs' });
  expect(keepProgramFields({ name: 'x' })).toEqual({});
  expect(keepProgramSetFields({ setNumber: 1, setLabel: '2A', targetText: 'Fail', restSeconds: 0, setTimerSeconds: 30 }))
    .toEqual({ setLabel: '2A', targetText: 'Fail', restSeconds: 0, setTimerSeconds: 30 });
});
