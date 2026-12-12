import { ADMIN_STATE, E2E_ADMIN, E2E_SETUP_PASSWORD, expect, test } from './fixtures';

// First-run setup through the UI (AUTH-5), once, as the setup project the other tests depend on (TEST-6).

test('first-run setup creates the admin account and signs in', async ({ page }) => {
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Create the admin account' })).toBeVisible();
  await page.getByLabel('Setup password').fill(E2E_SETUP_PASSWORD);
  await page.getByLabel('Username').fill(E2E_ADMIN.username);
  await page.getByLabel('New password').fill(E2E_ADMIN.password);
  await page.getByLabel('Confirm password').fill(E2E_ADMIN.password);
  await page.getByRole('button', { name: 'Create admin account' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();

  await page.context().storageState({ path: ADMIN_STATE });
});
