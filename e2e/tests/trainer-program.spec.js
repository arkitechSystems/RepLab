import { createRequire } from 'module';
import { test, expect } from '@playwright/test';
import { PASSWORD, beginWorkout, createUser, setCheckbox, signIn, today } from './helpers.js';

const { Client } = createRequire(new URL('../../server/package.json', import.meta.url))('pg');

// Test-database only (start-server.mjs refuses anything but localhost).
async function sql(query, params) {
  const url = process.env.E2E_DATABASE_URL || 'postgres://replab:replab@localhost:5433/replab_e2e';
  if (!['localhost', '127.0.0.1'].includes(new URL(url).hostname)) throw new Error('local test database only');
  const db = new Client({ connectionString: url });
  await db.connect();
  try { return (await db.query(query, params)).rows; } finally { await db.end(); }
}

// The fields shared with the trainer spreadsheet (docs/trainer-workout-template.md):
// a trainer fills them in on the website and the client sees and keeps them.
test('a trainer builds a program with technique, goal text, rest and time limit; the client sees it', async ({ page, request }) => {
  const coach = await createUser(request, 'Coach');
  const dana = await createUser(request, 'Dana');
  const [{ id: coachId }] = await sql("UPDATE users SET role = 'trainer', plan = 'Pro' WHERE email = $1 RETURNING id", [coach.email]);
  const [{ id: danaId }] = await sql('SELECT id FROM users WHERE email = $1', [dana.email]);
  await sql('INSERT INTO trainer_clients (trainer_id, client_id) VALUES ($1, $2)', [coachId, danaId]);

  await page.goto('/trainer/login');
  await page.locator('input[type=password]').fill(PASSWORD);
  await page.locator('input:not([type=password]):not([type=hidden]):not([type=checkbox])').first().fill(coach.email);
  await page.locator('button[type=submit]').click();
  await page.waitForURL(/\/trainer$/);
  await page.goto(`/trainer/clients/${danaId}/create-program`);
  await page.locator('#cp-name').fill('Coach Block');
  await page.locator('#cp-weeks').fill('1');
  await page.getByPlaceholder('Workout name (e.g. Upper A)').fill('Push Day');
  await page.getByPlaceholder('Search the exercise library or type a custom exercise').fill('Tempo Dips');
  await page.getByLabel('Technique').selectOption({ label: 'Finisher' });
  await page.getByPlaceholder('Coach notes (optional)').fill('Lean forward');
  await expect(page.getByLabel('Goal text').first()).toBeHidden();
  await page.getByRole('button', { name: /More set options/ }).click();

  // A rest with no goal is refused.
  await page.getByLabel('Rest after this set (seconds)').nth(0).fill('45');
  await page.getByLabel('Week 1 Day 1').selectOption({ label: 'Push Day' });
  await page.locator('#cp-save').click();
  await expect(page.getByText('needs goal reps or goal text')).toBeVisible();

  await page.getByLabel('Goal text').nth(0).fill('AMRAP');
  await page.getByLabel('Goal reps').nth(1).fill('8');
  await page.getByLabel('Time limit for this set (seconds)').nth(1).fill('120');
  await page.getByLabel('Set label').nth(1).fill('2A');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/trainer-form.png`, fullPage: true });
  await page.locator('#cp-save').click();
  await expect(page.getByText('Program "Coach Block" created')).toBeVisible();

  const [{ id: templateId }] = await sql("SELECT id FROM templates WHERE user_id = $1 AND name = 'Push Day'", [danaId]);
  await signIn(page, dana);
  await page.evaluate(() => localStorage.setItem('wf-default-show-goal-reps', 'true'));
  await beginWorkout(page, templateId);
  const seesIt = async () => {
    for (const text of ['Finisher', 'AMRAP', 'Rest 45 seconds', 'Time limit 2 minutes', '2A', 'Lean forward']) {
      await expect(page.getByText(text, { exact: true }).first()).toBeVisible();
    }
  };
  await seesIt();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/client-session.png`, fullPage: true });

  // Still there after a set is saved and the page is reopened.
  const saved = page.waitForResponse((r) => r.url().endsWith('/sessions') && r.request().method() === 'POST' && r.ok());
  await page.getByLabel('Set 1 reps', { exact: true }).fill('20');
  await setCheckbox(page).first().click();
  await saved;
  await page.goto(`/session/${templateId}/${today()}`);
  await seesIt();
});
