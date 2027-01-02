// Profile > My Clients: a trainer answers a request, sees the client's
// workouts set by set, and removes the client.
import { createRequire } from 'module';
import { test, expect } from '@playwright/test';
import { beginWorkout, createUser, createWorkout, logSet, serverSession, signIn, today } from './helpers.js';

const { Client } = createRequire(new URL('../../server/package.json', import.meta.url))('pg');

// Test-database only (start-server.mjs refuses anything but localhost).
async function sql(query, params) {
  const url = process.env.E2E_DATABASE_URL || 'postgres://replab:replab@localhost:5433/replab_e2e';
  if (!['localhost', '127.0.0.1'].includes(new URL(url).hostname)) throw new Error('local test database only');
  const db = new Client({ connectionString: url });
  await db.connect();
  try { return (await db.query(query, params)).rows; } finally { await db.end(); }
}

test('a trainer accepts a client, reads their workout, and removes them', async ({ page: danaPage, request, browser }) => {
  const coach = await createUser(request, 'Coach');
  const dana = await createUser(request, 'Dana');

  // Dana logs one of two sets.
  const workout = await createWorkout(request, dana, 'E2E Client Push', [
    { name: 'Barbell Bench Press', sets: [{ reps: 8, weight: 95 }, { reps: 8, weight: 95 }] },
  ]);
  await signIn(danaPage, dana);
  await beginWorkout(danaPage, workout);
  await logSet(danaPage, 1, 105, 8);
  await expect.poll(async () => (await serverSession(request, dana, workout, today())).entries.some((e) => e.isCompleted)).toBe(true);

  // No card for someone who isn't a trainer.
  await danaPage.goto('/profile');
  await expect(danaPage.getByRole('heading', { name: 'RepLab Profile' })).toBeAttached();
  await expect(danaPage.getByText('MY CLIENTS')).toHaveCount(0);

  // Dana asks Coach to train.
  const [{ id: coachId }] = await sql("UPDATE users SET role = 'trainer' WHERE email = $1 RETURNING id", [coach.email]);
  await sql(`INSERT INTO trainer_requests (trainer_id, client_id, status)
             SELECT $1, id, 'pending' FROM users WHERE email = $2`, [coachId, dana.email]);

  const page = await (await browser.newContext()).newPage();
  await signIn(page, coach);
  await page.goto('/profile');
  await expect(page.getByLabel('1 new requests')).toBeVisible();
  await page.getByRole('button', { name: /MY CLIENTS/ }).click();
  await page.getByRole('button', { name: 'Accept' }).click();
  await page.getByRole('button', { name: /Dana/ }).click();
  await page.getByRole('button', { name: /E2E Client Push/ }).click();
  await expect(page.getByText('Done', { exact: true })).toHaveCount(1);
  await expect(page.getByText('Not checked', { exact: true })).toHaveCount(1);

  await page.goBack();
  await page.getByRole('button', { name: 'Remove client' }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByText('No clients yet')).toBeVisible();
  expect(await sql('SELECT 1 FROM trainer_clients WHERE trainer_id = $1', [coachId])).toHaveLength(0);
});
