import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { ADMIN_STATE, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';
import { daysAgo, deleteArticles, seedArticles } from './seed';

// Reading (#7, docs/PLAN.md §3, §6): the front page's List (#60) with the pinned article first, page by page;
// an article's page; visibility by security level; and category management for Chief Editors (§5.3). Every view is
// checked with axe (WCAG 2.2 AA) and at every UI-12 width (TEST-6).

const CSRF = { 'x-agt-request': '1' };
const PASSWORD = 'reading e2e password 1';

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

/** Creates a local member through the Admin's API and returns their ID. */
async function createMember(browser: Browser, username: string, role: string, securityLevel: number): Promise<string> {
  const context = await browser.newContext({ storageState: ADMIN_STATE });
  const response = await context.request.post('/api/admin/members', {
    headers: CSRF, data: { username, displayName: username.replace('.', ' '), role, securityLevel, password: PASSWORD },
  });
  expect(response.status(), await response.text()).toBe(201);
  const { member } = await response.json() as { member: { id: string } };
  await context.close();
  return member.id;
}

/** Deletes a member through the Admin's API. */
async function deleteMember(browser: Browser, id: string) {
  const context = await browser.newContext({ storageState: ADMIN_STATE });
  const response = await context.request.delete(`/api/admin/members/${id}`, { headers: CSRF });
  expect(response.status(), await response.text()).toBe(204);
  await context.close();
}

async function signIn(request: APIRequestContext, username: string) {
  const response = await request.post('/api/member/login', { headers: CSRF, data: { username, password: PASSWORD } });
  expect(response.status()).toBe(200);
}

let ids: Record<string, string> = {};
// Everything this file creates, removed again after it. When a test fails, Playwright starts a new worker and runs
// beforeAll again for the tests left, so beforeAll must find none of its own articles or members still there.
let seeded: string[] = [];
let members: string[] = [];

test.beforeAll(async ({ browser }) => {
  const [pinned, recent, older, restricted, draft, markdown] = seedArticles([
    { title: 'E2E pinned welcome', summary: 'Read this first.', releaseDate: daysAgo(400), pinned: true, location: 'Euclid' },
    {
      title: 'E2E recent expedition', releaseDate: daysAgo(1), location: 'Hilbert Dimension, Eissentam',
      civilization: 'AGT Bureau of Zoological Research', body: 'A **long** body that becomes the summary when there is none.',
    },
    { title: 'E2E older archive 0', releaseDate: daysAgo(100) },
    { title: 'E2E restricted briefing', releaseDate: daysAgo(2), level: 3 },
    { title: 'E2E unpublished draft', releaseDate: daysAgo(1), status: 'draft' },
    {
      title: 'E2E markdown article', releaseDate: daysAgo(3), location: 'Calypso',
      civilization: 'AGT Bureau of Zoological Research',
      body: '## Section heading\n\nA [safe link](https://example.com/page) and <script>alert(1)</script> as text.\n\n| A | B |\n| - | - |\n| 1 | 2 |',
    },
  ]);
  seeded.push(pinned, recent, older, restricted, draft, markdown);
  // Enough older articles for two pages of news.pageSize (25).
  seeded.push(...seedArticles(Array.from({ length: 26 }, (_, index) => ({ title: `E2E older archive ${index + 1}`, releaseDate: daysAgo(101 + index) }))));
  seeded.push(...seedArticles([{ title: 'E2E restricted archive', releaseDate: daysAgo(99), level: 3 }]));
  ids = { pinned, recent, older, restricted, draft, markdown };
  members.push(await createMember(browser, 'level3.reader', 'Reader', 3));
  members.push(await createMember(browser, 'chief.editor', 'Chief Editor', 0));
});

test.afterAll(async ({ browser }) => {
  deleteArticles(seeded);
  for (const id of members) await deleteMember(browser, id);
  seeded = [];
  members = [];
});

/** The front page's List (#60): members and visitors alike. */
const articlesTable = (page: Page) => page.getByRole('table', { name: 'Articles' });
const rowOf = (page: Page, title: string) => articlesTable(page).getByRole('row').filter({ has: page.getByRole('link', { name: title, exact: true }) });

/** Shows more articles until `title` is listed, as a reader scrolling down would. */
async function showMoreUntil(page: Page, title: string) {
  const more = page.getByRole('button', { name: 'Show more articles' });
  // Wait for the list's first page, so a list still loading is not taken for one without the article.
  await expect(articlesTable(page).getByRole('row').nth(1)).toBeVisible();
  for (let pages = 0; pages < 20 && await rowOf(page, title).count() === 0; pages += 1) {
    await expect(more).toBeEnabled();
    const rows = await articlesTable(page).getByRole('row').count();
    await more.click();
    await expect.poll(() => articlesTable(page).getByRole('row').count()).toBeGreaterThan(rows);
  }
  await expect(rowOf(page, title)).toBeVisible();
}

test.describe('reading', () => {
  test('a visitor gets the List: the pinned article first, published articles of level 0, page by page', async ({ page }) => {
    await page.goto('/');
    const table = articlesTable(page);
    // The pinned article comes first, marked with its pin.
    const first = table.getByRole('row').nth(1);
    await expect(first.getByRole('link', { name: 'E2E pinned welcome' })).toBeVisible();
    await expect(first.locator('.pin-mark')).toBeVisible();
    const recent = rowOf(page, 'E2E recent expedition');
    await expect(recent.locator('.author-cell')).toHaveText('E2E Reporter');
    // Visitors read level 0 only, never a draft; they get no check boxes, no actions and no levels.
    await expect(page.getByText('E2E restricted briefing')).toHaveCount(0);
    await expect(page.getByText('E2E unpublished draft')).toHaveCount(0);
    await expect(table.getByRole('checkbox')).toHaveCount(0);
    await expect(table.getByRole('button', { name: /^More actions/ })).toHaveCount(0);
    await expect(table.locator('.level-mark')).toHaveCount(0);
    const titles = await table.getByRole('link').filter({ hasText: /^E2E / }).allTextContents();
    expect(titles.indexOf('E2E recent expedition')).toBeLessThan(titles.indexOf('E2E markdown article'));
    // Clicking a row selects nothing.
    await recent.locator('.date-cell').click();
    await expect(page).toHaveURL(/\/$/);
    await expectNoAxeViolations(page, 'the visitors\' List');
    await expectNoScroll(page, 'the visitors\' List');

    const rows = await table.getByRole('row').count();
    await page.getByRole('button', { name: 'Show more articles' }).click();
    await expect.poll(() => table.getByRole('row').count()).toBeGreaterThan(rows);
    await showMoreUntil(page, 'E2E older archive 26');
    await expect(page.getByText('E2E restricted archive')).toHaveCount(0);
    await expectNoAxeViolations(page, 'the visitors\' List with more articles');
    await expectNoScroll(page, 'the visitors\' List with more articles');
  });

  test('an article page shows its byline, dates, location and body, and Back returns to the front page', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: 'E2E markdown article' }).click();
    await expect(page).toHaveURL(new RegExp(`\\?article=${ids.markdown}$`));
    const heading = page.getByRole('heading', { level: 1, name: 'E2E markdown article' });
    await expect(heading).toBeFocused();
    const article = page.getByRole('article');
    await expect(article).toContainText('By E2E Reporter, AGT Bureau of Zoological Research');
    await expect(article.getByText('Earth date')).toBeVisible();
    await expect(article.getByText('AGT date')).toBeVisible();
    await expect(article).toContainText('Calypso');
    await expect(article.getByRole('heading', { level: 2, name: 'Section heading' })).toBeVisible();
    const link = article.getByRole('link', { name: 'safe link' });
    await expect(link).toHaveAttribute('href', 'https://example.com/page');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(article).toContainText('<script>alert(1)</script> as text.');
    await expect(article.getByRole('table')).toBeVisible();
    await expectNoAxeViolations(page, 'an article page');
    await expectNoScroll(page, 'an article page');

    await page.getByRole('link', { name: 'Back to the front page' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Articles' })).toBeFocused();
    await page.goBack();
    await expect(page.getByRole('heading', { level: 1, name: 'E2E markdown article' })).toBeVisible();
  });

  test('an article above the reader\'s level looks like one that does not exist', async ({ page }) => {
    for (const id of [ids.restricted, ids.draft, '5f0c3a1e-2b4d-4c6e-8f10-123456789abc']) {
      await page.goto(`/?article=${id}`);
      await expect(page.getByRole('heading', { level: 1, name: 'Article not found' })).toBeFocused();
      await expect(page.getByRole('alert')).toHaveText('This article does not exist, or it is not available to you.');
    }
    await expectNoAxeViolations(page, 'a missing article');
  });

  test('a member reads up to their level, with each article\'s level, and reads as a visitor again once signed out', async ({ page }) => {
    await signIn(page.request, 'level3.reader');
    await page.goto('/');
    const restricted = rowOf(page, 'E2E restricted briefing');
    await expect(restricted).toBeVisible();
    await expect(restricted.locator('.level-mark')).toHaveAttribute('title', 'Level 3');
    await expectNoAxeViolations(page, 'the List for a member');
    await expectNoScroll(page, 'the List for a member');
    await restricted.getByRole('link', { name: 'E2E restricted briefing' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'E2E restricted briefing' })).toBeVisible();
    await page.getByRole('link', { name: 'Back to the front page' }).click();

    await page.getByRole('button', { name: /Your account/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'You are signed out.' })).toBeVisible();
    await expect(page.getByText('E2E restricted briefing')).toHaveCount(0);
    await expect(rowOf(page, 'E2E recent expedition')).toBeVisible();
  });
});

test.describe('a changing reader', () => {
  test('a page still loading when the member signs out is never shown to the visitor', async ({ page }) => {
    await signIn(page.request, 'level3.reader');
    await page.goto('/');
    await expect(rowOf(page, 'E2E restricted briefing')).toBeVisible();
    // Hold the member's next page until the member has signed out.
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    let handled: Promise<void> = Promise.resolve();
    const nextPage = '**/api/member/articles?*cursor=*';
    await page.route(nextPage, (route) => {
      // An aborted request can no longer be continued.
      handled = held.then(() => route.continue()).catch(() => undefined);
      return handled;
    });
    await page.getByRole('button', { name: 'Show more articles' }).click();
    await page.getByRole('button', { name: /Your account/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'You are signed out.' })).toBeVisible();
    await expect(rowOf(page, 'E2E recent expedition')).toBeVisible();
    // Let the member's request go on (it may have been aborted already), then let any answer be handled.
    release();
    await handled;
    await page.waitForLoadState('networkidle');
    await page.unroute(nextPage);
    await expect(page.getByText('E2E restricted archive')).toHaveCount(0);
    await expect(page.getByText('E2E restricted briefing')).toHaveCount(0);
    // The visitor's own pages still load, without the restricted articles.
    await showMoreUntil(page, 'E2E older archive 26');
    await expect(page.getByText('E2E restricted archive')).toHaveCount(0);
  });
});

test.describe('categories', () => {
  test('a Chief Editor adds, renames, reorders, retires and restores categories', async ({ page }) => {
    await signIn(page.request, 'chief.editor');
    await page.goto('/');
    // Categories is a dialog of the header (#55).
    await page.getByRole('banner').getByRole('button', { name: 'Categories', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Categories' });
    await expect(page).toHaveURL(/\/$/);
    const list = dialog.locator('ol.category-list');
    await expect(list.getByRole('listitem')).toHaveCount(4);
    await expectNoAxeViolations(page, 'the categories page');
    await expectNoScroll(page, 'the categories page');

    // Add, with the shared rule checked first and the server's duplicate check.
    const name = page.getByRole('textbox', { name: 'Name', exact: true });
    await page.getByRole('button', { name: 'Add category' }).click();
    await expect(page.getByText('Name is required.')).toBeVisible();
    await name.fill('events');
    await page.getByRole('button', { name: 'Add category' }).click();
    await expect(page.getByText('Name already exists.')).toBeVisible();
    await name.fill('E2E Lore');
    await page.getByRole('button', { name: 'Add category' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Category E2E Lore added.' })).toBeVisible();
    await expect(list.getByRole('listitem')).toHaveCount(5);

    // Rename.
    await page.getByRole('button', { name: 'Rename E2E Lore' }).click();
    const rename = page.getByRole('textbox', { name: 'New name for E2E Lore' });
    await expect(rename).toBeFocused();
    await expectNoAxeViolations(page, 'renaming a category');
    await rename.fill('E2E Legends');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Category E2E Legends saved.' })).toBeVisible();

    // Move up, by keyboard: focus stays on the moved category.
    await page.getByRole('button', { name: 'Move E2E Legends up' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'E2E Legends moved to position 4.' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Move E2E Legends up' })).toBeFocused();
    await expect(list.getByRole('listitem').nth(3)).toContainText('E2E Legends');

    // Retire and restore; a retired category leaves the public list.
    await page.getByRole('button', { name: 'Retire E2E Legends' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Category E2E Legends retired.' })).toBeVisible();
    await expect(list.getByRole('listitem').nth(3)).toContainText('Retired');
    const publicNames = (await (await page.request.get('/api/categories')).json()).items.map((category: { name: string }) => category.name);
    expect(publicNames).not.toContain('E2E Legends');
    await expectNoAxeViolations(page, 'the categories page with a retired category');
    await expectNoScroll(page, 'the categories page with a retired category');
    await page.getByRole('button', { name: 'Restore E2E Legends' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Category E2E Legends restored.' })).toBeVisible();
  });

  test('a Chief Editor adds a civilization the directory lacks, offered at once, and deletes a mistyped one', async ({ browser, page }) => {
    await signIn(page.request, 'chief.editor');
    // The former page's link opens the dialog (FE-4).
    await page.goto('/?page=categories');
    await expect(page.getByRole('dialog', { name: 'Categories' })).toBeVisible();
    const name = page.getByRole('textbox', { name: 'Civilization name' });
    const add = page.getByRole('button', { name: 'Add civilization' });
    await add.click();
    await expect(page.getByText('Civilization name is required.')).toBeVisible();
    await name.fill('alliance of galactic travellers');
    await add.click();
    await expect(page.getByText('Civilization name already exists.')).toBeVisible();
    await expectNoAxeViolations(page, 'the categories page with a civilization error');
    await name.fill('E2E Lone Wanderers');
    await add.click();
    await expect(page.getByRole('status').filter({ hasText: 'Civilization E2E Lone Wanderers added: the article form offers it.' })).toBeVisible();
    await expect(name).toHaveValue('');
    const offered = (await (await page.request.get('/api/member/civilizations')).json()).items.map((item: { name: string }) => item.name);
    expect(offered).toContain('E2E Lone Wanderers');

    // A mistyped one is deleted after a confirmation; Escape cancels and puts focus back.
    const manual = page.getByRole('region', { name: 'Civilizations added by hand' });
    await name.fill('E2E Lone Wanderes');
    await add.click();
    await expect(manual.getByRole('listitem').filter({ hasText: 'E2E Lone Wanderes' })).toBeVisible();
    await expect(manual.getByRole('listitem').filter({ hasText: 'E2E Lone Wanderers' })).toBeVisible();
    const remove = manual.getByRole('button', { name: 'Delete E2E Lone Wanderes', exact: true });
    await remove.click();
    const confirm = page.getByRole('alertdialog', { name: 'Delete E2E Lone Wanderes?' });
    await expect(confirm.getByText('The article form stops offering it, and the name can be added again.')).toBeVisible();
    await expectNoAxeViolations(page, 'the delete civilization dialog');
    await page.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    await expect(remove).toBeFocused();
    await remove.click();
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'E2E Lone Wanderes was deleted.' })).toBeVisible();
    await expect(manual.getByRole('heading', { name: 'Civilizations added by hand' })).toBeFocused();
    await expect(manual.getByRole('listitem').filter({ hasText: 'E2E Lone Wanderes' })).toHaveCount(0);
    await expectNoAxeViolations(page, 'the categories page with civilizations added by hand');
    await expectNoScroll(page, 'the categories page');

    // The Admin deletes the other one in the Civilizations tab.
    const adminContext = await browser.newContext({ storageState: ADMIN_STATE });
    const adminPage = await adminContext.newPage();
    await adminPage.goto('/admin');
    await adminPage.getByRole('tab', { name: 'Civilizations' }).click();
    const entries = adminPage.getByRole('region', { name: 'Entries' });
    await entries.getByRole('searchbox', { name: 'Search names' }).fill('E2E Lone');
    await entries.getByRole('button', { name: 'Delete E2E Lone Wanderers', exact: true }).click();
    const adminConfirm = adminPage.getByRole('alertdialog', { name: 'Delete E2E Lone Wanderers?' });
    await expectNoAxeViolations(adminPage, 'the Admin\'s delete civilization dialog');
    await adminConfirm.getByRole('button', { name: 'Delete' }).click();
    await expect(entries.getByRole('status')).toHaveText('E2E Lone Wanderers was deleted.');
    await expect(entries.getByRole('heading', { name: 'Entries' })).toBeFocused();
    await expect(entries.getByText('No entry matches.')).toBeVisible();
    await adminContext.close();
    const left = (await (await page.request.get('/api/member/civilizations/manual')).json()).items;
    expect(left).toEqual([]);
  });

  test('other members get no button, and the link opens nothing', async ({ page }) => {
    await signIn(page.request, 'level3.reader');
    await page.goto('/');
    await expect(page.locator('#list-heading')).toHaveText('Articles');
    await expect(page.getByRole('banner').getByRole('button', { name: 'Categories', exact: true })).toHaveCount(0);
    await page.goto('/?page=categories');
    await expect(page.locator('#list-heading')).toHaveText('Articles');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});
