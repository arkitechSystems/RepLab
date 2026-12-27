import { describe, it, expect } from 'vitest';
import { inferMuscle } from './muscleAllocation';
import { classifyExercise } from './muscleGroup';

describe('muscle group from the exercise name', () => {
  it('counts Nordic curls as hamstrings, not biceps', () => {
    expect(inferMuscle('GHD Nordic Curl')).toBe('Hamstrings');
    expect(classifyExercise('GHD Nordic Curl')).toBe('Hamstrings');
    expect(inferMuscle('Cable Curl')).toBe('Biceps');
  });
});
