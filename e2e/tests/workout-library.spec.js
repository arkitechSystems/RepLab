import { test, expect } from '@playwright/test';
import { createUser, signIn, today } from './helpers.js';

// Add + (beside Share) on a workout in a Browse Library program puts just that
// workout on the calendar, not the whole program.
test('Add + on a library workout puts one workout on the calendar', async ({ page, request }) => {
  const user = await createUser(request);
  const headers = { authorization: `Bearer ${user.token}` };
  await signIn(page, user);
  await page.goto('/app');
  await page.locator('[data-tutorial="browse-library"]').first().click();
  await page.getByText(/Mentzer/).first().click(); // flips the card
  await page.getByRole('button', { name: 'View Program' }).first().dispatchEvent('click'); // mid-flip, a real click never settles
  await page.getByText('WEEK 1', { exact: true }).click();
  const add = page.getByRole('button', { name: /^Add .* to calendar$/ }).first();
  await expect(add).toBeVisible();
  const shareBox = await page.getByTitle('Invite a friend').first().boundingBox();
  const addBox = await add.boundingBox();
  expect(shareBox.x - (addBox.x + addBox.width)).toBeLessThan(24); // side by side
  if (process.env.E2E_SHOTS) { await page.waitForTimeout(800); await page.screenshot({ path: `${process.env.E2E_SHOTS}/library-add.png` }); }
  const name = (await add.getAttribute('aria-label')).replace(/^Add (.*) to calendar$/, '$1');
  await add.click();
  await page.getByRole('dialog', { name: 'ADD WORKOUT' }).getByRole('button', { name: 'Begin Today' }).click();
  await page.waitForURL(/\/calendar/);
  const d = new Date(Date.now() + 30 * 864e5);
  const nextMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const schedule = await (await request.get(`/schedule?from=${today()}&to=${nextMonth}`, { headers })).json();
  expect(schedule).toHaveLength(1);
  expect(schedule[0]).toMatchObject({ date: today(), templateName: name, singleWorkout: true });
});

// Open to every account since 2026-12-28 (Will's Beginner Program stays owner-only).
test('any user can open Featured Workouts; Browse Library still opens the library', async ({ page, request }) => {
  const user = await createUser(request);
  await signIn(page, user);
  await page.goto('/app');
  await page.getByRole('button', { name: 'Browse Library' }).first().click();
  await expect(page.getByText('WORKOUT LIBRARY', { exact: true }).first()).toBeVisible();
  await page.goto('/app');
  await page.getByText('FEATURED WORKOUTS', { exact: true }).first().click();
  await expect(page.getByRole('button', { name: 'Start Program' })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("WILL'S BEGINNER PROGRAM")).toHaveCount(0);
  await page.getByRole('button', { name: 'Program Overview' }).click();
  await page.waitForURL('**/featured-session');
  await expect(page.getByRole('link', { name: 'Download PDF' })).toBeVisible();
  await page.goto('/pre-gym');
  await page.waitForURL(/\/app$/);
  // Community is owner-only: see docs/community-moderation.md for what is left.
  await page.goto('/community');
  await page.waitForURL(/\/app$/);
  await page.goto('/utilities');
  await expect(page.getByText('HIIT Timer')).toBeVisible();
  await expect(page.getByText('Community')).toHaveCount(0);
});
