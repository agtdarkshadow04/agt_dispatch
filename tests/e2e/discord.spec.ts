import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { ADMIN_STATE, E2E_DISCORD_PORT, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';

// The Admin's Discord tab (#11, plan §7, spec DSC-5) against the fake Discord webhook that playwright.config.ts starts
// for the staff webhook; the announce webhook has no URL. The Admin turns the staff messages on for this test and off
// again at the end.

const CSRF = { 'x-agt-request': '1' };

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

const section = (page: Page, name: string) => page.getByRole('region', { name });

test('the Discord tab: each webhook\'s state, a test message, and the messages given up', async ({ browser, playwright }) => {
  const adminContext = await browser.newContext({ storageState: ADMIN_STATE });
  const page = await adminContext.newPage();
  const setStaff = (value: boolean | null) =>
    page.request.put('/api/admin/settings', { headers: CSRF, data: { values: { 'discord.staff.enabled': value } } });

  await page.goto('/admin');
  await page.getByRole('tab', { name: 'Discord' }).click();
  await expect(page.getByRole('heading', { name: 'Discord', level: 2 })).toBeVisible();
  // Both off: the announce webhook names what it still needs, the staff webhook has everything.
  const announce = section(page, 'Announcements');
  const staff = section(page, 'Staff messages');
  await expect(announce.getByText('Off. To use it, also set AGT_DISPATCH_DISCORD_ANNOUNCE_WEBHOOK_URL.')).toBeVisible();
  await expect(staff.getByText('Off: nothing is sent.')).toBeVisible();
  await expect(announce.getByRole('button', { name: 'Send a test message' })).toBeDisabled();
  await expect(staff.getByRole('button', { name: 'Send a test message' })).toBeDisabled();
  await expect(staff.getByText('Waiting: 0 · Sent: 0 · Given up: 0')).toBeVisible();
  await expect(page.getByText('No message was given up.')).toBeVisible();
  // The webhook URL is never on the page.
  expect(await page.content()).not.toContain('e2e-staff-token');

  expect((await setStaff(true)).status()).toBe(200);
  try {
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(staff.getByText('On: messages are sent.')).toBeVisible();
    await staff.getByRole('button', { name: 'Send a test message' }).click();
    await expect(staff.getByRole('status')).toHaveText('The test message was sent to Staff messages.');
    const discord = await playwright.request.newContext();
    const messages = await (await discord.get(`http://127.0.0.1:${E2E_DISCORD_PORT}/messages`)).json() as { content?: string }[];
    expect(messages.length).toBeGreaterThan(0);
    await discord.dispose();
    await expectNoAxeViolations(page, 'the Discord tab');

    // Turned on without its URL, the announce webhook says what it needs, and the API refuses its test (409).
    expect((await page.request.put('/api/admin/settings', { headers: CSRF, data: { values: { 'discord.announce.enabled': true } } })).status()).toBe(200);
    try {
      await page.getByRole('button', { name: 'Refresh' }).click();
      await expect(announce.getByText('On, but nothing is sent: set AGT_DISPATCH_DISCORD_ANNOUNCE_WEBHOOK_URL.')).toBeVisible();
      await expect(announce.getByRole('button', { name: 'Send a test message' })).toBeDisabled();
      const refused = await page.request.post('/api/admin/discord/test', { headers: CSRF, data: { webhook: 'announce' } });
      expect(refused.status()).toBe(409);
    } finally {
      await page.request.put('/api/admin/settings', { headers: CSRF, data: { values: { 'discord.announce.enabled': null } } });
    }
  } finally {
    expect((await setStaff(null)).status()).toBe(200);
  }

  // Messages are given up only after hours of retries or by a restore, so the list's rows are canned here; the server
  // test (server/test/discord.test.ts) checks the real ones.
  await page.route('**/api/admin/discord', async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { failed: unknown[] };
    body.failed = [
      { id: 'a', webhook: 'staff', event: 'submitted', articleId: 'x', articleTitle: 'Crash landing on Eissentam, with a long title to wrap', attempts: 5, error: 'http_500', updatedAt: '2026-12-01T10:00:00.000Z' },
      { id: 'b', webhook: 'announce', event: 'published', articleId: 'y', articleTitle: 'Restored news', attempts: 0, error: 'restored', updatedAt: '2026-11-30T09:00:00.000Z' },
      { id: 'c', webhook: 'staff', event: 'deletion_request', articleId: 'z', articleTitle: 'Gone quiet', attempts: 1, error: 'unavailable', updatedAt: '2026-11-29T08:00:00.000Z' },
    ];
    await route.fulfill({ response, json: body });
  });
  await page.getByRole('button', { name: 'Refresh' }).click();
  const failed = section(page, 'Messages given up');
  const rows = failed.getByRole('row');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(1)).toContainText('Submitted for review');
  await expect(rows.nth(1)).toContainText('Discord answered HTTP 500');
  await expect(rows.nth(2)).toContainText('Announcement');
  await expect(rows.nth(2)).toContainText('Stopped by a restore');
  await expect(rows.nth(3)).toContainText('The webhook was turned off or is no longer set up');
  await expectNoAxeViolations(page, 'the Discord tab with messages given up');
  await expectNoScroll(page, 'the Discord tab');
  await adminContext.close();
});
