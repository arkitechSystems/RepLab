import { test, expect } from '@playwright/test';
import { PASSWORD, signIn, today, serverSession, entry, setCheckbox, uncheckSet } from './helpers.js';

const BENCH = 'Barbell Bench Press';
const plusDays = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// Signs up a fixed username in the throwaway test database: wmartin is the owner
// account, dfowler11 an ordinary one here.
async function previewUser(request, username = 'wmartin') {
  const email = `e2e-featured-${Date.now()}@example.com`;
  const res = await request.post('/auth/signup', {
    data: { identifier: email, username, password: PASSWORD, firstName: 'Test', lastName: 'User', zipCode: '75001' },
  });
  expect(res.status(), await res.text()).toBe(201);
  return { email, token: (await res.json()).token };
}

test('Featured program: add to calendar, open the day from it, log and complete the guided workout', async ({ page, request }) => {
  test.setTimeout(300_000);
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

  // Download PDF is the ready-made printable program, not a page built on the spot.
  const pdfHref = await page.getByRole('link', { name: 'Download PDF' }).getAttribute('href');
  const pdf = await request.get(pdfHref);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()['content-type']).toContain('application/pdf');
  expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-');

  // Sample calendar, as on every other program's page.
  const shots = process.env.E2E_SHOTS;
  await page.getByRole('button', { name: 'Weekly', exact: true }).click();
  await page.getByRole('button', { name: 'Week 1 · Day 1 · Mon: Chest (Week 1)' }).click();
  await expect(page.getByRole('dialog').getByText(BENCH).first()).toBeVisible();
  await page.keyboard.press('Escape');
  if (await page.getByRole('dialog').count()) await page.mouse.click(5, 5);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  if (shots) await page.screenshot({ path: `${shots}/sample-week.png`, fullPage: true });
  await page.getByRole('button', { name: 'Monthly', exact: true }).click();
  await expect(page.getByText(/coming soon/i)).toHaveCount(0); // all 8 weeks are built
  await page.getByRole('button', { name: 'List', exact: true }).click();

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

  // Tapping today's workout on the calendar goes straight to the first exercise
  // (no overview), and Back returns to the calendar.
  const openFromCalendar = async () => {
    await page.getByText(/^Chest \(Week 1\)$/).first().click();
    await page.waitForURL('**/featured-session');
    await expect(page.getByText('Exercise 1 of', { exact: false })).toBeVisible({ timeout: 15_000 });
  };
  await openFromCalendar();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.waitForURL(/\/calendar/);
  await openFromCalendar();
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
  await expect(page.getByLabel('Set 1 weight').first()).toHaveValue('95', { timeout: 15_000 });

  // Walk to the last step and complete it.
  const finish = page.getByRole('button', { name: /Complete Workout/ });
  const toLastStep = async () => {
    await page.locator('ol button').last().click();
  };
  const nextStep = () => page.getByRole('button', { name: /Up next/i }).click();
  await nextStep();
  await expect(page.getByText('Pick a weight you feel is your 8-rep max and go until failure.')).toHaveCount(1);
  if (shots) await page.screenshot({ path: `${shots}/rest-pause.png`, fullPage: true });
  // 10 × 10: checking a set starts the rest row under it (no Skip button).
  await nextStep();
  const rests = page.getByRole('timer');
  await expect(rests).toHaveCount(9);
  await setCheckbox(page).first().click({ force: true });
  await expect(rests.first()).toHaveText(/^Rest0:5\d$/);
  await expect(page.getByRole('button', { name: 'Skip' })).toHaveCount(0);
  if (shots) await page.screenshot({ path: `${shots}/ten-by-ten.png`, fullPage: true });
  await uncheckSet(page);
  await expect(rests.first()).toHaveText('Rest1:00');
  await nextStep();
  if (shots) await page.screenshot({ path: `${shots}/pause.png`, fullPage: true });
  // 5-Second Eccentric: "every" stands out in the description.
  await nextStep();
  await expect(page.locator('strong', { hasText: /^every$/ })).toHaveCSS('text-decoration-line', 'underline');
  const howCard = page.getByText('How This One Works', { exact: true }).locator('..');
  await expect(howCard).toHaveText('How This One WorksLower the weight slowly for a full 5-second count on every rep.');
  if (shots) await page.screenshot({ path: `${shots}/eccentric.png`, fullPage: true });
  for (let i = 0; i < 12 && !(await finish.count()); i += 1) await nextStep();
  await finish.click();
  await expect.poll(async () => (await serverSession(request, user, chest.templateId, today())).completed).toBe(true);

  // The same finish screen as a regular workout: sets listed by exercise.
  await page.getByRole('button', { name: new RegExp(BENCH) }).first().click();
  await expect(page.getByText('95 lbs × 12 reps')).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/finish.png` });

  // Continue goes to Progress, and Back from there doesn't reopen the workout.
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.waitForURL('**/progress');
  await page.goBack();
  await page.waitForURL(/\/calendar/);

  // Reopened, the finished workout is locked until Undo Completion.
  await page.goto(`/session/${chest.templateId}/${today()}`);
  const undo = page.getByRole('button', { name: 'Undo Completion' });
  await expect(undo).toBeVisible();
  await check.click({ force: true });
  await page.waitForTimeout(1500);
  expect(entry(await serverSession(request, user, chest.templateId, today()), BENCH, 1)).toMatchObject({ weight: 95, isCompleted: true });
  await undo.click();
  await expect(undo).toHaveCount(0);
  await expect.poll(async () => (await serverSession(request, user, chest.templateId, today())).completed).toBe(false);
  await toLastStep();
  await finish.click();
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeVisible();
  await expect.poll(async () => (await serverSession(request, user, chest.templateId, today())).completed).toBe(true);

  // One featured workout can be added to any single day from the calendar.
  const restDay = new Date();
  restDay.setDate(restDay.getDate() + 6);
  restDay.setDate(restDay.getDate() - restDay.getDay()); // that week's Sunday
  await page.goto(`/calendar?view=week&week=${restDay.getFullYear()}-${String(restDay.getMonth() + 1).padStart(2, '0')}-${String(restDay.getDate()).padStart(2, '0')}`);
  await page.getByText('Rest Day', { exact: true }).first().click();
  const picker = page.getByRole('dialog').filter({ has: page.getByPlaceholder('Search workouts...') });
  if (shots) await page.screenshot({ path: `${shots}/picker.png` });
  await picker.getByRole('button', { name: /^Quads \(Week 1\)/ }).click();
  await expect(picker).toHaveCount(0);
  await expect.poll(async () => (await (await request.get(`/schedule?from=${plusDays(-7)}&to=${plusDays(14)}`, { headers })).json())
    .filter((s) => s.templateName === 'Quads (Week 1)').length).toBe(2);

  // With Day 1 done, the pinned button moves on to Day 2.
  await page.goto('/');
  await page.goto('/featured-session');
  await expect(page.getByRole('button', { name: /Resume Program.*Week 1 · Day 2/ })).toBeInViewport({ ratio: 1 });

  // Any other way in (reminder, week strip, day arrows) uses /session/... and
  // lands in the guided session too, on that workout's own date.
  await page.goto(`/session/${day2.templateId}/${day2.date}`);
  await page.waitForURL('**/featured-session');
  // It's tomorrow's workout, so it asks first (like a regular workout session).
  const ask = page.getByRole('dialog', { name: 'Different Date' });
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toHaveCount(0);
  await expect(page.getByText('Exercise 1 of', { exact: false })).toHaveCount(0);
  await page.getByRole('button', { name: 'Start Guided Workout' }).click();
  await ask.getByRole('button', { name: 'Start Anyway' }).click();
  await expect(page.getByText('Exercise 1 of', { exact: false })).toBeVisible({ timeout: 15_000 });
  // Nothing logged: it can't be completed.
  await toLastStep();
  await finish.click();
  await expect(page.getByText('Log at least one set before completing your workout.')).toBeVisible();
  expect((await serverSession(request, user, day2.templateId, day2.date))?.completed).not.toBe(true);
  expect(await page.evaluate(() => window.history.state.usr)).toMatchObject({ templateId: day2.templateId, date: day2.date });
});

// Bugs found in the 2026-12-27 audit.
test('Featured program: logged sets survive other devices, other dates and midnight', async ({ page, request }) => {
  test.setTimeout(240_000);
  const user = await previewUser(request, 'dfowler11');
  const headers = { authorization: `Bearer ${user.token}` };
  await signIn(page, user);
  // Will's Beginner Program is for the owner only, not other accounts.
  await page.goto('/pre-gym');
  await page.waitForURL(/\/app$/);
  const templates = await (await request.get('/templates', { headers })).json();
  const dayId = (name) => templates.find((t) => t.name === `${name} (Week 1)`).id;
  const [chest, biceps, quads] = ['Chest', 'Biceps / Traps / Rear Delts', 'Quads'].map(dayId);
  const box = (n, what) => page.getByLabel(`Set ${n} ${what}`, { exact: true }).first();
  const started = () => expect(box(1, 'weight')).toBeVisible({ timeout: 15_000 });
  const start = async () => {
    await page.getByRole('button', { name: 'Start Guided Workout' }).click();
    await started();
  };
  const open = async (id, date) => {
    await page.goto('/app');
    await page.goto(`/session/${id}/${date}`);
    await page.waitForURL('**/featured-session');
    if (date !== today()) await page.getByRole('button', { name: 'Start Anyway' }).click();
    await started(); // a dated day starts by itself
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
  await box(1, 'weight').fill('95', { force: true });
  await expect.poll(() => weightOf(chest, today(), BENCH)).toBe(95);
  await otherDevice(chest, BENCH, 200);
  await open(chest, today());
  await expect(box(1, 'weight')).toHaveValue('200');
  await page.waitForTimeout(1500);
  expect(await weightOf(chest, today(), BENCH)).toBe(200);

  // Only looked at here, then logged elsewhere: it isn't blank.
  await open(biceps, today());
  await otherDevice(biceps, 'EZ Bar Curl', 65);
  await open(biceps, today());
  await expect(box(1, 'weight')).toHaveValue('65');

  // An edit made just before leaving still reaches the server.
  await box(2, 'weight').fill('70', { force: true });
  await page.getByRole('navigation').getByText('Calendar', { exact: true }).click();
  await page.waitForURL(/\/calendar/);
  await expect.poll(async () => Number(entry(await serverSession(request, user, biceps, today()), 'EZ Bar Curl', 2)?.weight || 0)).toBe(70);

  // Closing the page can cut that send off; the edit is kept on the phone and
  // sent when the workout is opened again.
  await open(biceps, today());
  await box(2, 'weight').fill('75', { force: true });
  await open(biceps, today()); // loads a new page, dropping this one
  await expect(box(2, 'weight')).toHaveValue('75');
  await expect.poll(() => serverSession(request, user, biceps, today()).then((s) => Number(entry(s, 'EZ Bar Curl', 2)?.weight || 0))).toBe(75);

  // 10 × 10: editing set 1 leaves the checked sets below it alone.
  await open(quads, today());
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
  await jump('Abs');
  await check(); // logs the reps already filled in
  await page.getByRole('button', { name: /Complete Workout/ }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.waitForURL('**/progress');
  await page.goto('/featured-session');
  await page.getByRole('button', { name: /Resume Program.*Biceps/ }).click();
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

// Weeks 2–8: goals per set, single workouts, and repeating the program.
const CHEST_1 = [[BENCH, 1, 95, 12], [BENCH, 4, 185, 8], [BENCH, 5, 180, 8], [BENCH, 6, 180, 4], [BENCH, 7, 175, 8], [BENCH, 8, 175, 5]];
async function programDays(request, headers) {
  const templates = await (await request.get('/templates', { headers })).json();
  const program = (await (await request.get('/programs', { headers })).json()).find((p) => p.isFeatured);
  const days = templates.filter((t) => t.programId === program.id && !t.isRest).sort((a, b) => a.sortOrder - b.sortOrder);
  expect(days).toHaveLength(48);
  return days;
}
// A completed workout: entries = [[exercise, set, weight, reps], …].
async function logDone(request, headers, t, date, entries) {
  const r = await request.post('/sessions', { headers, data: { templateId: t.id, date, notes: {}, workoutData: { exercises: [] },
    entries: entries.map(([exerciseName, setNumber, weight, reps]) => ({ exerciseName, setNumber, weight, reps, isCompleted: true, setType: 'straight' })) } });
  expect(r.ok(), await r.text()).toBe(true);
  expect((await request.put('/sessions/complete', { headers, data: { templateId: t.id, date, completed: true } })).ok()).toBe(true);
}
// Goal cells of a row = the two cells before each box, by the row's own text.
const goalCells = (page) => page.evaluate(() => [...document.querySelectorAll('input[aria-label$=" weight"]')].map((w) => {
  const row = w.closest('.xc-cell').parentElement;
  const cells = [...row.querySelectorAll('.xc-cell')];
  const i = cells.indexOf(w.closest('.xc-cell'));
  return [cells[i - 1].innerText.trim(), cells[i + 1].innerText.trim()].join(' x ');
}));
const jumpTo = (page, label) => page.locator('ol button', { hasText: label }).first().click();

test('Featured program: each set keeps its own goal, and single workouts stay out of it', async ({ page, request }) => {
  test.setTimeout(240_000);
  const user = await previewUser(request, 'wmartin');
  const headers = { authorization: `Bearer ${user.token}` };
  const days = await programDays(request, headers);
  const byName = (name) => days.find((t) => t.name === name);
  const exercises = (t) => t.exercises.map((e) => ({ name: e.name, technique: e.technique, sets: e.sets.map((s) => [s.setNumber, s.setLabel, s.plannedReps, s.targetText]) }));
  for (let w = 2; w <= 8; w += 1) expect(exercises(byName(`Chest (Week ${w})`))).toEqual(exercises(byName('Chest (Week 1)')));

  const chest = byName('Chest (Week 1)');
  const finisher = chest.exercises.find((e) => e.technique === 'finisher');
  // Bench sets 1–3 are the warm-up card; 4 = set 1, 5–6 = 2A / 2B, 7–8 = 3A / 3B.
  await logDone(request, headers, chest, plusDays(-60), [...CHEST_1, [finisher.name, finisher.sets[0].setNumber, 50, 30]]);

  await signIn(page, user);
  const open = async (t, date = today()) => {
    await page.goto('/app');
    await page.goto(`/session/${t.id}/${date}`);
    await page.waitForURL('**/featured-session');
    await expect(page.getByLabel('Set 1 weight').first()).toBeVisible({ timeout: 15_000 });
  };
  const goals = () => goalCells(page);
  const shots = process.env.E2E_SHOTS;

  // Week 2, the first time: a pop-up says where the goals come from.
  const week2 = byName('Chest (Week 2)');
  await page.goto('/app');
  await page.goto(`/session/${week2.id}/${today()}`);
  const newGoals = page.getByRole('dialog', { name: 'Your New Goals' });
  await expect(newGoals).toContainText('your personal best for each set from the previous weeks');
  if (shots) { await page.waitForTimeout(4000); await page.screenshot({ path: `${shots}/week2-popup.png` }); }
  await newGoals.getByRole('button', { name: "Let's Go" }).click();
  await expect(newGoals).toHaveCount(0);
  await expect.poll(async () => (await goals())[0]).toBe('95 x 12');
  const boxes = () => page.evaluate(() => [...document.querySelectorAll('input[aria-label$=" weight"]')].map((w) =>
    `${w.value} x ${document.querySelector(`input[aria-label="${w.getAttribute('aria-label').replace('weight', 'reps')}"]`).value}`));
  await expect(page.locator('.xc-spotlight')).toHaveCount(2); // the first row's weight and reps
  await expect(page.locator('.xc-spotlight input')).toHaveCount(2);
  expect(await page.locator('.xc-spotlight input').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual(['Set 1 weight', 'Set 1 reps']);
  if (shots) await page.screenshot({ path: `${shots}/glow.png` });
  await page.getByLabel('Set 1 weight').first().focus();
  await expect(page.locator('.xc-spotlight')).toHaveCount(0); // selecting either box stops both
  await expect(page.getByText('How This One Works', { exact: true }).locator('..')).toHaveText('How This One Works2 warm-up sets + 1 touch-up set');
  if (shots) await page.screenshot({ path: `${shots}/week2-first.png`, fullPage: true });
  await jumpTo(page, 'Rest-pause');
  await expect(page.locator('.xc-spotlight')).toHaveCount(0);
  await expect.poll(goals).toEqual(['185 x 8', '180 x 8', '180 x 4', '175 x 8', '175 x 5']);
  // The boxes start at the goals; checking a set logs what they show.
  expect(await boxes()).toEqual(['185 x 8', '180 x 8', '180 x 4', '175 x 8', '175 x 5']);
  expect(await page.evaluate(() => document.querySelector('input[aria-label="Set 1 weight"]').getBoundingClientRect().top
    < [...document.querySelectorAll('p')].find((p) => p.textContent === 'How This One Works').getBoundingClientRect().top)).toBe(true);
  if (shots) await page.screenshot({ path: `${shots}/week2-goals.png`, fullPage: true });
  const checkNext = async () => {
    const c = setCheckbox(page).first();
    await c.evaluate((el) => el.scrollIntoView({ block: 'center' })); // clear of the bottom menu
    await c.click({ force: true });
  };
  await checkNext(); // the same
  await page.getByLabel('Set 2 reps').first().fill('9', { force: true }); // more
  await checkNext();
  await page.getByLabel('Set 4 weight').first().fill('170', { force: true }); // less, and its B row
  await checkNext();
  await expect.poll(async () => {
    const s = await serverSession(request, user, week2.id, today());
    return [4, 5, 6, 7, 8].map((n) => { const e = entry(s, BENCH, n); return e?.isCompleted ? `${Number(e.weight)} x ${e.reps}` : null; });
  }).toEqual(['185 x 8', '180 x 9', '180 x 4', '170 x 8', '170 x 5']);
  await jumpTo(page, 'Finisher');
  await expect.poll(goals).toEqual(['50 x 30', '50 x 60']);
  await page.getByLabel('Set 1 weight').first().fill('55', { force: true });
  await page.getByLabel('Set 1 reps').first().fill('28', { force: true });
  await expect.poll(goals).toEqual(['50 x 30', '55 x 56']);
  expect(await boxes()).toEqual(['55 x 28', '55 x 56']);

  // The summary: green for more volume than before, red for less, plain for the same.
  await page.locator('ol button').last().click();
  await page.getByRole('button', { name: /Complete Workout/ }).click();
  await expect(page.getByText('Volume compared with your best from earlier weeks', { exact: false })).toBeVisible();
  await expect(page.locator('[data-trend="up"]')).toHaveText(/180 lbs × 9 reps/);
  await expect(page.locator('[data-trend="down"]')).toHaveText([/170 lbs × 8 reps/, /170 lbs × 5 reps/]);
  if (shots) {
    await page.locator('[data-trend="up"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${shots}/week2-summary.png` });
  }

  // The same workout added from the calendar on its own: not the program's.
  const week5 = byName('Chest (Week 5)');
  expect((await request.put('/schedule', { headers, data: { schedule: [{ date: plusDays(-1), templateId: week5.id, singleWorkout: true }] } })).ok()).toBe(true);
  await logDone(request, headers, week5, plusDays(-1), [[BENCH, 4, 400, 10]]);
  await open(byName('Chest (Week 3)'));
  await jumpTo(page, 'Rest-pause');
  await expect.poll(async () => (await goals())[0]).toBe('185 x 8');
});

test('Featured program: the first row\'s glow stops for both boxes', async ({ page, request }) => {
  const user = await previewUser(request, 'wmartin');
  const days = await programDays(request, { authorization: `Bearer ${user.token}` });
  const named = (name) => days.find((t) => t.name === name);
  await signIn(page, user);
  const glow = page.locator('.xc-spotlight');
  const open = async (t) => {
    await page.goto('/app');
    await page.goto(`/session/${t.id}/${today()}`);
    await page.waitForURL('**/featured-session');
    await expect(glow).toHaveCount(2, { timeout: 15_000 });
  };
  // Selecting the reps box stops both, and they stay off after leaving the exercise.
  await open(named('Chest (Week 1)'));
  await page.getByLabel('Set 1 reps').first().focus();
  await expect(glow).toHaveCount(0);
  await jumpTo(page, 'Rest-pause');
  await page.locator('ol button').first().click();
  await expect(page.getByLabel('Set 1 weight').first()).toBeVisible();
  await expect(glow).toHaveCount(0);
  // Checking a set stops both too, and unchecking it doesn't bring them back.
  await open(named('Back (Week 1)'));
  const checked = page.getByLabel('Mark set incomplete');
  await expect(async () => { // the page may still be scrolling into place
    if (!(await checked.count())) {
      const box = setCheckbox(page).first();
      await box.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await box.click({ force: true });
    }
    await expect(checked).toHaveCount(1, { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect(glow).toHaveCount(0);
  await page.getByLabel('Mark set incomplete').first().click({ force: true });
  await expect(page.getByLabel('Mark set incomplete')).toHaveCount(0);
  await expect(glow).toHaveCount(0);
});

test('Featured program: repeating it asks whose numbers are the goals', async ({ page, request }) => {
  test.setTimeout(240_000);
  const user = await previewUser(request, 'dfowler11');
  const headers = { authorization: `Bearer ${user.token}` };
  const days = await programDays(request, headers);
  const chest = days[0];
  // The whole program, 48 workouts, with a heavier Week 8.
  const entriesFor = (t) => (t === chest ? CHEST_1 : t.name === 'Chest (Week 8)' ? [[BENCH, 4, 225, 8]] : [[t.exercises.find((e) => !e.isSectionHeader).name, 1, 50, 10]]);
  for (let i = 0; i < days.length; i += 4) {
    await Promise.all(days.slice(i, i + 4).map((t, j) => logDone(request, headers, t, plusDays(-60 + i + j), entriesFor(t))));
  }
  const pbs = async () => (await request.get(`/pbs?templateId=${chest.id}`, { headers })).json();
  const pbsBefore = await pbs();
  const goals = () => goalCells(page);
  const shots = process.env.E2E_SHOTS;

  await signIn(page, user);
  await page.goto('/featured-session');
  const restart = page.getByRole('button', { name: /Restart Program.*Week 1 · Day 1/ });
  const ask = page.getByRole('dialog', { name: /completed this program before/ });
  const restartWith = async (choice) => {
    await restart.click();
    await expect(ask).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/repeat.png` });
    await ask.getByRole('button', { name: choice }).click();
    await page.getByRole('button', { name: 'Start Guided Workout' }).click();
    await jumpTo(page, 'Rest-pause');
  };
  await restartWith('My First-Time Numbers');
  await expect.poll(async () => (await goals())[0]).toBe('185 x 8');
  await page.goto('/app');
  await page.goto('/featured-session');
  await restartWith('Best PR for Each Set');
  await expect.poll(async () => (await goals())[0]).toBe('225 x 8');
  expect(await pbs()).toEqual(pbsBefore); // goals never change PRs

  // Add Program to Calendar asks too, before the start date.
  await page.goto('/app');
  await page.goto('/featured-session');
  await page.getByRole('button', { name: 'Add Program to Calendar' }).click();
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'My First-Time Numbers' }).click();
  const prompt = page.getByRole('dialog');
  await prompt.locator('input[type=date]').fill(plusDays(1));
  await prompt.getByRole('button', { name: 'Schedule' }).click();
  await page.waitForURL(/\/calendar/);
  const next = await (await request.get(`/sessions/program-goals/${chest.id}/${plusDays(1)}`, { headers })).json();
  expect(next.mode).toBe('first');
  expect(next.goals[BENCH][4]).toEqual({ weight: 185, reps: 8 });
  const scheduled = await (await request.get(`/schedule?from=${plusDays(1)}&to=${plusDays(56)}`, { headers })).json();
  expect(scheduled).toHaveLength(56);
});

test('Featured program: Add + puts one workout on the calendar, with the library\'s overwrite warning', async ({ page, request }) => {
  test.setTimeout(180_000);
  const user = await previewUser(request, 'wmartin');
  const headers = { authorization: `Bearer ${user.token}` };
  const days = await programDays(request, headers);
  const id = (name) => days.find((t) => t.name === name).id;
  const scheduled = async (date) => (await (await request.get(`/schedule?from=${date}&to=${date}`, { headers })).json())[0];
  const shots = process.env.E2E_SHOTS;
  await signIn(page, user);

  // From the week list: Begin Today → the calendar.
  await page.goto('/featured-session');
  await page.getByText('WEEK 2', { exact: true }).click();
  const addQuads = page.getByRole('button', { name: 'Add Quads (Week 2) to calendar' });
  await addQuads.scrollIntoViewIfNeeded();
  if (shots) await page.screenshot({ path: `${shots}/add-list.png` });
  await addQuads.click();
  const add = page.getByRole('dialog', { name: 'ADD WORKOUT' });
  await expect(add).toContainText('Quads (Week 2)');
  if (shots) await page.screenshot({ path: `${shots}/add-modal.png` });
  await add.getByRole('button', { name: 'Begin Today' }).click();
  await page.waitForURL(/\/calendar/);
  expect(await scheduled(today())).toMatchObject({ templateId: id('Quads (Week 2)'), singleWorkout: true });

  // Opening it from the calendar starts the guided walkthrough.
  await page.getByText(/^Quads \(Week 2\)$/).first().click();
  await page.waitForURL('**/featured-session');
  await expect(page.getByText('Exercise 1 of', { exact: false })).toBeVisible({ timeout: 15_000 });

  // The program decides the set types: shown on each set, not changeable.
  await expect(page.getByText('WU', { exact: true }).first()).toBeVisible();
  await expect(page.getByLabel(/^Set \d+ type$/)).toHaveCount(0);

  // From a week's page, onto the same day: warns first. Cancel keeps the day.
  await page.goto('/app'); // the same address again would just reload the open workout
  await page.goto('/featured-session');
  await page.getByText('WEEK 1', { exact: true }).click();
  await page.getByRole('button', { name: 'Go to Week 1' }).click();
  await page.getByRole('button', { name: 'Add Chest (Week 1) to calendar' }).click();
  if (shots) await page.screenshot({ path: `${shots}/add-week.png` });
  await add.getByRole('button', { name: 'Begin Today' }).click();
  const warning = page.getByRole('dialog', { name: /OVERWRITE/ });
  await expect(warning).toContainText('Quads (Week 2)');
  if (shots) await page.screenshot({ path: `${shots}/add-overwrite.png` });
  await warning.getByRole('button', { name: 'Cancel' }).click();
  expect((await scheduled(today())).templateId).toBe(id('Quads (Week 2)'));
  await add.getByRole('button', { name: 'Begin Today' }).click();
  await warning.getByRole('button', { name: 'Overwrite' }).click();
  await page.waitForURL(/\/calendar/);
  expect((await scheduled(today())).templateId).toBe(id('Chest (Week 1)'));

  // Choose Date.
  await page.goto('/featured-session');
  await page.getByText('WEEK 1', { exact: true }).click();
  await page.getByRole('button', { name: 'Add Back (Week 1) to calendar' }).click();
  await add.getByRole('button', { name: 'Choose Date' }).click();
  await add.locator('input[type=date]').fill(plusDays(3));
  await add.getByRole('button', { name: 'Schedule' }).click();
  await page.waitForURL(/\/calendar/);
  expect(await scheduled(plusDays(3))).toMatchObject({ templateId: id('Back (Week 1)'), singleWorkout: true });
});

// Sentry REPLAB-FRONTEND-8 (Dec 2026): the page crashed when Week 1 days were missing.
test('Featured program: the page opens when some or all of its workouts are missing', async ({ page, request }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const user = await previewUser(request, 'dfowler11');
  await signIn(page, user);
  let keep = (name) => name === 'Chest (Week 1)';
  await page.route(/\/templates(\?.*)?$/, async (route) => {
    const res = await route.fetch();
    const all = await res.json();
    await route.fulfill({ response: res, json: all.filter((t) => !/\(Week \d\)$/.test(t.name) || keep(t.name)) });
  });
  const crashed = page.getByText(/something went wrong/i);
  await page.goto('/featured-session');
  await expect(page.getByText('WEEK 1', { exact: true })).toBeVisible();
  await page.getByText('WEEK 1', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Go to Week 1' })).toBeVisible();
  await page.getByText('WEEK 2', { exact: true }).click();
  await page.getByRole('button', { name: 'Go to Week 2' }).click();
  await expect(crashed).toHaveCount(0);
  keep = () => false;
  await page.goto('/featured-session');
  await expect(page.getByText(/coming soon|isn't available yet/i).first()).toBeVisible();
  await expect(crashed).toHaveCount(0);
  expect(errors).toEqual([]);
});
