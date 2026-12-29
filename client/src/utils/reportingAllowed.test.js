import { expect, it } from 'vitest';
import { reportingAllowed } from './reportingAllowed';

it('reports from the website and the phone apps, not from a local browser', () => {
  expect(reportingAllowed('replab-fitness.com', false)).toBe(true);
  expect(reportingAllowed('localhost', true)).toBe(true);
  expect(reportingAllowed('localhost', false)).toBe(false);
  expect(reportingAllowed('127.0.0.1', false)).toBe(false);
});
