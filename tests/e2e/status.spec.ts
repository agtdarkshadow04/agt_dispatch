import { ADMIN_STATE, expect, test } from './fixtures';

// Status messages appear in a live region (A11Y-4).

test.use({ storageState: ADMIN_STATE });

test('saving a setting is announced', async ({ page }) => {
  await page.goto('/admin');
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true');
  const title = page.getByRole('textbox', { name: 'site.title' });
  await title.fill('AGT Dispatch (test)');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
  await page.getByRole('button', { name: 'Reset to default' }).first().click();
  await expect(title).toHaveValue('AGT Dispatch');
});
