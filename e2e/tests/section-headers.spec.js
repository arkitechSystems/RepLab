import { test, expect } from '@playwright/test';
import { createUser, createWorkout, signIn, beginWorkout } from './helpers.js';

const SETS = [{ reps: 8, weight: 135 }];
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : null);

for (const theme of ['light', 'dark']) { // stored values: 'light' = Dark Theme, 'dark' = Light Theme
  test(`section headers: ⋮ and long-press open editing (card theme ${theme})`, async ({ page, request }) => {
    const user = await createUser(request);
    const id = await createWorkout(request, user, 'Sections', [
      { name: 'Warm Up', isSectionHeader: true, sectionNotes: 'Keep these light and controlled.', sets: [] },
      { name: 'Barbell Bench Press', sets: SETS },
      { name: 'Main Lifts', isSectionHeader: true, sets: [] },
      { name: 'Barbell Squat', sets: SETS },
    ]);
    await page.addInitScript((t) => localStorage.setItem('wf-default-card-theme', t), theme);
    await signIn(page, user);
    await beginWorkout(page, id);

    const name = page.getByText('Warm Up', { exact: true });
    await expect(name).toHaveCSS('color', theme === 'dark' ? 'rgb(20, 18, 16)' : 'rgb(255, 255, 255)');
    await expect(page.getByText('Keep these light and controlled.')).toBeVisible();
    await expect(page.getByText('Main Lifts', { exact: true })).toBeVisible();
    await page.waitForTimeout(1200); // intro fade
    await name.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await shot(page, `session-${theme}`);

    const dialog = page.getByRole('dialog', { name: 'Edit Section' });
    await page.getByRole('button', { name: 'Edit section Warm Up' }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);

    await name.hover();
    await page.mouse.down();
    await expect(dialog).toBeVisible();
    await page.mouse.up();
  });
}
