import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { ADMIN_STATE, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';

// Member accounts (#6): the Admin's Members tab (MEM-7), the sign-in page and the account menu (MEM-8).

async function expectNoAxeViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const summary = results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`);
  expect(summary, `axe violations on ${label}`).toEqual([]);
}

async function expectNoScroll(page: Page, label: string) {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    expect(await hasHorizontalScroll(page), `${label} at ${width}px`).toBe(false);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

const PASSWORD = 'member e2e password 1';
const NEW_PASSWORD = 'member e2e password 2';

async function signIn(page: Page, username: string, password: string) {
  await page.goto('/?page=login');
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeFocused();
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test.describe('members', () => {
  test('the Admin creates a member, who signs in, changes their password and signs out; deactivating and deleting end it', async ({ browser }) => {
    const adminContext = await browser.newContext({ storageState: ADMIN_STATE });
    const admin = await adminContext.newPage();
    await admin.goto('/admin');
    await admin.getByRole('tab', { name: 'Members' }).click();
    await expect(admin.getByRole('tab', { name: 'Members' })).toHaveAttribute('aria-selected', 'true');

    // Create, with the shared rules checked first.
    const create = admin.getByRole('region', { name: 'Create a member' });
    await create.getByLabel('Username').fill('Bad Name');
    await create.getByLabel('Display name').fill('E2E Reporter');
    await create.getByLabel('Password').fill(PASSWORD);
    await create.getByRole('button', { name: 'Create a member' }).click();
    await expect(create.getByText('Username has an invalid format.')).toBeVisible();
    await create.getByLabel('Username').fill('e2e.reporter');
    await create.getByLabel('Role').selectOption('Reporter');
    await create.getByLabel('Security level').selectOption('2');
    await create.getByRole('button', { name: 'Create a member' }).click();
    await expect(admin.getByRole('status').filter({ hasText: 'Member e2e.reporter created.' })).toBeVisible();
    await expectNoAxeViolations(admin, 'the Members tab');
    await expectNoScroll(admin, 'the Members tab');

    // The member signs in and sees their name and role.
    const memberContext = await browser.newContext();
    const page = await memberContext.newPage();
    await page.goto('/');
    await page.getByRole('link', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\?page=login$/);
    await expectNoAxeViolations(page, 'the sign-in page');
    await expectNoScroll(page, 'the sign-in page');
    await page.getByLabel('Username').fill('e2e.reporter');
    await page.getByLabel('Password', { exact: true }).fill('not the password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toHaveText('The username or password is incorrect.');
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Signed in as E2E Reporter.' })).toBeVisible();
    const account = page.getByRole('button', { name: 'Your account: E2E Reporter Reporter' });
    await expect(account).toContainText('E2E Reporter');
    await expectNoScroll(page, 'the feed, signed in');

    // The account dialog: details, the password change, sign out.
    await account.click();
    const dialog = page.getByRole('dialog', { name: 'Your account' });
    await expect(dialog).toContainText('e2e.reporter');
    await expect(dialog).toContainText('Restricted');
    await dialog.evaluate((element) => Promise.all(element.getAnimations({ subtree: true })
      .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
      .map((animation) => animation.finished)));
    await expectNoAxeViolations(page, 'the account dialog');
    await dialog.getByLabel('Current password').fill(PASSWORD);
    await dialog.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD);
    await dialog.getByLabel('Confirm the new password').fill('something else entirely');
    await dialog.getByRole('button', { name: 'Change password' }).click();
    await expect(dialog.getByText('The passwords do not match.')).toBeVisible();
    await dialog.getByLabel('Confirm the new password').fill(NEW_PASSWORD);
    await dialog.getByRole('button', { name: 'Change password' }).click();
    await expect(dialog.getByRole('status')).toHaveText('Password changed. Your other sessions were signed out.');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(account).toBeFocused();
    await account.click();
    await page.getByRole('dialog', { name: 'Your account' }).getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'You are signed out.' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();

    // Deactivated: the session ends and sign-in is refused.
    await signIn(page, 'e2e.reporter', NEW_PASSWORD);
    await expect(account).toBeVisible();
    // Signed in, ?page=login (Back, a bookmark) shows the front page instead of a second sign-in.
    await page.goto('/?page=login');
    await expect(page).toHaveURL(/\/$/);
    await expect(account).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toHaveCount(0);
    await admin.reload();
    await admin.getByRole('tab', { name: 'Members' }).click();
    const row = admin.getByRole('listitem').filter({ hasText: 'e2e.reporter' });
    await row.getByText('Edit E2E Reporter').click();
    // The display name's limit counts characters, not UTF-16 units: 42 emoji fit, 43 do not.
    const displayName = row.getByLabel('Display name');
    await displayName.fill('🚀'.repeat(43));
    await row.getByRole('button', { name: 'Save' }).click();
    await expect(row.getByText('Display name must be at most 42 characters.')).toBeVisible();
    await displayName.fill('🚀'.repeat(42));
    await expect(displayName).toHaveValue('🚀'.repeat(42));
    await row.getByLabel('Role').selectOption('Editor');
    await row.getByLabel('Active (can sign in)').uncheck();
    await row.getByRole('button', { name: 'Save' }).click();
    await expect(admin.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
    await expect(row).toContainText('Deactivated');
    await page.reload();
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
    await signIn(page, 'e2e.reporter', NEW_PASSWORD);
    await expect(page.getByRole('alert')).toHaveText('The username or password is incorrect.');

    // Deleted, after a confirmation that starts on Cancel.
    await row.getByRole('button', { name: 'Delete' }).click();
    const confirm = admin.getByRole('alertdialog', { name: 'Delete this member?' });
    await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
    // axe checks colours once the dialog has finished fading in.
    await confirm.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
    await expectNoAxeViolations(admin, 'the delete confirmation');
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await expect(admin.getByRole('status').filter({ hasText: 'Member deleted.' })).toBeVisible();
    await expect(admin.getByRole('listitem').filter({ hasText: 'e2e.reporter' })).toHaveCount(0);

    await memberContext.close();
    await adminContext.close();
  });

  test('Remember me, signing out on all devices, and the Admin signing a member out (MEM-11)', async ({ browser }) => {
    const adminContext = await browser.newContext({ storageState: ADMIN_STATE });
    const admin = await adminContext.newPage();
    const headers = { 'x-agt-request': '1' };
    const created = await admin.request.post('/api/admin/members', {
      headers,
      data: { username: 'e2e.remember', displayName: 'E2E Remember', role: 'Reader', securityLevel: 0, password: PASSWORD },
    });
    expect(created.status()).toBe(201);
    const memberId = ((await created.json()) as { member: { id: string } }).member.id;
    const setRememberMe = (value: boolean | null) =>
      admin.request.put('/api/admin/settings', { headers, data: { values: { 'session.rememberMe': value } } });

    try {
      // Off by default: no checkbox, and the session cookie has no expiry.
      const memberContext = await browser.newContext();
      const page = await memberContext.newPage();
      await page.goto('/?page=login');
      await expect(page.getByLabel('Keep me signed in on this device')).toHaveCount(0);

      expect((await setRememberMe(true)).status()).toBe(200);
      await page.reload();
      const remember = page.getByLabel('Keep me signed in on this device');
      await expect(remember).not.toBeChecked();
      await expect(remember).toHaveAccessibleDescription(/shared or public device/);
      await expectNoAxeViolations(page, 'the sign-in page with Remember me');
      await page.getByLabel('Username').fill('e2e.remember');
      await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
      await remember.check();
      await page.getByRole('button', { name: 'Sign in' }).click();
      const account = page.getByRole('button', { name: 'Your account: E2E Remember Reader' });
      await expect(account).toBeVisible();
      const cookie = (await memberContext.cookies()).find((entry) => entry.name === 'agt_dispatch_member_session');
      expect(cookie?.expires ?? -1).toBeGreaterThan(Date.now() / 1000 + 29 * 86400);

      // Sign out on all devices ends this browser's session and a second one, after a confirmation.
      const otherContext = await browser.newContext();
      const other = await otherContext.newPage();
      await signIn(other, 'e2e.remember', PASSWORD);
      await expect(other.getByRole('button', { name: 'Your account: E2E Remember Reader' })).toBeVisible();
      await account.click();
      await page.getByRole('dialog', { name: 'Your account' }).getByRole('button', { name: 'Sign out on all devices' }).click();
      const confirm = page.getByRole('alertdialog', { name: 'Sign out on all devices' });
      await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
      await confirm.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
      await expectNoAxeViolations(page, 'the sign-out-everywhere confirmation');
      await confirm.getByRole('button', { name: 'Sign out on all devices' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'You are signed out on all devices.' })).toBeVisible();
      await other.reload();
      await expect(other.getByRole('link', { name: 'Sign in' })).toBeVisible();

      // From a device whose session has already ended, Sign out on all devices cannot end the others, and says so.
      await signIn(page, 'e2e.remember', PASSWORD);
      await expect(account).toBeVisible();
      await signIn(other, 'e2e.remember', PASSWORD);
      const otherAccount = other.getByRole('button', { name: 'Your account: E2E Remember Reader' });
      await expect(otherAccount).toBeVisible();
      expect((await other.request.post('/api/member/logout', { headers })).status()).toBe(204);
      await otherAccount.click();
      await other.getByRole('dialog', { name: 'Your account' }).getByRole('button', { name: 'Sign out on all devices' }).click();
      await other.getByRole('alertdialog', { name: 'Sign out on all devices' }).getByRole('button', { name: 'Sign out on all devices' }).click();
      await expect(other.getByRole('alert')).toHaveText(/your other devices are still signed in/);
      await expect(other.getByRole('link', { name: 'Sign in' })).toBeVisible();
      await page.reload();
      await expect(account).toBeVisible();

      // The Admin signs a member out from the Members tab.
      await signIn(other, 'e2e.remember', PASSWORD);
      await expect(other.getByRole('button', { name: 'Your account: E2E Remember Reader' })).toBeVisible();
      await admin.goto('/admin');
      await admin.getByRole('tab', { name: 'Members' }).click();
      const row = admin.getByRole('listitem').filter({ hasText: 'e2e.remember' });
      await row.getByText('Edit E2E Remember').click();
      await row.getByRole('button', { name: 'Sign out on all devices' }).click();
      const adminConfirm = admin.getByRole('alertdialog', { name: 'Sign this member out?' });
      await expect(adminConfirm).toContainText('Sign E2E Remember out on all devices?');
      await adminConfirm.getByRole('button', { name: 'Sign out on all devices' }).click();
      await expect(admin.getByRole('status').filter({ hasText: 'E2E Remember was signed out on all devices.' })).toBeVisible();
      // The page still shows the member: Sign out after the session has ended signs them out without an error.
      await other.getByRole('button', { name: 'Your account: E2E Remember Reader' }).click();
      await other.getByRole('dialog', { name: 'Your account' }).getByRole('button', { name: 'Sign out', exact: true }).click();
      await expect(other.getByRole('status').filter({ hasText: 'You are signed out.' })).toBeVisible();
      await expect(other.getByRole('link', { name: 'Sign in' })).toBeVisible();

      await otherContext.close();
      await memberContext.close();
    } finally {
      await setRememberMe(null);
      await admin.request.delete(`/api/admin/members/${memberId}`, { headers });
      await adminContext.close();
    }
  });

  test('Show more members continues the submitted search, not the text being typed', async ({ browser }) => {
    const adminContext = await browser.newContext({ storageState: ADMIN_STATE });
    const admin = await adminContext.newPage();
    const headers = { 'x-agt-request': '1' };
    const ids: string[] = [];
    try {
      for (let index = 0; index < 51; index += 1) {
        const number = String(index).padStart(2, '0');
        const created = await admin.request.post('/api/admin/members', {
          headers,
          data: { username: `e2e.page.${number}`, displayName: `E2E Page ${number}`, role: 'Reader', password: PASSWORD },
        });
        expect(created.status()).toBe(201);
        ids.push(((await created.json()) as { member: { id: string } }).member.id);
      }
      await admin.goto('/admin');
      await admin.getByRole('tab', { name: 'Members' }).click();
      const search = admin.getByRole('searchbox', { name: 'Search members' });
      await search.fill('e2e.page');
      await search.press('Enter');
      const rows = admin.getByRole('listitem').filter({ hasText: 'e2e.page.' });
      await expect(rows).toHaveCount(50);
      await search.fill('something else');
      await admin.getByRole('button', { name: 'Show more members' }).click();
      await expect(rows).toHaveCount(51);
      await expect(admin.getByRole('button', { name: 'Show more members' })).toHaveCount(0);
    } finally {
      for (const id of ids) await admin.request.delete(`/api/admin/members/${id}`, { headers });
      await adminContext.close();
    }
  });

  test('without AGT sign-in the sign-in page has only the local form', async ({ page }) => {
    await page.goto('/?page=login');
    await expect(page.getByRole('radio')).toHaveCount(0);
    await expect(page.getByText('Account type')).toHaveCount(0);
    await expect(page.getByLabel('Username')).toBeVisible();
  });
});
