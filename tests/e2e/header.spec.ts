import AxeBuilder from '@axe-core/playwright';
import type { Browser, Page } from '@playwright/test';
import { ADMIN_STATE, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';

// The header (#55, docs/PLAN.md §15.1, §15.2): Write, Import, Moderation, Categories and Statistics buttons before the
// support link, the account button and Settings, all on one row at every UI-12 width and at 300 px with the 2× text
// size; Moderation filters the article list; the Categories and Statistics dialogs pass axe (WCAG 2.2 AA) and fit
// every width, and the former pages' links open them (FE-4).

const CSRF = { 'x-agt-request': '1' };
const PASSWORD = 'header e2e password 1';
const RUN = Date.now().toString(36);
const chief = `header.chief.${RUN}`;
const SETTINGS_KEY = 'agt_dispatch_settings';

async function expectNoAxeViolations(page: Page, label: string) {
  await page.waitForFunction(() => document.getAnimations()
    .every((animation) => animation.playState !== 'running' || animation.effect?.getTiming().iterations === Infinity));
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const summary = results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`);
  expect(summary, `axe violations on ${label}`).toEqual([]);
}

async function adminRequest(browser: Browser, method: 'post' | 'delete', path: string, data?: object) {
  const context = await browser.newContext({ storageState: ADMIN_STATE });
  const response = await context.request[method](path, { headers: CSRF, data });
  const result = { status: response.status(), body: await response.text() };
  await context.close();
  return result;
}

let chiefId = '';

test.beforeAll(async ({ browser }) => {
  const created = await adminRequest(browser, 'post', '/api/admin/members', {
    username: chief, displayName: `Header Chief ${RUN}`, role: 'Chief Editor', securityLevel: 5, password: PASSWORD,
  });
  expect(created.status, created.body).toBe(201);
  chiefId = (JSON.parse(created.body) as { member: { id: string } }).member.id;
});

test.afterAll(async ({ browser }) => {
  if (chiefId) await adminRequest(browser, 'delete', `/api/admin/members/${chiefId}`);
});

async function signIn(page: Page) {
  const response = await page.request.post('/api/member/login', { headers: CSRF, data: { username: chief, password: PASSWORD } });
  expect(response.status(), await response.text()).toBe(200);
}

/** The header buttons' accessible names, left to right: the `aria-label`, or the text without its hidden parts. */
function headerNames(page: Page): Promise<string[]> {
  return page.locator('.header-actions > a, .header-actions > button').evaluateAll((elements) => elements.map((element) => {
    const label = element.getAttribute('aria-label');
    if (label) return label;
    const copy = element.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[aria-hidden="true"]').forEach((hidden) => hidden.remove());
    return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
  }));
}

/** Every header button sits on the brand's row, at every width (no overflow menu, plan §15.1). */
async function expectOneRow(page: Page, label: string) {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    expect(await hasHorizontalScroll(page), `${label} at ${width}px`).toBe(false);
    const tops = await page.locator('.header-actions > a, .header-actions > button').evaluateAll((elements) =>
      elements.map((element) => Math.round((element.getBoundingClientRect().top + element.getBoundingClientRect().height / 2) / 8)));
    expect(new Set(tops).size, `${label}: the header buttons on one row at ${width}px`).toBe(1);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

test('a visitor gets Statistics, the support link, Sign in and Settings', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('banner').getByRole('link', { name: 'Sign in' })).toBeVisible();
  expect(await headerNames(page)).toEqual(['Statistics', 'Contact AGT Support', 'Sign in', 'Open settings']);
  await expectOneRow(page, 'the visitor\'s header');
});

test('a Chief Editor gets Write, Import, Moderation and Categories too, and the dialogs fit every width', async ({ page }) => {
  await signIn(page);
  await page.goto('/');
  await expect(page.getByRole('banner').getByRole('button', { name: /^Your account:/ })).toBeVisible();
  const names = await headerNames(page);
  expect(names.slice(0, 2)).toEqual(['Write an article', 'Import Markdown files']);
  expect(names[2]).toMatch(/^Moderation( \(\d+\))?$/);
  expect(names.slice(3, 6)).toEqual(['Categories', 'Statistics', 'Contact AGT Support']);
  expect(names[6]).toMatch(/^Your account: Header Chief/);
  expect(names[7]).toBe('Open settings');
  await expectOneRow(page, 'the Chief Editor\'s header');
  await expectNoAxeViolations(page, 'the header');

  // Moderation filters the list to what waits for a Chief Editor.
  const moderationLink = page.getByRole('banner').getByRole('link', { name: /^Moderation/ });
  await moderationLink.click();
  await expect(page).toHaveURL(/\?page=search&status=submitted%2Cproposed%2Cdeletion_requested$/);
  await expect(moderationLink).toHaveAttribute('aria-current', 'page');

  // Categories and Statistics: each passes axe and fits; closing returns focus to its button.
  for (const [name, close] of [['Categories', 'Close categories'], ['Statistics', 'Close statistics']] as const) {
    const button = page.getByRole('banner').getByRole('button', { name, exact: true });
    await button.click();
    const dialog = page.getByRole('dialog', { name });
    await expect(dialog.getByRole('button', { name: close })).toBeFocused();
    await expectNoAxeViolations(page, `the ${name} dialog`);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      expect(await hasHorizontalScroll(page), `the ${name} dialog at ${width}px`).toBe(false);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(button).toBeFocused();
  }
});

test('the former pages\' links open their dialog, which closes to the front page', async ({ page }) => {
  await signIn(page);
  for (const [path, dialog] of [['/?page=categories', 'Categories'], ['/?page=stats', 'Statistics']] as const) {
    await page.goto(path);
    const opened = page.getByRole('dialog', { name: dialog });
    await expect(opened).toBeVisible();
    // The article list is behind it.
    await expect(page.getByRole('heading', { level: 1, name: 'Articles', includeHidden: true })).toBeAttached();
    await page.keyboard.press('Escape');
    await expect(opened).toHaveCount(0);
    await expect(page).toHaveURL(/\/$/);
  }
});

test('Back closes a header dialog along with the page it was opened on', async ({ page }) => {
  await signIn(page);
  await page.goto('/?page=search&author=me');
  for (const name of ['Statistics', 'Categories']) {
    await page.getByRole('banner').getByRole('button', { name, exact: true }).click();
    await expect(page.getByRole('dialog', { name })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.goForward();
    await expect(page).toHaveURL(/\?page=search&author=me$/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
});

test('the header stays on one row at 300 px with the 2× text size', async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, JSON.stringify({ fontScale: '2x', locale: 'en', timeZone: 'Auto' }));
  }, SETTINGS_KEY);
  await signIn(page);
  await page.setViewportSize({ width: 300, height: 900 });
  await page.goto('/');
  await expect(page.getByRole('banner').getByRole('link', { name: /^Moderation/ })).toBeVisible();
  expect(await hasHorizontalScroll(page), 'the header at 300px and 2×').toBe(false);
  await page.getByRole('banner').getByRole('button', { name: 'Categories', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Categories' })).toBeVisible();
  expect(await hasHorizontalScroll(page), 'the Categories dialog at 300px and 2×').toBe(false);
});
