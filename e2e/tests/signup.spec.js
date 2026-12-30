import { test, expect } from '@playwright/test';
import { PASSWORD, createUser, signIn } from './helpers.js';

const unique = () => `signup-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

async function submit(page, { email, username }) {
  await page.goto('/signup');
  await page.getByPlaceholder('Email address').fill(email);
  await page.getByPlaceholder('Create password').fill(PASSWORD);
  await page.getByPlaceholder('Confirm password').fill(PASSWORD);
  await page.getByPlaceholder('First name').fill('Jane');
  await page.getByPlaceholder('Last name').fill('Doe');
  await page.getByPlaceholder('e.g. 02101').fill('75001');
  if (username) await page.getByPlaceholder('Auto-generated if left blank').fill(username);
  await page.locator('form button[type=submit]').click();
}

test('Sign up with email: the account is made, and the password works afterwards', async ({ page, context }) => {
  const email = `${unique()}@example.com`;
  await submit(page, { email });
  await page.waitForURL('**/welcome');
  await context.clearCookies();
  await page.evaluate(() => localStorage.clear());
  await signIn(page, { email });
});

test('Sign up with a taken email says so', async ({ page, request }) => {
  const user = await createUser(request);
  await submit(page, { email: user.email });
  await expect(page.getByText(/already registered/i)).toBeVisible();
});

test('Sign up with a taken username says so', async ({ page, request }) => {
  const username = `u${Date.now()}`;
  const res = await request.post('/auth/signup', { data: { identifier: `${unique()}@example.com`, password: PASSWORD, firstName: 'A', lastName: 'B', zipCode: '75001', username } });
  expect(res.status()).toBe(201);
  await submit(page, { email: `${unique()}@example.com`, username });
  await expect(page.getByText(/username.*taken/i)).toBeVisible();
});

test('Sign up when the attempt limit is reached says to wait', async ({ page }) => {
  await page.route('**/auth/signup', (r) => (r.request().method() === 'POST'
    ? r.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: 'Too many attempts. Please try again in 15 minutes.' }) }) : r.continue()));
  await submit(page, { email: `${unique()}@example.com` });
  await expect(page.getByText(/15 minutes/i)).toBeVisible();
});
