import { test, expect } from '@playwright/test';
import { PASSWORD, signIn, today, serverSession, entry, setCheckbox } from './helpers.js';

const BENCH = 'Barbell Bench Press';
const plusDays = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// Featured Workouts is limited to preview accounts (utils/featureFlags.js), so
// this signs up one of those usernames in the throwaway test database.
async function previewUser(request) {
  const email = `e2e-featured-${Date.now()}@example.com`;
  const res = await request.post('/auth/signup', {
    data: { identifier: email, username: 'wmartin', password: PASSWORD, firstName: 'Test', lastName: 'User', zipCode: '75001' },
  });
  expect(res.status(), await res.text()).toBe(201);
  return { email, token: (await res.json()).token };
}

test('Featured program: add to calendar, open the day from it, log and complete the guided workout', async ({ page, request }) => {
  test.setTimeout(150_000);
  const user = await previewUser(request);
  const headers = { authorization: `Bearer ${user.token}` };
  await signIn(page, user);

  // Add the whole program from its own page.
  await page.goto('/featured-session');

  // Start Program is pinned on screen (no scrolling) and opens Week 1 Day 1.
  const startProgram = page.getByRole('button', { name: /Start Program.*Week 1 · Day 1 · Chest/ });
  await expect(startProgram).toBeInViewport({ ratio: 1 });
  await startProgram.click();
  await expect(page.getByRole('button', { name: 'Start Guided Workout' })).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: 'Week 1', exact: true }).click();
  await expect(startProgram).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: 'All Weeks' }).click();

  await page.getByRole('button', { name: 'Add Program to Calendar' }).click();
  // Day 1 is a Monday, so the prompt suggests the next Monday; start today instead.
  const prompt = page.getByRole('dialog');
  await prompt.locator('input[type=date]').fill(today());
  await prompt.getByRole('button', { name: 'Schedule' }).click();
  await page.waitForURL(/\/calendar/);
  const schedule = await (await request.get(`/schedule?from=${today()}&to=${plusDays(6)}`, { headers })).json();
  expect(schedule).toHaveLength(7);
  expect(schedule.filter((s) => s.isRest)).toHaveLength(1);
  const chest = schedule.find((s) => s.date === today());
  const day2 = schedule.find((s) => s.date === plusDays(1));

  // Tapping today's workout on the calendar opens the guided session.
  await page.getByText(/^Chest \(Week 1\)$/).first().click();
  await page.waitForURL('**/featured-session');
  await page.getByRole('button', { name: 'Start Guided Workout' }).click();
  await expect(page.getByText('Warm Up Set', { exact: true })).toHaveCount(2);
  await expect(page.getByText('Touch-Up Set (85–90% of 1RM)')).toBeVisible();

  // Sets are saved as they're checked. (force: the drag wrapper around each row is
  // aria-disabled, which Playwright reads as the boxes being disabled.)
  await page.getByLabel('Set 1 weight').first().fill('95', { force: true });
  await page.getByLabel('Set 1 reps').first().fill('12', { force: true });
  const check = setCheckbox(page).first();
  await check.evaluate((el) => el.scrollIntoView({ block: 'center' })); // clear of the bottom menu
  await check.click({ force: true });
  await expect.poll(async () => entry(await serverSession(request, user, chest.templateId, today()), BENCH, 1))
    .toMatchObject({ weight: 95, reps: 12, isCompleted: true });

  // A reload keeps the numbers.
  await page.reload();
  await page.getByRole('button', { name: 'Start Guided Workout' }).click();
  await expect(page.getByLabel('Set 1 weight').first()).toHaveValue('95');

  // Walk to the last step and complete it.
  const finish = page.getByRole('button', { name: /Complete Workout/ });
  for (let i = 0; i < 12 && !(await finish.count()); i += 1) {
    await page.getByRole('button', { name: /Up next/i }).click();
  }
  await finish.click();
  await expect.poll(async () => (await serverSession(request, user, chest.templateId, today())).completed).toBe(true);

  // With Day 1 done, the pinned button moves on to Day 2.
  await page.goto('/');
  await page.goto('/featured-session');
  await expect(page.getByRole('button', { name: /Resume Program.*Week 1 · Day 2/ })).toBeInViewport({ ratio: 1 });

  // Any other way in (reminder, week strip, day arrows) uses /session/... and
  // lands in the guided session too, on that workout's own date.
  await page.goto(`/session/${day2.templateId}/${day2.date}`);
  await page.waitForURL('**/featured-session');
  await expect(page.getByRole('button', { name: 'Start Guided Workout' })).toBeVisible();
  expect(await page.evaluate(() => window.history.state.usr)).toMatchObject({ templateId: day2.templateId, date: day2.date });
});
