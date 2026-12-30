import { describe, expect, it } from 'vitest';
import { communityName, isOffensive } from '../contentFilter.js';

describe('isOffensive', () => {
  it.each(['fuck', 'fuckface99', 'sh1t', 'f u c k', 'f.u.c.k', 'n1gger', 'faggot', 'cunt', 'hitler88', 'bitch curls'])('catches %s', (t) => {
    expect(isOffensive(t)).toBe(true);
  });
  it.each([
    'Snatch', 'Power Snatch', 'Hip Thrust', 'Skull Crushers', 'Nutcracker', 'Ass to Grass Squat', 'Butt Blaster',
    'Assisted Pull-Up', 'T Bar Row', 'Y T W Raise', 'Pec Deck', 'JM Press', 'wmartin', 'bdickson', 'jcockburn', 'scummings', '', null, undefined,
  ])('allows %s', (t) => {
    expect(isOffensive(t)).toBe(false);
  });
});

it('communityName hides an offensive username', () => {
  expect(communityName({ username: 'annlifts', account_id: 7 })).toBe('annlifts');
  expect(communityName({ username: 'fuckface', account_id: 7 })).toBe('Lifter #7');
  expect(communityName({ username: 'fuckface' })).toBe('Lifter');
  expect(communityName({ username: null }, 'A lifter')).toBe('A lifter');
});
