import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Page } from '@playwright/test';
import { ADMIN_STATE, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';

// The Admin's Articles tab (#8, docs/PLAN.md §3, §12): every article but drafts, filtered by status or list; the Admin
// approves at any level, sends back, deletes, restores and decides deletion requests, with axe (WCAG 2.2 AA) and every
// UI-12 width checked (TEST-6).

const CSRF = { 'x-agt-request': '1' };
const PASSWORD = 'admin articles e2e password 1';
const RUN = Date.now().toString(36);

async function expectNoAxeViolations(page: Page, label: string) {
  await page.waitForFunction(() => document.getAnimations()
    .every((animation) => animation.playState !== 'running' || animation.effect?.getTiming().iterations === Infinity));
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

/** A Reporter's submitted article, written through the member API. */
async function submit(request: APIRequestContext, title: string, categoryId: string) {
  const releaseDate = new Date().toISOString().slice(0, 10);
  const created = await request.post('/api/member/articles', { headers: CSRF, data: { title, body: 'Filed for the Admin.', releaseDate, categoryId } });
  expect(created.status(), await created.text()).toBe(201);
  const { article } = await created.json() as { article: { id: string; version: number } };
  const submitted = await request.post(`/api/member/articles/${article.id}/submit`, { headers: CSRF, data: { version: article.version } });
  expect(submitted.status(), await submitted.text()).toBe(200);
  return article.id;
}

const card = (page: Page, title: string) => page.getByRole('article', { name: title });

test('the Admin approves at level 5, sends back, deletes, restores and declines a deletion request', async ({ browser, playwright }) => {
  const adminContext = await browser.newContext({ storageState: ADMIN_STATE });
  const username = `admin.articles.${RUN}`;
  const created = await adminContext.request.post('/api/admin/members', {
    headers: CSRF, data: { username, displayName: `Admin Articles Reporter ${RUN}`, role: 'Reporter', securityLevel: 5, password: PASSWORD },
  });
  expect(created.status(), await created.text()).toBe(201);
  const reporter = await playwright.request.newContext({ baseURL: test.info().project.use.baseURL });
  const login = await reporter.post('/api/member/login', { headers: CSRF, data: { username, password: PASSWORD } });
  expect(login.status(), await login.text()).toBe(200);
  const categories = await (await reporter.get('/api/categories')).json() as { items: { id: string }[] };
  const categoryId = categories.items[0].id;
  const approved = `E2E admin approval ${RUN}`;
  const returned = `E2E admin send back ${RUN}`;
  const requested = `E2E admin deletion request ${RUN}`;
  await submit(reporter, approved, categoryId);
  await submit(reporter, returned, categoryId);
  const requestedId = await submit(reporter, requested, categoryId);

  const page = await adminContext.newPage();
  await page.goto('/admin');
  await expect(page.getByRole('tab', { name: 'Articles' })).toHaveAttribute('aria-selected', 'true');
  const panel = page.getByRole('tabpanel');
  const show = panel.getByLabel('Show');
  // Options are chosen by value: their labels carry counts, which can change between reading one and choosing it.
  await expect(show.locator('option', { hasText: /^Review \(\d+\)$/ })).toHaveCount(1);
  await show.selectOption((await show.locator('option', { hasText: /^Review \(/ }).getAttribute('value')) ?? '');
  await expect(card(page, approved)).toBeVisible();
  await expect(card(page, approved)).toContainText(`Admin Articles Reporter ${RUN}`);
  await expect(card(page, approved).getByRole('link', { name: 'Edit' })).toHaveCount(0);
  await expectNoAxeViolations(page, 'the Articles tab');
  await expectNoScroll(page, 'the Articles tab');

  // Approve at level 5: only the Admin and level-5 members read it.
  await card(page, approved).getByRole('button', { name: 'Approve' }).click();
  const approve = page.getByRole('alertdialog', { name: 'Approve' });
  await approve.getByLabel('Security level').selectOption('5');
  await expect(approve.getByLabel('Announce on Discord')).toBeDisabled();
  await expectNoAxeViolations(page, 'the Admin\'s approve dialog');
  await approve.getByRole('button', { name: 'Approve' }).click();
  await expect(panel.getByRole('status').filter({ hasText: 'Article approved and published.' })).toBeVisible();
  await expect(card(page, approved)).toHaveCount(0);
  const visitor = await playwright.request.newContext({ baseURL: test.info().project.use.baseURL });
  const front = await (await visitor.get('/api/articles/front-page')).text();
  expect(front).not.toContain(approved);

  // Send one back with a note.
  await card(page, returned).getByRole('button', { name: 'Request changes' }).click();
  const send = page.getByRole('alertdialog', { name: 'Request changes' });
  await send.getByLabel('Note to the author').fill('Add the coordinates.');
  await send.getByRole('button', { name: 'Request changes' }).click();
  await expect(panel.getByRole('status').filter({ hasText: 'Sent back to the author.' })).toBeVisible();
  await expect(card(page, returned)).toHaveCount(0);

  // Published: delete it, then restore it from Deleted.
  await show.selectOption((await show.locator('option', { hasText: /^Published/ }).getAttribute('value')) ?? '');
  const published = card(page, approved);
  await expect(published).toContainText('Level 5');
  await published.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog', { name: 'Delete' }).getByRole('button', { name: 'Delete' }).click();
  await expect(published).toHaveCount(0);
  await show.selectOption((await show.locator('option', { hasText: /^Deleted/ }).getAttribute('value')) ?? '');
  await expect(card(page, approved).locator('.article-badges').getByText('Deleted', { exact: true })).toBeVisible();
  await expectNoAxeViolations(page, 'the deleted articles');
  await card(page, approved).getByRole('button', { name: 'Restore' }).click();
  await expect(panel.getByRole('status').filter({ hasText: 'Article restored.' })).toBeVisible();
  await expect(card(page, approved)).toHaveCount(0);

  // A deletion request on the third, once the Admin has published it: declined.
  await show.selectOption((await show.locator('option', { hasText: /^Review \(/ }).getAttribute('value')) ?? '');
  await card(page, requested).getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('alertdialog', { name: 'Approve' }).getByRole('button', { name: 'Approve' }).click();
  await expect(card(page, requested)).toHaveCount(0);
  const current = await (await reporter.get(`/api/member/articles/${requestedId}`)).json() as { version: number };
  const asked = await reporter.post(`/api/member/articles/${requestedId}/request-deletion`, {
    headers: CSRF, data: { version: current.version, reason: 'Filed twice.' },
  });
  expect(asked.status(), await asked.text()).toBe(200);
  await show.selectOption((await show.locator('option', { hasText: /^Deletion requests/ }).getAttribute('value')) ?? '');
  const asking = card(page, requested);
  await expect(asking).toContainText('Filed twice.');
  await asking.getByRole('button', { name: 'Decline the request' }).click();
  await page.getByRole('alertdialog', { name: /Decline/ }).getByRole('button', { name: /Decline/ }).click();
  await expect(panel.getByRole('status').filter({ hasText: 'Deletion request declined.' })).toBeVisible();
  await expect(asking).toHaveCount(0);

  // A proposed edit in the Review list: the Admin sees it, nested below the card's title, but an Editor decides it.
  const latest = await (await reporter.get(`/api/member/articles/${requestedId}`)).json() as { version: number };
  const proposed = await reporter.put(`/api/member/articles/${requestedId}/revision`, {
    headers: CSRF, data: { version: latest.version, title: `${requested} (corrected)` },
  });
  expect(proposed.status(), await proposed.text()).toBe(200);
  await show.selectOption((await show.locator('option', { hasText: /^Review \(/ }).getAttribute('value')) ?? '');
  const revised = card(page, requested);
  await expect(revised.getByRole('heading', { level: 3, name: requested })).toBeVisible();
  await expect(revised).toContainText('An Editor decides this proposed edit.');
  await expect(revised.getByRole('button', { name: /Accept the edit/ })).toHaveCount(0);
  await revised.getByText('Proposed edit by').click();
  await expect(revised.getByRole('heading', { level: 4, name: 'Title' })).toBeVisible();
  const order = await new AxeBuilder({ page }).withRules(['heading-order']).analyze();
  expect(order.violations.map((violation) => violation.nodes.map((node) => node.target.join(' ')).join(', '))).toEqual([]);

  await visitor.dispose();
  await reporter.dispose();
  await adminContext.close();
});
