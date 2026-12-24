import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { ADMIN_STATE, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';
import { daysAgo, deleteArticles, seedArticles } from './seed';

// The article list (#55, docs/PLAN.md §15.3): one list narrowed by filters (the search field, the Filters dialog and
// its chips), the one List for visitors and members (#60), rows that select when clicked, Edit and the More
// actions menu, the action bar's counted bulk actions, Export (`.md` for one, ZIP for several), sortable headings with
// aria-sort, the toolbar's Moderation toggle (#60) and the Categories dialog, two-line rows below 760 px, and the former links.
// Every view is checked with axe (WCAG 2.2 AA), at every UI-12 width and at 300 px with 2× text.

const CSRF = { 'x-agt-request': '1' };
const PASSWORD = 'article list e2e password 1';
const RUN = Date.now().toString(36);
const SETTINGS_KEY = 'agt_dispatch_settings';
const today = new Date().toISOString().slice(0, 10);

const reporter = `list.reporter.${RUN}`;
const chief = `list.chief.${RUN}`;
const editor = `list.editor.${RUN}`;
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

async function createMember(browser: Browser, username: string, displayName: string, role: string): Promise<string> {
  const context = await browser.newContext({ storageState: ADMIN_STATE });
  const response = await context.request.post('/api/admin/members', {
    headers: CSRF, data: { username, displayName, role, securityLevel: 5, password: PASSWORD },
  });
  expect(response.status(), await response.text()).toBe(201);
  const { member } = await response.json() as { member: { id: string } };
  await context.close();
  return member.id;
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

/** Moves an article through the workflow through the API, at its current version. */
async function transition(request: APIRequestContext, id: string, action: string, note?: string) {
  const article = await (await request.get(`/api/member/articles/${id}`)).json() as { version: number };
  const response = await request.post(`/api/member/articles/${id}/${action}`, {
    headers: CSRF, data: { version: article.version, ...(note ? { note } : {}) },
  });
  expect(response.status(), await response.text()).toBe(200);
}

const menuOf = (page: Page, title: string) => page.getByRole('button', { name: `More actions for ${title}` });
const selectBox = (page: Page, title: string) => page.getByRole('checkbox', { name: `Select ${title}` });
const row = (page: Page, title: string) => page.locator('.list-table tbody tr').filter({ has: selectBox(page, title) });
const search = (page: Page) => page.getByRole('searchbox', { name: 'Search articles' });
const filtersButton = (page: Page) => page.locator('button[aria-controls="filters-dialog"]');
const filtersDialog = (page: Page) => page.getByRole('dialog', { name: 'Filter articles' });
const chips = (page: Page) => page.getByRole('list', { name: 'Active filters' }).getByRole('listitem');
const selectionCount = (page: Page) => page.locator('.selection-count');
const chiefTitles = [`E2E list chief one ${RUN}`, `E2E list chief two ${RUN}`];

test.beforeAll(async ({ browser }) => {
  await createMember(browser, reporter, `List Reporter ${RUN}`, 'Reporter');
  await createMember(browser, chief, `List Chief ${RUN}`, 'Chief Editor');
  const editorId = await createMember(browser, editor, `List Editor ${RUN}`, 'Editor');
  seeded.push(...seedArticles([
    { title: `E2E list by the Editor ${RUN}`, releaseDate: daysAgo(4), authorId: editorId, authorName: `List Editor ${RUN}` },
    { title: `E2E list Aardvark ${RUN}`, releaseDate: daysAgo(2) },
    { title: `E2E list Zebra ${RUN}`, releaseDate: daysAgo(1) },
    ...chiefTitles.map((title) => ({ title, releaseDate: daysAgo(3) })),
  ]));
});

test.afterAll(() => {
  deleteArticles(seeded);
});

test('a visitor gets the List with the search field and Filters, sortable, but no checkboxes or actions', async ({ page }) => {
  await page.goto('/');
  // The same List as members (#60): its table, sortable, without check boxes or row actions.
  await expect(page.getByRole('heading', { level: 1, name: 'Articles' })).toBeAttached();
  await expect(page.getByRole('table', { name: 'Articles' })).toBeVisible();
  await expect(page.locator('.toolbar-count')).toHaveText(/^Articles: \d+$/);
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^More actions/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Import Markdown files' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Moderation/ })).toHaveCount(0);
  await expect(filtersButton(page)).toHaveAccessibleName('Filters');

  // A visitor's Filters dialog has no Author or Status.
  await filtersButton(page).click();
  await expect(filtersDialog(page)).toBeVisible();
  await expect(filtersDialog(page).getByRole('group', { name: 'Author' })).toHaveCount(0);
  await expect(filtersDialog(page).getByRole('group', { name: 'Status' })).toHaveCount(0);
  await expectNoAxeViolations(page, 'the visitor\'s Filters dialog');
  await page.keyboard.press('Escape');
  await expect(filtersDialog(page)).toHaveCount(0);
  await expect(filtersButton(page)).toBeFocused();

  // The search field searches; the words stay in the address (FE-4).
  await search(page).fill(`list ${RUN}`);
  await search(page).press('Enter');
  await expect(page).toHaveURL(new RegExp(`\\?page=search&q=list\\+${RUN}$`));
  const rows = page.locator('.article-table tbody tr');
  const titles = async () => (await rows.locator('.article-link').allTextContents()).filter((text) => /list (Aardvark|Zebra)/.test(text));
  await expect.poll(titles).toEqual([`E2E list Zebra ${RUN}`, `E2E list Aardvark ${RUN}`]);
  await expect(page.locator('.toolbar-count')).toHaveText(/^Articles: \d+$/);

  // Sorting by title: A to Z, then Z to A.
  const sorted = page.getByRole('columnheader', { name: /^Article/ });
  await sorted.getByRole('button').click();
  await expect(sorted).toHaveAttribute('aria-sort', 'ascending');
  await expect.poll(titles).toEqual([`E2E list Aardvark ${RUN}`, `E2E list Zebra ${RUN}`]);
  await sorted.getByRole('button').click();
  await expect(sorted).toHaveAttribute('aria-sort', 'descending');
  await expect.poll(titles).toEqual([`E2E list Zebra ${RUN}`, `E2E list Aardvark ${RUN}`]);
  await expect(page.getByRole('columnheader', { name: /^Date/ })).not.toHaveAttribute('aria-sort', /./);
  await expectNoAxeViolations(page, 'the search results');
  await expectNoScroll(page, 'the search results');

  // A member's filter in a link is not for a visitor, who is asked to sign in.
  await page.goto('/?page=deleted');
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to see these articles' })).toBeVisible();
  await expect(chips(page)).toHaveCount(0);
});

test('a Reporter filters by Author and Status, selects rows by clicking, exports, and submits two drafts at once', async ({ page }) => {
  await signIn(page.request, reporter);
  const first = `E2E list draft one ${RUN}`;
  const second = `E2E list draft two ${RUN}`;
  await draft(page.request, first);
  await draft(page.request, second);

  // Members get the List at `/`, every article they may see.
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Articles' })).toBeAttached();
  await expect(selectBox(page, first)).toBeVisible();
  await expect(selectBox(page, `E2E list Aardvark ${RUN}`)).toBeVisible();

  // The Filters dialog: Author Me and Status Draft become chips and the address.
  await filtersButton(page).click();
  const dialog = filtersDialog(page);
  await dialog.getByRole('radio', { name: 'Me' }).check();
  await dialog.getByRole('checkbox', { name: 'Draft' }).check();
  await expect(dialog.getByRole('checkbox', { name: 'Proposed edit' })).toHaveCount(0);
  await expectNoAxeViolations(page, 'the Reporter\'s Filters dialog');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page).toHaveURL(/\?page=search&status=draft&author=me$/);
  await expect(chips(page)).toHaveText(['Author: Me', 'Status: Draft']);
  await expect(filtersButton(page)).toHaveAccessibleName('Filters (2 active)');
  await expect(selectBox(page, `E2E list Aardvark ${RUN}`)).toHaveCount(0);
  await expectNoAxeViolations(page, 'the filtered List');

  // Clicking a row selects it; the action bar replaces the toolbar.
  await row(page, first).locator('.category-cell').click();
  await expect(selectBox(page, first)).toBeChecked();
  await expect(selectionCount(page)).toHaveText('1 selected');
  await expect(search(page)).toHaveCount(0);
  await row(page, first).locator('.category-cell').click();
  await expect(selectBox(page, first)).not.toBeChecked();
  await expect(search(page)).toBeVisible();

  // One article's More actions menu: its actions, Download as Markdown and Details.
  const more = row(page, first).getByRole('button', { name: `More actions for ${first}` });
  await more.click();
  const menu = page.getByRole('menu', { name: `More actions for ${first}` });
  await expect(menu.getByRole('menuitem', { name: 'Submit for review' })).toBeVisible();
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  await expectNoAxeViolations(page, 'a row\'s menu');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();
  await more.click();
  const single = page.waitForEvent('download');
  await menu.getByRole('menuitem', { name: 'Download as Markdown' }).click();
  expect((await single).suggestedFilename()).toMatch(/\.md$/);
  expect(await readFile(await (await single).path(), 'utf8')).toContain(`title: ${first}`);
  await expect(row(page, first).getByRole('link', { name: `Edit ${first}` })).toBeVisible();

  // Two selected: the counted bulk actions, and Export as a ZIP.
  await selectBox(page, first).check();
  await selectBox(page, second).check();
  await expect(selectionCount(page)).toHaveText('2 selected');
  const zip = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export (2)' }).click();
  expect((await zip).suggestedFilename()).toMatch(/\.zip$/);
  await expectNoAxeViolations(page, 'the action bar');
  await page.getByRole('button', { name: 'Submit for review (2)' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Submit for review (2)' });
  await expect(confirm).toContainText('This applies to 2 of the 2 selected articles');
  await confirm.getByRole('button', { name: 'Submit for review' }).click();
  await expect(page.getByRole('status').filter({ hasText: '2 submitted' })).toBeVisible();
  // They no longer match Status: Draft, so they leave the list.
  await expect(selectBox(page, first)).toHaveCount(0);
  await expect(search(page)).toBeVisible();

  // Removing a chip widens the list again.
  await chips(page).filter({ hasText: 'Status: Draft' }).getByRole('button', { name: 'Remove filter Status: Draft' }).click();
  await expect(page).toHaveURL(/\?page=search&author=me$/);
  await expect(row(page, first).locator('.status-pill')).toHaveText('Submitted');

  // The former My articles link is Author: Me; a status the role lacks is dropped.
  await page.goto('/?page=my-articles');
  await expect(chips(page)).toHaveText(['Author: Me']);
  await page.goto('/?page=deleted');
  await expect(chips(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Moderation/ })).toHaveCount(0);
  await expectNoScroll(page, 'the Reporter\'s List');
});

test('a Chief Editor uses the Moderation shortcut and Categories, deletes two articles and restores them', async ({ page }) => {
  await signIn(page.request, chief);
  const [first, second] = chiefTitles;
  await page.goto('/');

  // Moderation, the toolbar's toggle beside Filters (#60), filters the list to what waits: Submitted, Proposed edit
  // and Deletion requested. Pressed again, it removes that Status filter and keeps the words.
  const moderation = page.locator('.toolbar-row').getByRole('button', { name: /^Moderation/ });
  await expect(moderation).toHaveAttribute('aria-pressed', 'false');
  const toolbarNames = await page.locator('.toolbar-row button').evaluateAll((buttons) => buttons.map((button) => button.textContent?.trim() || button.getAttribute('aria-label')));
  expect(toolbarNames.indexOf(toolbarNames.find((name) => name?.startsWith('Moderation'))!)).toBe(toolbarNames.indexOf('Filters') + 1);
  await moderation.click();
  await expect(page).toHaveURL(/\?page=search&status=submitted%2Cproposed%2Cdeletion_requested$/);
  await expect(chips(page)).toHaveText(['Status: Submitted', 'Status: Proposed edit', 'Status: Deletion requested']);
  await expect(moderation).toHaveAttribute('aria-pressed', 'true');
  await expectNoAxeViolations(page, 'the List with Moderation on');
  await search(page).fill('outpost');
  await moderation.click();
  await expect(page).toHaveURL(/\?page=search&q=outpost$/);
  await expect(moderation).toHaveAttribute('aria-pressed', 'false');
  await expect(chips(page)).toHaveCount(0);
  // Removing one of its chips turns it off too; a link with its filters turns it on.
  await page.goto('/?page=search&status=deletion_requested,proposed,submitted');
  await expect(moderation).toHaveAttribute('aria-pressed', 'true');
  await chips(page).filter({ hasText: 'Status: Submitted' }).getByRole('button').click();
  await expect(moderation).toHaveAttribute('aria-pressed', 'false');
  await moderation.click();
  await expect(moderation).toHaveAttribute('aria-pressed', 'true');
  // Pressed and focused from the keyboard, its icon stays dark on orange (WCAG 1.4.11), as the pinned toolbar's does.
  for (const toggle of [moderation, page.getByRole('button', { name: 'Pin the toolbar' })]) {
    if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
    await toggle.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(toggle).toBeFocused();
    expect(await toggle.evaluate((element) => element.matches(':focus-visible'))).toBe(true);
    await expect(toggle).toHaveCSS('color', 'rgb(0, 0, 0)');
  }
  await page.getByRole('button', { name: 'Pin the toolbar' }).click();

  // Categories is a dialog of its own.
  await page.getByRole('button', { name: 'Categories' }).click();
  const categories = page.getByRole('dialog', { name: 'Categories' });
  await expect(categories).toBeVisible();
  await expectNoAxeViolations(page, 'the Categories dialog');
  await categories.getByRole('button', { name: 'Close categories' }).click();
  await expect(categories).toHaveCount(0);

  await page.goto('/');
  await selectBox(page, first).check();
  await selectBox(page, second).check();
  await page.getByRole('button', { name: 'Delete (2)' }).click();
  await page.getByRole('alertdialog', { name: 'Delete (2)' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('status').filter({ hasText: '2 deleted' })).toBeVisible();
  await expect(selectBox(page, first)).toHaveCount(0);

  await page.goto('/?page=deleted');
  await expect(chips(page)).toHaveText(['Status: Deleted']);
  await selectBox(page, first).check();
  await selectBox(page, second).check();
  // Deleted articles cannot be exported.
  await expect(page.getByRole('button', { name: /^Export/ })).toHaveCount(0);
  await expectNoAxeViolations(page, 'Deleted with two selected');
  await page.getByRole('button', { name: 'Restore (2)' }).click();
  await page.getByRole('alertdialog', { name: 'Restore (2)' }).getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByRole('status').filter({ hasText: '2 restored' })).toBeVisible();
  await page.goto('/');
  await expect(selectBox(page, first)).toBeVisible();

  // The header checkbox selects the page, and is mixed when only some are.
  const all = page.getByRole('checkbox', { name: 'Select every article on this page' });
  await selectBox(page, first).check();
  expect(await all.evaluate((box: HTMLInputElement) => box.indeterminate)).toBe(true);
  await all.check();
  expect(await all.evaluate((box: HTMLInputElement) => box.indeterminate)).toBe(false);
  await all.uncheck();
  await expect(search(page)).toBeVisible();
  await expectNoAxeViolations(page, 'the Chief Editor\'s List');
  await expectNoScroll(page, 'the Chief Editor\'s List');
});

test('the List is the only layout: a Feed saved by an earlier build is ignored, and Settings has no layout (#60)', async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('agt_dispatch_settings', JSON.stringify({ fontScale: '1x', locale: 'en', timeZone: 'Auto', articleLayout: 'feed' }));
  });
  await signIn(page.request, reporter);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Articles' })).toBeAttached();
  await expect(page.locator('.list-table')).toBeVisible();
  await expect(page.getByRole('table', { name: 'Latest news' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Open settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings.getByLabel('Language')).toBeVisible();
  await expect(settings.getByLabel('Article layout')).toHaveCount(0);
});

test('the toolbar scrolls away unless the reader pins it below the header, which Settings keeps', async ({ page }) => {
  await signIn(page.request, chief);
  await page.setViewportSize({ width: 1280, height: 420 });
  await page.goto('/');
  await expect(selectBox(page, chiefTitles[0])).toBeVisible();
  const pin = page.getByRole('button', { name: 'Pin the toolbar' });
  const toolbar = page.locator('.list-toolbar');
  const header = page.locator('.site-header');
  const toolbarTop = async () => (await toolbar.boundingBox())?.y ?? 0;
  const headerBottom = async () => { const box = await header.boundingBox(); return (box?.y ?? 0) + (box?.height ?? 0); };
  expect(await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight + 300)).toBe(true);

  // Off by default: the toolbar scrolls away under the header.
  await expect(pin).toHaveAttribute('aria-pressed', 'false');
  await page.evaluate(() => window.scrollTo(0, 300));
  expect(await toolbarTop()).toBeLessThan(await headerBottom() - 10);

  // Pinned, it stays right below the header, and so does the action bar while articles are selected.
  await page.evaluate(() => window.scrollTo(0, 0));
  await pin.click();
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
  // In place it has no backdrop and sits on the page background (UI-6).
  const backdrop = () => toolbar.evaluate((element) => {
    const style = getComputedStyle(element, '::before');
    return { content: style.content, width: Number.parseFloat(style.width), page: document.documentElement.clientWidth };
  });
  await expect(toolbar).not.toHaveClass(/\bstuck\b/);
  expect((await backdrop()).content).toBe('none');
  await page.evaluate(() => window.scrollTo(0, 300));
  await expect.poll(async () => Math.abs(await toolbarTop() - await headerBottom())).toBeLessThan(2);
  // Stuck, the header's backdrop spans the window behind it, without a sideways scroll.
  await expect(toolbar).toHaveClass(/\bstuck\b/);
  const stuck = await backdrop();
  expect(stuck.content).not.toBe('none');
  expect(Math.abs(stuck.width - stuck.page)).toBeLessThan(1);
  expect(await hasHorizontalScroll(page)).toBe(false);
  await expectNoAxeViolations(page, 'the pinned toolbar');
  await selectBox(page, chiefTitles[0]).check();
  await expect(page.locator('.list-toolbar .action-bar')).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 300));
  await expect.poll(async () => Math.abs(await toolbarTop() - await headerBottom())).toBeLessThan(2);
  await selectBox(page, chiefTitles[0]).uncheck();

  // The choice is a display setting: it survives a reload, and unpinning lets the toolbar scroll away again.
  await page.reload();
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? '{}').pinToolbar, SETTINGS_KEY)).toBe(true);
  await pin.click();
  await expect(pin).toHaveAttribute('aria-pressed', 'false');
  await page.evaluate(() => window.scrollTo(0, 300));
  expect(await toolbarTop()).toBeLessThan(await headerBottom() - 10);
  await expect(toolbar).not.toHaveClass(/\bstuck\b/);
});

test('below 760 px each row is two lines with its checkbox, and 300 px with 2× text does not scroll', async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, JSON.stringify({ fontScale: '2x', locale: 'en', timeZone: 'Auto' }));
  }, SETTINGS_KEY);
  await signIn(page.request, reporter);
  const title = `E2E list card ${RUN}`;
  await draft(page.request, title);
  await page.setViewportSize({ width: 520, height: 900 });
  await page.goto('/?page=my-articles');
  const box = selectBox(page, title);
  await expect(box).toBeVisible();
  await expect(row(page, title).locator('.category-cell')).toBeHidden();
  await expect(row(page, title).locator('.row-meta')).toBeVisible();
  // The header's checkbox and the sort buttons stay above the rows.
  await expect(page.getByRole('checkbox', { name: 'Select every article on this page' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Article/ })).toBeVisible();
  await row(page, title).locator('.row-meta').click();
  await expect(selectionCount(page)).toHaveText('1 selected');
  await page.setViewportSize({ width: 300, height: 900 });
  expect(await hasHorizontalScroll(page), 'the List at 300px and 2×').toBe(false);
  await expectNoAxeViolations(page, 'the List at 300px and 2×');
  await page.getByRole('button', { name: 'Clear selection' }).click();
  // The row menu stays inside the window: overflow on the left would not even scroll.
  await menuOf(page, title).click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const menuBox = await menu.boundingBox();
  expect(menuBox && menuBox.x >= 0 && menuBox.x + menuBox.width <= 300, `the row menu at 300px and 2× (${JSON.stringify(menuBox)})`).toBe(true);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await filtersButton(page).click();
  expect(await hasHorizontalScroll(page), 'the Filters dialog at 300px and 2×').toBe(false);
  await expectNoAxeViolations(page, 'the Filters dialog at 300px and 2×');
});

test('an Editor reads another member\'s submission on the write page and downloads it before deciding', async ({ page }) => {
  await signIn(page.request, reporter);
  const title = `E2E list submission ${RUN}`;
  const id = await draft(page.request, title);
  await transition(page.request, id, 'submit');
  await signIn(page.request, editor);
  await page.goto('/?page=review');
  // The title opens the write page, read-only: an Editor below Chief cannot edit another member's submission.
  await row(page, title).getByRole('link', { name: title }).click();
  await expect(page).toHaveURL(new RegExp(`\\?page=write&id=${id}$`));
  await expect(page.getByText('You cannot change this article in its current status.')).toBeVisible();
  await page.goBack();
  await menuOf(page, title).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Download as Markdown' }).click();
  expect((await download).suggestedFilename()).toMatch(/\.md$/);
  await signIn(page.request, chief);
  await transition(page.request, id, 'delete');
});

test('a sent-back article shows in the header, and pinning moves the pin from one article to the other', async ({ page }) => {
  await signIn(page.request, reporter);
  const title = `E2E list sent back ${RUN}`;
  const id = await draft(page.request, title);
  await transition(page.request, id, 'submit');
  await signIn(page.request, chief);
  await transition(page.request, id, 'request-changes', 'Please add a source.');
  await signIn(page.request, reporter);
  await page.goto('/');
  const sentBack = page.getByRole('banner').getByRole('link', { name: 'Changes requested (1)' });
  await sentBack.click();
  await expect(page).toHaveURL(/\?page=search&status=changes_requested&author=me$/);
  await expect(sentBack).toHaveAttribute('aria-current', 'page');
  await expect(selectBox(page, title)).toBeVisible();
  await expect(chips(page)).toHaveText(['Author: Me', 'Status: Changes requested']);

  // Pinning the second article unpins the first, in the same write: both rows show it, the pinned one first.
  await signIn(page.request, chief);
  const [first, second] = chiefTitles;
  await page.goto('/');
  for (const pinned of [first, second]) {
    await menuOf(page, pinned).click();
    await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
    await expect(row(page, pinned).locator('.pin-mark')).toBeVisible();
  }
  await expect(row(page, first).locator('.pin-mark')).toHaveCount(0);
  await expect(page.locator('.list-table tbody tr').first()).toContainText(second);
  await menuOf(page, second).click();
  await page.getByRole('menuitem', { name: 'Unpin', exact: true }).click();
  await expect(row(page, second).locator('.pin-mark')).toHaveCount(0);
  await transition(page.request, id, 'delete');
});

test('messages belong to the list and the page they were made on', async ({ page }) => {
  await signIn(page.request, reporter);
  // A failed load's error goes once another list loads.
  let failed = false;
  await page.route('**/api/member/articles?*scope=list*', async (route) => {
    if (failed) return route.continue();
    failed = true;
    // A 4xx the server can send at any time; the fixture counts a 5xx in the console as a failure.
    return route.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: 'rate_limited', message: 'Too many requests.' }) });
  });
  await page.goto('/');
  const alert = page.locator('.error-note[role="alert"]');
  await expect(alert).toBeVisible();
  await search(page).fill(`Aardvark ${RUN}`);
  await search(page).press('Enter');
  await expect(selectBox(page, `E2E list Aardvark ${RUN}`)).toBeVisible();
  await expect(alert).toHaveCount(0);
  await page.unroute('**/api/member/articles?*scope=list*');

  // A submission's confirmation shows once, on the list it leads to, and not again after the reader moves on.
  const title = `E2E list handoff ${RUN}`;
  const id = await draft(page.request, title);
  await page.goto(`/?page=write&id=${id}`);
  await page.getByRole('button', { name: 'Submit for review' }).click();
  await expect(page).toHaveURL(/\?page=search&author=me$/);
  const confirmation = page.locator('.success-note').filter({ hasText: 'Article submitted for review.' });
  await expect(confirmation).toBeVisible();
  await page.getByRole('banner').getByRole('link', { name: /home page$/ }).click();
  await expect(page.locator('.list-table')).toBeVisible();
  await expect(confirmation).toHaveCount(0);
  await signIn(page.request, chief);
  await transition(page.request, id, 'delete');
});

test('typed words go with the filters, and a visitor at a members\' address is asked to sign in', async ({ page }) => {
  await page.goto('/');
  await search(page).fill('harvest');
  await filtersButton(page).click();
  await filtersDialog(page).getByLabel('From').fill('2020-01-01');
  await filtersDialog(page).getByRole('button', { name: 'Done' }).click();
  await expect(page).toHaveURL(/[?&]q=harvest(&|$)/);
  await expect(search(page)).toHaveValue('harvest');

  for (const path of ['/?page=review', '/?page=my-articles', '/?page=categories', '/?page=search&status=draft']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in to see these articles' })).toBeVisible();
  }
  await expectNoAxeViolations(page, 'the sign-in prompt');
  await page.goto('/?page=deletions');
  await page.getByRole('main').getByRole('link', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\?page=login$/);
  await page.getByLabel('Username').fill(chief);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
  // Signed in, the member is back at the list they asked for.
  await expect(page).toHaveURL(/\?page=search&status=deletion_requested$/);
  await expect(chips(page)).toHaveText(['Status: Deletion requested']);
});

test('an export of more than 40 articles asks for a smaller selection', async ({ page }) => {
  const word = `Bulkexport${RUN}`;
  const ids = seedArticles(Array.from({ length: 45 }, (_, index) => ({ title: `E2E list ${word} ${index}`, releaseDate: daysAgo(5) })));
  try {
    await signIn(page.request, chief);
    await page.goto(`/?page=search&q=${word}`);
    await expect(page.locator('.toolbar-count')).toHaveText('Articles: 45');
    while (await page.getByRole('button', { name: 'Show more articles' }).isVisible()) {
      await page.getByRole('button', { name: 'Show more articles' }).click();
      await expect(page.getByRole('button', { name: 'Show more articles' })).toBeEnabled({ timeout: 5000 }).catch(() => undefined);
    }
    await expect(page.locator('.list-table tbody tr')).toHaveCount(45);
    await page.getByRole('checkbox', { name: 'Select every article on this page' }).check();
    await page.getByRole('button', { name: 'Export (45)' }).click();
    await expect(page.getByRole('alert')).toHaveText('Export at most 40 articles at once. Clear some of the selection first.');
  } finally {
    deleteArticles(ids);
  }
});

test('an author\'s name links to their page only on a published row; a first-time author\'s draft keeps it as text (#60)', async ({ page }) => {
  await signIn(page.request, reporter);
  const title = `E2E list first draft ${RUN}`;
  await draft(page.request, title);
  await page.goto('/');
  // The Reporter has nothing published, so their page would be "not found": their name is not a link.
  const own = row(page, title).locator('.author-cell');
  await expect(own).toHaveText(`List Reporter ${RUN}`);
  await expect(own.getByRole('link')).toHaveCount(0);
  const published = row(page, `E2E list by the Editor ${RUN}`).locator('.author-cell').getByRole('link', { name: `List Editor ${RUN}` });
  await published.click();
  await expect(page.getByRole('heading', { level: 1, name: `List Editor ${RUN}` })).toBeVisible();
});

test('an empty front page says nothing has been published yet, not that a search found nothing (#60)', async ({ page }) => {
  // A new installation: the server has articles, so the empty answer is stubbed (no other way to produce it here).
  await page.route(/\/api\/articles\/search(\?|$)/, (route) => route.fulfill({ json: { items: [], nextCursor: null, total: 0 } }));
  await page.goto('/');
  await expect(page.getByText('No articles have been published yet.')).toBeVisible();
  await expect(page.getByText('No articles match this search.')).toHaveCount(0);
  await search(page).fill('nothing');
  await search(page).press('Enter');
  await expect(page.getByText('No articles match this search.')).toBeVisible();
});
