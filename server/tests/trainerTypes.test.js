// Training types picked on the trainer application (server/trainerTypes.js)
// and the apply body schema. No database.

import { describe, it, expect } from 'vitest';
import { TRAINER_TYPES, cleanTrainerTypes } from '../trainerTypes.js';
import { applyTrainerBody } from '../schemas/auth.js';

describe('trainer types', () => {
  it('offers Fitness and Nutrition only', () => {
    expect(TRAINER_TYPES).toEqual(['Fitness', 'Nutrition']);
  });

  it('keeps only allowed types, de-duplicated, in list order', () => {
    expect(cleanTrainerTypes(['Nutrition', 'Fitness', 'Fitness'])).toEqual(['Fitness', 'Nutrition']);
    expect(cleanTrainerTypes(['Powerlifting', ' Fitness '])).toEqual(['Fitness']);
    expect(cleanTrainerTypes('Nutrition')).toEqual(['Nutrition']); // one ticked checkbox
    expect(cleanTrainerTypes(undefined)).toEqual([]);
    expect(cleanTrainerTypes(['fitness'])).toEqual([]); // exact names only
  });

  it('apply body accepts a list of types and rejects a non-list', () => {
    expect(applyTrainerBody.safeParse({ message: 'hi', specialties: ['Fitness'] }).success).toBe(true);
    expect(applyTrainerBody.safeParse({ message: 'hi' }).success).toBe(true);
    expect(applyTrainerBody.safeParse({ specialties: 'Fitness' }).success).toBe(false);
    expect(applyTrainerBody.safeParse({ specialties: [42] }).success).toBe(false);
  });
});
