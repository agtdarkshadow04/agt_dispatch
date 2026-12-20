import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { ADMIN_STATE, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';
import { daysAgo, deleteArticles, seedArticles } from './seed';

// The article list (#55, docs/PLAN.md §15.3): one pane for Published, My articles, All articles and Deleted, with the
// scope switch, the Search button, row checkboxes with one article's actions and the bulk actions, Export (`.md` for
// one, ZIP for several), sortable headings with aria-sort, cards below 760 px, the remembered scope and search panel,
// and the former links. Every view is checked with axe (WCAG 2.2 AA), at every UI-12 width and at 300 px with 2× text.

const CSRF = { 'x-agt-request': '1' };
const PASSWORD = 'article list e2e password 1';
const RUN = Date.now().toString(36);
const SETTINGS_KEY = 'agt_dispatch_settings';
const today = new Date().toISOString().slice(0, 10);

const reporter = `list.reporter.${RUN}`;
const chief = `list.chief.${RUN}`;
const seeded: string[] = [];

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

async function signIn(request: APIRequestContext, username: string) {
  await request.post('/api/member/logout', { headers: CSRF });
  const response = await request.post('/api/member/login', { headers: CSRF, data: { username, password: PASSWORD } });
  expect(response.status(), await response.text()).toBe(200);
}

async function draft(request: APIRequestContext, title: string): Promise<string> {
  const categories = await (await request.get('/api/categories')).json() as { items: { id: string }[] };
  const created = await request.post('/api/member/articles', {
    headers: CSRF, data: { title, body: 'Written for the list test.', releaseDate: today, categoryId: categories.items[0].id },
  });
  expect(created.status(), await created.text()).toBe(201);
  const id = (await created.json() as { article: { id: string } }).article.id;
  seeded.push(id);
  return id;
}

const scopeSwitch = (page: Page) => page.getByRole('group', { name: 'Articles to show' });
const selectBox = (page: Page, title: string) => page.getByRole('checkbox', { name: `Select ${title}` });
const searchToggle = (page: Page) => page.locator('button[aria-controls="article-search-panel"]');
const chiefTitles = [`E2E list chief one ${RUN}`, `E2E list chief two ${RUN}`];

test.beforeAll(async ({ browser }) => {
  await createMember(browser, reporter, `List Reporter ${RUN}`, 'Reporter');
  await createMember(browser, chief, `List Chief ${RUN}`, 'Chief Editor');
  seeded.push(...seedArticles([
    { title: `E2E list Aardvark ${RUN}`, releaseDate: daysAgo(2) },
    { title: `E2E list Zebra ${RUN}`, releaseDate: daysAgo(1) },
    ...chiefTitles.map((title) => ({ title, releaseDate: daysAgo(3) })),
  ]));
});

test.afterAll(() => {
  deleteArticles(seeded);
});

test('a visitor gets the front page with the Search button and sortable headings, but no checkboxes', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'AGT Dispatch' })).toBeVisible();
  await expect(scopeSwitch(page)).toHaveCount(0);
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Import Markdown files' })).toHaveCount(0);

  const search = searchToggle(page);
  await expect(search).toHaveText('Search');
  await expect(search).toHaveAttribute('aria-expanded', 'false');
  await search.click();
  await expect(search).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#article-search-panel')).toBeVisible();
  await expectNoAxeViolations(page, 'the front page with the search form');

  // The panel's state is remembered (plan §15.3).
  await page.reload();
  await expect(searchToggle(page)).toHaveAttribute('aria-expanded', 'true');
  await searchToggle(page).click();
  await page.reload();
  await expect(searchToggle(page)).toHaveAttribute('aria-expanded', 'false');

  // Sorting by title lists every published article, A to Z, then Z to A.
  const titleHeader = page.getByRole('columnheader', { name: /^Article/ }).first();
  await titleHeader.getByRole('button').click();
  await expect(page.getByRole('heading', { name: 'All published articles' })).toBeVisible();
  const sorted = page.getByRole('columnheader', { name: /^Article/ });
  await expect(sorted).toHaveAttribute('aria-sort', 'ascending');
  const rows = page.locator('.article-table tbody tr');
  const titles = async () => (await rows.locator('.article-link').allTextContents()).filter((text) => /list (Aardvark|Zebra)/.test(text) && text.includes(RUN));
  await expect.poll(titles).toEqual([`E2E list Aardvark ${RUN}`, `E2E list Zebra ${RUN}`]);
  await sorted.getByRole('button').click();
  await expect(sorted).toHaveAttribute('aria-sort', 'descending');
  await expect.poll(titles).toEqual([`E2E list Zebra ${RUN}`, `E2E list Aardvark ${RUN}`]);
  await expect(page.getByRole('columnheader', { name: /^Date/ })).not.toHaveAttribute('aria-sort', /./);
  await expectNoAxeViolations(page, 'the sorted list');
  await expectNoScroll(page, 'the sorted list');
});

test('the former search link opens the search panel with its results', async ({ page }) => {
  await page.goto(`/?page=search&q=${encodeURIComponent(`Aardvark ${RUN}`)}`);
  await expect(page.locator('#article-search-panel')).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Results' })).toBeVisible();
  await expect(page.getByRole('link', { name: `E2E list Aardvark ${RUN}` })).toBeVisible();
});

test('a Reporter submits two drafts at once, exports one as .md and two as a ZIP, and gets My articles back', async ({ page }) => {
  await signIn(page.request, reporter);
  const first = `E2E list draft one ${RUN}`;
  const second = `E2E list draft two ${RUN}`;
  await draft(page.request, first);
  await draft(page.request, second);

  await page.goto('/');
  await expect(scopeSwitch(page).getByRole('link')).toHaveText(['Published', 'My articles']);
  await expect(scopeSwitch(page).getByRole('link', { name: 'Published' })).toHaveAttribute('aria-current', 'page');
  await scopeSwitch(page).getByRole('link', { name: 'My articles' }).click();
  await expect(page).toHaveURL(/\?page=my-articles$/);
  await expect(page.getByRole('heading', { level: 1, name: 'My articles' })).toBeFocused();
  await expect(selectBox(page, first)).toBeVisible();
  await expectNoAxeViolations(page, 'My articles');

  // One selected: its own actions, its details and Export as .md.
  await selectBox(page, first).check();
  await expect(page.getByRole('status').filter({ hasText: '1 selected' })).toBeVisible();
  await expect(page.locator('.details-row')).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'Edit', exact: true })).toBeVisible();
  const single = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  expect((await single).suggestedFilename()).toMatch(/\.md$/);
  expect(await readFile(await (await single).path(), 'utf8')).toContain(`title: ${first}`);
  await expectNoAxeViolations(page, 'My articles with one article selected');

  // Two selected: the bulk actions with their counts, and Export as a ZIP.
  await selectBox(page, second).check();
  await expect(page.getByRole('status').filter({ hasText: '2 selected' })).toBeVisible();
  await expect(page.locator('.details-row')).toHaveCount(0);
  const zip = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export (2)' }).click();
  expect((await zip).suggestedFilename()).toMatch(/\.zip$/);

  await page.getByRole('button', { name: 'Submit for review (2)' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Submit for review (2)' });
  await expect(dialog).toContainText('This applies to 2 of the 2 selected articles');
  await expectNoAxeViolations(page, 'the bulk confirmation');
  await dialog.getByRole('button', { name: 'Submit for review' }).click();
  await expect(page.getByRole('status').filter({ hasText: '2 submitted' })).toBeVisible();
  await expect(page.locator('.selection-count')).toHaveText('');
  await expect(page.locator('.managed-table').getByText('Submitted').first()).toBeVisible();

  // The scope is remembered: the next visit opens My articles.
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'My articles' })).toBeVisible();
  await scopeSwitch(page).getByRole('link', { name: 'Published' }).click();
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'AGT Dispatch' })).toBeVisible();

  // Pages the role lacks stay closed: the page names the scope and refuses it.
  await page.goto('/?page=deleted');
  await expect(page.getByRole('alert')).toHaveText('You do not have permission to do this.');
  await expect(page.getByRole('heading', { level: 1, name: 'Deleted articles' })).toBeVisible();
  await expect(scopeSwitch(page)).toHaveCount(0);
  await expect(page.getByRole('checkbox')).toHaveCount(0);
});

test('a Chief Editor deletes two published articles at once and restores them from Deleted', async ({ page }) => {
  await signIn(page.request, chief);
  const [first, second] = chiefTitles;

  await page.goto('/?page=all-articles');
  await expect(scopeSwitch(page).getByRole('link')).toHaveText(['Published', 'My articles', 'All articles', 'Deleted articles']);
  await selectBox(page, first).check();
  await selectBox(page, second).check();
  await page.getByRole('button', { name: 'Delete (2)' }).click();
  await page.getByRole('alertdialog', { name: 'Delete (2)' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('status').filter({ hasText: '2 deleted' })).toBeVisible();
  await expect(selectBox(page, first)).toHaveCount(0);

  await scopeSwitch(page).getByRole('link', { name: 'Deleted articles' }).click();
  await expect(page).toHaveURL(/\?page=deleted$/);
  await selectBox(page, first).check();
  await selectBox(page, second).check();
  // Deleted articles cannot be exported.
  await expect(page.getByRole('button', { name: /^Export/ })).toHaveCount(0);
  await expectNoAxeViolations(page, 'Deleted with two selected');
  await page.getByRole('button', { name: 'Restore (2)' }).click();
  await page.getByRole('alertdialog', { name: 'Restore (2)' }).getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByRole('status').filter({ hasText: '2 restored' })).toBeVisible();
  await scopeSwitch(page).getByRole('link', { name: 'All articles' }).click();
  await expect(selectBox(page, first)).toBeVisible();

  // The header checkbox selects the page, and is mixed when only some are.
  const all = page.getByRole('checkbox', { name: 'Select every article on this page' });
  await selectBox(page, first).check();
  expect(await all.evaluate((box: HTMLInputElement) => box.indeterminate)).toBe(true);
  await all.check();
  expect(await all.evaluate((box: HTMLInputElement) => box.indeterminate)).toBe(false);
  await all.uncheck();
  await expect(page.locator('.selection-count')).toHaveText('');
  await expect(page.getByLabel('Status')).toBeVisible();
  await expectNoAxeViolations(page, 'All articles');
  await expectNoScroll(page, 'All articles');
});

test('below 760 px the rows are cards with their checkboxes, and 300 px with 2× text does not scroll', async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, JSON.stringify({ fontScale: '2x', locale: 'en', timeZone: 'Auto', listScope: 'mine' }));
  }, SETTINGS_KEY);
  await signIn(page.request, reporter);
  const title = `E2E list card ${RUN}`;
  await draft(page.request, title);
  await page.setViewportSize({ width: 520, height: 900 });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'My articles' })).toBeVisible();
  const box = selectBox(page, title);
  await expect(box).toBeVisible();
  // The header becomes a row of controls above the cards: the page's checkbox and the sort buttons stay visible.
  await expect(page.getByRole('checkbox', { name: 'Select every article on this page' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Article/ })).toBeVisible();
  await box.check();
  await expect(page.getByRole('status').filter({ hasText: '1 selected' })).toBeVisible();
  await page.setViewportSize({ width: 300, height: 900 });
  expect(await hasHorizontalScroll(page), 'My articles at 300px and 2×').toBe(false);
  await scopeSwitch(page).getByRole('link', { name: 'Published' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'AGT Dispatch' })).toBeVisible();
  expect(await hasHorizontalScroll(page), 'Published at 300px and 2×').toBe(false);
  await expectNoAxeViolations(page, 'Published at 300px and 2×');
});
