import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { ADMIN_STATE, E2E_PORT, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';

// All articles and Edit on the article page (#42): a Chief Editor reaches other members' published and rejected
// articles from both places and edits them; an Editor gets Edit only where the rules allow it, the article's Reporter
// Propose an edit, and Reporters no All articles page. Every page is checked with axe (WCAG 2.2 AA) and at every
// UI-12 width (TEST-6).

const CSRF = { 'x-agt-request': '1' };
const PASSWORD = 'all articles e2e password 1';
const RUN = Date.now().toString(36);
const BASE = `http://127.0.0.1:${E2E_PORT}`;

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

async function createMember(browser: Browser, username: string, displayName: string, role: string) {
  const context = await browser.newContext({ storageState: ADMIN_STATE });
  const response = await context.request.post('/api/admin/members', {
    headers: CSRF, data: { username, displayName, role, securityLevel: 5, password: PASSWORD },
  });
  expect(response.status(), await response.text()).toBe(201);
  await context.close();
}

async function signInAs(request: APIRequestContext, username: string) {
  await request.post('/api/member/logout', { headers: CSRF });
  const response = await request.post('/api/member/login', { headers: CSRF, data: { username, password: PASSWORD } });
  expect(response.status(), await response.text()).toBe(200);
}

const reporter = `all.reporter.${RUN}`;
const editor = `all.editor.${RUN}`;
const chief = `all.chief.${RUN}`;
const today = new Date().toISOString().slice(0, 10);
const published = `E2E all published ${RUN}`;
const rejected = `E2E all rejected ${RUN}`;
let publishedId = '';
let rejectedId = '';

test.beforeAll(async ({ browser, playwright }) => {
  await createMember(browser, reporter, `All Reporter ${RUN}`, 'Reporter');
  await createMember(browser, editor, `All Editor ${RUN}`, 'Editor');
  await createMember(browser, chief, `All Chief ${RUN}`, 'Chief Editor');
  const request = await playwright.request.newContext({ baseURL: BASE });
  const categories = await (await request.get('/api/categories')).json() as { items: { id: string }[] };
  const categoryId = categories.items[0].id;
  const submit = async (title: string) => {
    await signInAs(request, reporter);
    const created = await request.post('/api/member/articles', { headers: CSRF, data: { title, body: 'From the field.', releaseDate: today, categoryId } });
    expect(created.status(), await created.text()).toBe(201);
    const { article } = await created.json() as { article: { id: string; version: number } };
    const sent = await request.post(`/api/member/articles/${article.id}/submit`, { headers: CSRF, data: { version: article.version } });
    expect(sent.status(), await sent.text()).toBe(200);
    return (await sent.json() as { article: { id: string; version: number } }).article;
  };
  const first = await submit(published);
  const second = await submit(rejected);
  await signInAs(request, editor);
  const approved = await request.post(`/api/member/articles/${first.id}/approve`, {
    headers: CSRF, data: { version: first.version, securityLevel: 0, releaseDate: today, categoryId, civilizationId: null, announce: false },
  });
  expect(approved.status(), await approved.text()).toBe(200);
  const refused = await request.post(`/api/member/articles/${second.id}/reject`, { headers: CSRF, data: { version: second.version } });
  expect(refused.status(), await refused.text()).toBe(200);
  publishedId = first.id;
  rejectedId = second.id;
  await request.dispose();
});

// Since #55 the article list is a table: a row is found by its checkbox, and its actions are in the toolbar while it
// is the only one selected.
const row = (page: Page, title: string) => page.getByRole('checkbox', { name: `Select ${title}` });
async function actionsOf(page: Page, title: string) {
  await row(page, title).check();
  return page.locator('.selection-actions');
}

test('a Chief Editor edits other members\' published and rejected articles from All articles and the article page', async ({ page }) => {
  await signInAs(page.request, chief);
  await page.goto('/');
  await page.getByRole('group', { name: 'Articles to show' }).getByRole('link', { name: 'All articles' }).click();
  await expect(page).toHaveURL(/\?page=all-articles$/);
  await expect(page.getByRole('heading', { level: 1, name: 'All articles' })).toBeVisible();
  const status = page.getByLabel('Status');
  await expect(status.locator('option').first()).toHaveText(/^All statuses \(\d+\)$/);
  await expectNoAxeViolations(page, 'All articles');
  await expectNoScroll(page, 'All articles');

  // The filter keeps the list to one status, and a selected article offers what the rules allow.
  await status.selectOption('rejected');
  await expect(row(page, rejected)).toBeVisible();
  await expect(row(page, published)).toHaveCount(0);
  await (await actionsOf(page, rejected)).getByRole('link', { name: /^Edit\b/ }).click();
  await expect(page).toHaveURL(new RegExp(`\\?page=write&id=${rejectedId}$`));
  await expect(page.getByRole('heading', { level: 1, name: 'Edit article' })).toBeVisible();
  await page.getByLabel('Title').fill(`${rejected} edited`);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Changes saved.' })).toBeVisible();

  await page.goto('/?page=all-articles');
  await page.getByLabel('Status').selectOption('published');
  await expect((await actionsOf(page, published)).getByRole('link', { name: /^Edit\b/ })).toBeVisible();

  // The article's own page offers Edit too.
  await page.goto(`/?article=${publishedId}`);
  await expect(page.getByRole('heading', { level: 1, name: published })).toBeVisible();
  await page.getByRole('link', { name: 'Edit', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`\\?page=write&id=${publishedId}$`));
  await page.getByLabel('Title').fill(`${published} edited`);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Changes saved.' })).toBeVisible();
  await page.goto(`/?article=${publishedId}`);
  await expect(page.getByRole('heading', { level: 1, name: `${published} edited` })).toBeVisible();
  await expectNoAxeViolations(page, 'the article page with Edit');
  await expectNoScroll(page, 'the article page with Edit');
});

test('Editors get Edit only where the rules allow it, Reporters Propose an edit, and visitors nothing', async ({ page }) => {
  await signInAs(page.request, editor);
  await page.goto('/?page=all-articles');
  await page.getByLabel('Status').selectOption('rejected');
  await expect(row(page, `${rejected} edited`)).toBeVisible();
  const refused = await actionsOf(page, `${rejected} edited`);
  await expect(page.locator('.selection-count')).toHaveText('1 selected');
  await expect(refused.getByRole('link', { name: /^Edit/ })).toHaveCount(0);
  await page.goto(`/?article=${publishedId}`);
  await expect(page.getByRole('link', { name: 'Edit', exact: true })).toBeVisible();

  await signInAs(page.request, reporter);
  await page.goto(`/?article=${publishedId}`);
  await expect(page.getByRole('link', { name: 'Propose an edit' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Edit', exact: true })).toHaveCount(0);
  await page.goto('/');
  await expect(page.getByRole('group', { name: 'Articles to show' }).getByRole('link', { name: 'All articles' })).toHaveCount(0);
  await page.goto('/?page=all-articles');
  await expect(page.getByRole('alert')).toBeVisible();

  await page.request.post('/api/member/logout', { headers: CSRF });
  await page.goto(`/?article=${publishedId}`);
  await expect(page.getByRole('heading', { level: 1, name: `${published} edited` })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download as Markdown' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Edit/ })).toHaveCount(0);
});
