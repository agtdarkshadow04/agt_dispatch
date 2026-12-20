import AxeBuilder from '@axe-core/playwright';
import type { Browser, Page } from '@playwright/test';
import { ADMIN_STATE, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';

// The header (#55, docs/PLAN.md §15.1, §15.2): Write, Moderation and Statistics buttons before the support link, the
// account button and Settings, all on one row at every UI-12 width and at 300 px with the 2× text size; the Moderation
// and Statistics dialogs pass axe (WCAG 2.2 AA) and fit every width, and the former pages' links open them (FE-4).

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

test('a Chief Editor gets Write and Moderation too, and both dialogs fit every width', async ({ page }) => {
  await signIn(page);
  await page.goto('/');
  await expect(page.getByRole('banner').getByRole('button', { name: /^Your account:/ })).toBeVisible();
  const names = await headerNames(page);
  expect(names[0]).toBe('Write an article');
  expect(names[1]).toMatch(/^Moderation( \(\d+\))?$/);
  expect(names.slice(2, 4)).toEqual(['Statistics', 'Contact AGT Support']);
  expect(names[4]).toMatch(/^Your account: Header Chief/);
  expect(names[5]).toBe('Open settings');
  await expectOneRow(page, 'the Chief Editor\'s header');
  await expectNoAxeViolations(page, 'the header');

  // Moderation: every tab passes axe and fits; Escape closes it and focus returns to the button.
  const moderationButton = page.getByRole('banner').getByRole('button', { name: /^Moderation/ });
  await moderationButton.click();
  const moderation = page.getByRole('dialog', { name: 'Moderation' });
  for (const tab of ['Review', 'Deletion requests', 'Categories']) {
    await moderation.getByRole('tab', { name: new RegExp(`^${tab}`) }).click();
    await expect(moderation.getByRole('tabpanel')).toBeVisible();
    await expectNoAxeViolations(page, `the ${tab} tab`);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      expect(await hasHorizontalScroll(page), `the ${tab} tab at ${width}px`).toBe(false);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  }
  // Home and End move between the tabs too.
  await moderation.getByRole('tab', { name: 'Categories' }).focus();
  await page.keyboard.press('Home');
  await expect(moderation.getByRole('tab', { name: /^Review/ })).toBeFocused();
  await expect(moderation.getByRole('tab', { name: /^Review/ })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(moderation.getByRole('tab', { name: 'Categories' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(moderation).toHaveCount(0);
  await expect(moderationButton).toBeFocused();

  // Statistics.
  const statsButton = page.getByRole('banner').getByRole('button', { name: 'Statistics' });
  await statsButton.click();
  const stats = page.getByRole('dialog', { name: 'Statistics' });
  await expect(stats.getByRole('button', { name: 'Close statistics' })).toBeFocused();
  await expectNoAxeViolations(page, 'the Statistics dialog');
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    expect(await hasHorizontalScroll(page), `the Statistics dialog at ${width}px`).toBe(false);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await stats.getByRole('button', { name: 'Close statistics' }).click();
  await expect(stats).toHaveCount(0);
  await expect(statsButton).toBeFocused();
});

test('the former pages\' links open their dialog, which closes to the front page', async ({ page }) => {
  await signIn(page);
  for (const [path, dialog, tab] of [
    ['/?page=review', 'Moderation', /^Review/],
    ['/?page=deletions', 'Moderation', /^Deletion requests/],
    ['/?page=categories', 'Moderation', 'Categories'],
    ['/?page=stats', 'Statistics', null],
  ] as const) {
    await page.goto(path);
    const opened = page.getByRole('dialog', { name: dialog });
    await expect(opened).toBeVisible();
    if (tab) await expect(opened.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
    // The front page is behind it.
    await expect(page.getByRole('heading', { level: 2, name: 'Latest news' })).toBeAttached();
    await page.keyboard.press('Escape');
    await expect(opened).toHaveCount(0);
    await expect(page).toHaveURL(/\/$/);
  }
  // A tab chosen in a linked dialog keeps the address in step.
  await page.goto('/?page=review');
  await page.getByRole('dialog', { name: 'Moderation' }).getByRole('tab', { name: 'Categories' }).click();
  await expect(page).toHaveURL(/\?page=categories$/);
});

test('Back closes a header dialog along with the page it was opened on', async ({ page }) => {
  await signIn(page);
  await page.goto('/');
  await page.getByRole('group', { name: 'Articles to show' }).getByRole('link', { name: /^My articles/ }).click();
  await expect(page).toHaveURL(/\?page=my-articles$/);
  for (const [button, dialog] of [['Statistics', 'Statistics'], [/^Moderation/, 'Moderation']] as const) {
    await page.getByRole('banner').getByRole('button', { name: button }).click();
    await expect(page.getByRole('dialog', { name: dialog })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(/\/$/);
    await page.goForward();
    await expect(page).toHaveURL(/\?page=my-articles$/);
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
  await expect(page.getByRole('banner').getByRole('button', { name: /^Moderation/ })).toBeVisible();
  expect(await hasHorizontalScroll(page), 'the header at 300px and 2×').toBe(false);
  await page.getByRole('banner').getByRole('button', { name: /^Moderation/ }).click();
  await expect(page.getByRole('dialog', { name: 'Moderation' })).toBeVisible();
  expect(await hasHorizontalScroll(page), 'the Moderation dialog at 300px and 2×').toBe(false);
});
