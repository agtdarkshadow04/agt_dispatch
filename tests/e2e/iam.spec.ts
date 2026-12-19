import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { ADMIN_STATE, expect, test } from './fixtures';

// AGT sign-in (#6, spec IAM-10, IAM-11) against the fake AGT IAM that playwright.config.ts starts. The Admin turns
// iam.enabled on for these tests and off again at the end.

async function expectNoAxeViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map((violation) => violation.id), `axe violations on ${label}`).toEqual([]);
}

async function agtSignIn(page: Page, name: string, password: string) {
  await page.goto('/?page=login');
  await page.getByRole('radio', { name: 'AGT account' }).check();
  await page.getByLabel('Traveller Name').fill(name);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('AGT sign-in: the choice of account, a sign-in, a refused tier, the Admin\'s view, and switching it off', async ({ browser }) => {
  const adminContext = await browser.newContext({ storageState: ADMIN_STATE });
  const admin = await adminContext.newPage();
  const setIam = (value: boolean | null) =>
    admin.request.put('/api/admin/settings', { headers: { 'x-agt-request': '1' }, data: { values: { 'iam.enabled': value } } });

  // Off: the Settings tab says so.
  await admin.goto('/admin');
  await admin.getByRole('tab', { name: 'Settings' }).click();
  await expect(admin.getByText('AGT sign-in is off.')).toBeVisible();
  expect((await setIam(true)).status()).toBe(200);

  try {
    await admin.reload();
    await admin.getByRole('tab', { name: 'Settings' }).click();
    await expect(admin.getByText('AGT sign-in is on: members can sign in with their AGT account.')).toBeVisible();

    const memberContext = await browser.newContext();
    const page = await memberContext.newPage();
    await page.goto('/?page=login');
    await expect(page.getByRole('group', { name: 'Account type' })).toBeVisible();
    // The legend keeps the shared small-caps legend style (#47 once split its selector list).
    const legend = page.getByRole('group', { name: 'Account type' }).locator('legend');
    await expect(legend).toHaveCSS('text-transform', 'uppercase');
    await expect(legend).toHaveCSS('font-size', '10.4px');
    await expect(page.getByRole('radio', { name: 'Local account' })).toBeChecked();
    await page.getByRole('radio', { name: 'AGT account' }).check();
    // The limit counts characters, not UTF-16 units: 42 emoji are kept whole, 43 are refused before AGT IAM is asked.
    await page.getByLabel('Traveller Name').fill('🚀'.repeat(42));
    await expect(page.getByLabel('Traveller Name')).toHaveValue('🚀'.repeat(42));
    await page.getByLabel('Traveller Name').fill('🚀'.repeat(43));
    await page.getByLabel('Password', { exact: true }).fill('x');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByText('Traveller Name must be at most 42 characters.')).toBeVisible();
    await expectNoAxeViolations(page, 'the AGT sign-in form');
    await expect(page.getByRole('link', { name: 'Forgot your AGT password? Reset it at AGT IAM' })).toHaveAttribute('href', /^http:\/\/127\.0\.0\.1:4182/);

    // A refused tier gets the translated message.
    await agtSignIn(page, 'Locked Out', 'Locked-Out-1');
    await expect(page.getByRole('alert')).toContainText('Your AGT account is not authorized for AGT Dispatch.');

    // An AGT sign-in, with a password that has quotes, a comma, + and \ (sent unchanged).
    await agtSignIn(page, 'Vega Editor', 'Vega "Star", +1\\');
    const account = page.getByRole('button', { name: 'Your account: Vega Editor Editor' });
    await expect(account).toBeVisible();
    await account.click();
    const dialog = page.getByRole('dialog', { name: 'Your account' });
    await expect(dialog.getByText('You signed in with your AGT account: change your password with AGT, not here.')).toBeVisible();
    await expect(dialog.getByLabel('Current password')).toHaveCount(0);
    await expect(dialog.getByRole('link', { name: 'Change your password at AGT IAM' })).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(dialog).toContainText('Private');
    await page.keyboard.press('Escape');

    // The Admin sees the AGT member, marked, with traveller ID and tier, and only activation and deletion.
    await admin.getByRole('tab', { name: 'Members' }).click();
    const row = admin.getByRole('listitem').filter({ hasText: 'Vega Editor' });
    await expect(row).toContainText('AGT traveller ID AGT-E2E-1 · tier SUBADMIN1');
    await row.getByText('Edit Vega Editor').click();
    await expect(row.getByText(/AGT IAM sets this member's name, role, security level and password/)).toBeVisible();
    await expect(row.getByLabel('Role')).toBeDisabled();
    await expect(row.getByLabel('Display name')).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Set password' })).toHaveCount(0);

    // Switching AGT sign-in off signs AGT members out; the page offers only the local form.
    expect((await setIam(false)).status()).toBe(200);
    await page.reload();
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
    await page.goto('/?page=login');
    await expect(page.getByRole('radio')).toHaveCount(0);

    // Clean up the AGT members this test created.
    for (const name of ['Vega Editor']) {
      const listed = admin.getByRole('listitem').filter({ hasText: name });
      await listed.getByRole('button', { name: 'Delete' }).click();
      await admin.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
      await expect(admin.getByRole('listitem').filter({ hasText: name })).toHaveCount(0);
    }
    await memberContext.close();
  } finally {
    await setIam(null);
    await adminContext.close();
  }
});
