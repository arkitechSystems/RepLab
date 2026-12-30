import { test, expect } from '@playwright/test';
import { PASSWORD, createWorkout, signIn, today } from './helpers.js';

// Report and Block in the RepLab Community, as an ordinary user.
async function namedUser(request, username) {
  const email = `e2e-community-${username}-${Date.now()}@example.com`;
  const res = await request.post('/auth/signup', {
    data: { identifier: email, username, password: PASSWORD, firstName: 'Test', lastName: 'User', zipCode: '75001' },
  });
  expect(res.status(), await res.text()).toBe(201);
  return { email, token: (await res.json()).token };
}

test('report an activity, block a person, and unblock them in Profile', async ({ page, request }) => {
  const me = await namedUser(request, 'steadylifter');
  const other = await namedUser(request, 'rudelifter');
  const headers = { authorization: `Bearer ${other.token}` };
  const names = ['Barbell Bench Press', 'Barbell Row'];
  const id = await createWorkout(request, other, 'Upper', names.map((name) => ({ name, sets: [{ reps: 5, weight: 185 }] })));
  const saved = await request.post('/sessions', {
    headers,
    data: { templateId: id, date: today(), entries: names.map((exerciseName) => ({ exerciseName, setNumber: 1, weight: 185, reps: 5, isCompleted: true })) },
  });
  expect(saved.status(), await saved.text()).toBe(201);

  await signIn(page, me);
  await page.goto('/community');
  const menus = page.getByRole('button', { name: 'Report or block rudelifter' });
  await expect(menus).toHaveCount(2);
  await menus.first().click();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/community-menu.png` });
  await page.getByRole('button', { name: 'Report this activity' }).click();
  await page.getByText('Offensive or inappropriate').click();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/community-report.png` });
  await page.getByRole('button', { name: 'Send Report' }).click();
  await expect(page.getByText('Thanks for telling us')).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(menus).toHaveCount(1);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/community-feed.png` });

  await menus.first().click();
  await page.getByRole('button', { name: 'Block rudelifter', exact: true }).click();
  await page.getByRole('button', { name: 'Block', exact: true }).click();
  await expect(page.getByText('rudelifter is blocked')).toBeVisible();
  await page.reload();
  await expect(page.getByText(/No activity yet/)).toBeVisible();

  // The blocked person can't find them when sharing, either.
  const found = await (await request.get('/sharing/users?q=steadylifter', { headers })).json();
  expect(found).toHaveLength(0);

  await page.goto('/profile');
  const unblock = page.getByRole('button', { name: 'Unblock rudelifter' });
  await unblock.scrollIntoViewIfNeeded();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/community-blocked.png` });
  await unblock.click();
  await expect(page.getByText("You haven't blocked anyone.")).toBeVisible();
  await page.goto('/community');
  await expect(menus).toHaveCount(1); // the reported one stays hidden
});
