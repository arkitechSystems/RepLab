import { test, expect } from '@playwright/test';
import { createUser, createWorkout, signIn, beginWorkout } from './helpers.js';

const shots = process.env.E2E_SHOTS;

// What the calculator offers, leaving out the pop-up's own buttons.
async function options(scope) {
  const names = await scope.getByRole('button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') || el.textContent.trim()));
  return names.filter((n) => /lb|^(Barbell|Preload|Machine|No bar.*)$/.test(n) && !/^Use /.test(n));
}

test('the plate calculator is the same in Utilities, a workout and a Featured Workout', async ({ page, request }) => {
  test.setTimeout(120_000);
  const user = await createUser(request);
  const templateId = await createWorkout(request, user, 'E2E Plates', [
    { name: 'Barbell Bench Press', sets: [{ reps: 8, weight: 135 }] },
  ]);
  await signIn(page, user);

  await page.goto('/plate-calculator');
  const main = page.locator('.fade-slide-up').filter({ has: page.getByRole('button', { name: 'Preload' }) });
  await expect(main.getByRole('button', { name: 'Barbell' })).toBeVisible();
  const utilities = await options(main);
  expect(utilities).toEqual(expect.arrayContaining(['Barbell', 'Preload', 'Machine', '135 lb']));
  if (shots) {
    await page.waitForTimeout(6000); // the opening splash fades out
    await page.screenshot({ path: `${shots}/plates-utilities.png`, fullPage: true });
  }

  await beginWorkout(page, templateId);
  const openFromCard = async (name) => {
    await page.getByRole('button', { name: /Open plate calculator for Barbell Bench Press/ }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Plate Calculator' });
    await expect(dialog).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/plates-${name}.png` });
    return dialog;
  };
  const inWorkout = await openFromCard('workout');
  expect(await options(inWorkout)).toEqual(utilities);
  await inWorkout.getByRole('spinbutton').fill('185');
  await inWorkout.getByRole('button', { name: 'Use 185 lbs' }).click();
  await expect(page.getByLabel('Set 1 weight').first()).toHaveValue('185');

  await page.goto('/featured-session');
  await page.getByRole('button', { name: /Start Program.*Week 1 · Day 1/ }).click();
  await page.getByRole('button', { name: 'Start Guided Workout' }).click();
  expect(await options(await openFromCard('featured'))).toEqual(utilities);
});
