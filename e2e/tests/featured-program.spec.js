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
async function previewUser(request, username = 'wmartin') {
  const email = `e2e-featured-${Date.now()}@example.com`;
  const res = await request.post('/auth/signup', {
    data: { identifier: email, username, password: PASSWORD, firstName: 'Test', lastName: 'User', zipCode: '75001' },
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

// Bugs found in the 2026-12-27 audit.
test('Featured program: logged sets survive other devices, other dates and midnight', async ({ page, request }) => {
  test.setTimeout(150_000);
  const user = await previewUser(request, 'dfowler11');
  const headers = { authorization: `Bearer ${user.token}` };
  await signIn(page, user);
  const templates = await (await request.get('/templates', { headers })).json();
  const dayId = (name) => templates.find((t) => t.name === `${name} (Week 1)`).id;
  const [chest, biceps, quads] = ['Chest', 'Biceps / Traps / Rear Delts', 'Quads'].map(dayId);
  const box = (n, what) => page.getByLabel(`Set ${n} ${what}`, { exact: true }).first();
  const start = async () => {
    await page.getByRole('button', { name: 'Start Guided Workout' }).click();
    await expect(box(1, 'weight')).toBeVisible();
  };
  const open = async (id, date) => {
    await page.goto('/app');
    await page.goto(`/session/${id}/${date}`);
    await page.waitForURL('**/featured-session');
    await expect(page.getByRole('button', { name: 'Start Guided Workout' })).toBeVisible();
  };
  const jump = (label) => page.locator('ol button', { hasText: label }).first().click();
  const check = async () => {
    const c = setCheckbox(page).first();
    await c.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await c.click({ force: true });
  };
  const weightOf = async (id, date, name) => Number(entry(await serverSession(request, user, id, date), name, 1)?.weight || 0);
  const otherDevice = (id, name, weight) => request.post('/sessions', { headers, data: {
    templateId: id, date: today(), notes: {}, confirmOverwrite: true, workoutData: { exercises: [] },
    entries: [{ exerciseName: name, setNumber: 1, weight, reps: 12, isCompleted: true, setType: 'warm_up' }],
  } });

  // Logged here, then changed on another device: opening it here shows the new
  // number and doesn't put the old one back.
  await open(chest, today());
  await start();
  await box(1, 'weight').fill('95', { force: true });
  await expect.poll(() => weightOf(chest, today(), BENCH)).toBe(95);
  await otherDevice(chest, BENCH, 200);
  await open(chest, today());
  await start();
  await expect(box(1, 'weight')).toHaveValue('200');
  await page.waitForTimeout(1500);
  expect(await weightOf(chest, today(), BENCH)).toBe(200);

  // Only looked at here, then logged elsewhere: it isn't blank.
  await open(biceps, today());
  await otherDevice(biceps, 'EZ Bar Curl', 65);
  await open(biceps, today());
  await start();
  await expect(box(1, 'weight')).toHaveValue('65');

  // An edit made just before leaving still reaches the server.
  await box(2, 'weight').fill('70', { force: true });
  await page.evaluate(() => { window.history.back(); });
  await expect.poll(async () => Number(entry(await serverSession(request, user, biceps, today()), 'EZ Bar Curl', 2)?.weight || 0)).toBe(70);

  // 10 × 10: editing set 1 leaves the checked sets below it alone.
  await open(quads, today());
  await start();
  await jump('10×10');
  await box(1, 'weight').fill('100', { force: true });
  await check();
  await check();
  await box(1, 'weight').fill('105', { force: true });
  await expect(box(2, 'weight')).toHaveValue('100');
  await expect(box(3, 'weight')).toHaveValue('105');

  // The finisher clock keeps running while another exercise is open.
  await jump('Finisher');
  await check();
  await page.waitForTimeout(3000);
  await jump('10×10');
  await jump('Finisher');
  await expect(page.getByText(/^1:5[0-7]\.\d\d$/)).toBeVisible();

  // After a workout from another date, the next one picked is today's.
  await open(chest, plusDays(-1));
  await start();
  await jump('Abs');
  await box(1, 'reps').fill('10', { force: true });
  await page.getByRole('button', { name: /Complete Workout/ }).click();
  await page.getByRole('button', { name: /Back to Week 1/ }).click();
  await page.getByText('Biceps / Traps / Rear Delts').first().click();
  await start();
  await expect(box(1, 'weight')).toHaveValue('65');

  // Midnight passes mid-workout: the numbers stay.
  const late = new Date();
  late.setHours(23, 58, 0, 0);
  await page.clock.install({ time: late });
  await page.goto('/app');
  await page.goto('/featured-session');
  await page.getByRole('button', { name: /(Start|Resume) Program/ }).click();
  await page.getByRole('button', { name: 'Start Guided Workout' }).click();
  await page.clock.runFor(4000);
  await box(2, 'weight').fill('45', { force: true });
  await page.clock.runFor(150_000);
  await expect(box(2, 'weight')).toHaveValue('45');
});
