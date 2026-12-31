import { describe, it, expect } from 'vitest';
import { zipLocation } from '../zipLocation.js';

describe('zipLocation', () => {
  it('finds the city and state', () => {
    expect(zipLocation('79601')).toEqual({ city: 'Abilene', state: 'TX' });
    expect(zipLocation(' 75001-1234 ')).toEqual({ city: 'Addison', state: 'TX' });
    expect(zipLocation('00901')).toEqual({ city: 'San Juan', state: 'PR' });
    expect(zipLocation(10001)).toEqual({ city: 'New York', state: 'NY' });
  });
  it('gives the state alone for a ZIP missing from the list', () => {
    expect(zipLocation('02101')).toEqual({ city: null, state: 'MA' });
  });
  it('gives nothing for anything that is not a US ZIP code', () => {
    for (const v of [null, undefined, '', '00000', '1234', 'SW1A 1AA', 'K1A 0B1', '750011']) {
      expect(zipLocation(v)).toEqual({ city: null, state: null });
    }
  });
});
