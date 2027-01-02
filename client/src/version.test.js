import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from './version';

it('the app version matches the iOS version', () => {
  const project = fs.readFileSync(path.resolve(__dirname, '../ios/App/App.xcodeproj/project.pbxproj'), 'utf8');
  const versions = [...project.matchAll(/MARKETING_VERSION = ([^;]+);/g)].map((m) => m[1]);
  expect(versions.length).toBeGreaterThan(0);
  for (const v of versions) expect(v).toBe(APP_VERSION);
});
