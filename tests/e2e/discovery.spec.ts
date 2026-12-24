import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Page } from '@playwright/test';
import { ADMIN_STATE, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';
import { daysAgo, seedArticles } from './seed';

// Discovery (#10, docs/PLAN.md §6): search, author pages, statistics and share links, for visitors and members, each
// checked with axe (WCAG 2.2 AA) and at every UI-12 width (TEST-6). Every seeded title carries "Zephyrine", a word no
// other test uses, so the searches here find only these articles.

const CSRF = { 'x-agt-request': '1' };
const PASSWORD = 'discovery e2e password 1';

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

async function signIn(request: APIRequestContext, username: string) {
  const response = await request.post('/api/member/login', { headers: CSRF, data: { username, password: PASSWORD } });
  expect(response.status()).toBe(200);
}

let ids: Record<string, string> = {};
let authorId = '';

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ADMIN_STATE });
  const create = async (username: string, displayName: string, role: string, securityLevel: number) => {
    const response = await context.request.post('/api/admin/members', {
      headers: CSRF, data: { username, displayName, role, securityLevel, password: PASSWORD },
    });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json() as { member: { id: string } }).member.id;
  };
  authorId = await create('zephyr.reporter', 'Zephyr Reporter', 'Reporter', 0);
  await create('zephyr.reader', 'Zephyr Level Three', 'Reader', 3);
  await context.close();

  const [open, restricted, early, former] = seedArticles([
    {
      title: 'Zephyrine trade summit', releaseDate: daysAgo(5), authorId, authorName: 'Zephyr Reporter',
      civilization: 'AGT Bureau of Zoological Research', body: 'Peace & "trade" talks.',
    },
    { title: 'Zephyrine secret annex', releaseDate: daysAgo(6), level: 3, authorId, authorName: 'Zephyr Reporter' },
    { title: 'Zephyrine early survey', releaseDate: '3001-01-15', authorId, authorName: 'Zephyr Reporter' },
    { title: 'Zephyrine former member note', releaseDate: daysAgo(7), authorName: 'Gone Writer' },
  ]);
  ids = { open, restricted, early, former };
});

test.describe('discovery', () => {
  test('search finds articles by words and dates, keeps them in the address and checks the filters first', async ({ page }) => {
    await page.goto('/');
    // The article list's toolbar has the search field and Filters (#55).
    const words = page.getByRole('searchbox', { name: 'Search articles' });
    const filters = page.locator('button[aria-controls="filters-dialog"]');
    const dialog = page.getByRole('dialog', { name: 'Filter articles' });
    await words.fill('zephyr');
    await words.press('Enter');
    await expect(page).toHaveURL(/\?page=search&q=zephyr$/);
    const results = page.getByRole('table', { name: 'Results' });
    await expect(page.locator('.toolbar-count')).toHaveText('Articles: 3');
    await expect(results.getByRole('link', { name: 'Zephyrine trade summit' })).toBeVisible();
    await expect(results.getByRole('link', { name: 'Zephyrine early survey' })).toBeVisible();
    // A visitor reads level 0 only: the level-3 article is not there, not even counted.
    await expect(results).not.toContainText('Zephyrine secret annex');
    await expectNoAxeViolations(page, 'search results');
    await expectNoScroll(page, 'search results');

    // A range of release dates, from the Filters dialog.
    await filters.click();
    await dialog.getByLabel('From').fill('3001-01-01');
    await dialog.getByLabel('To').fill('3001-01-31');
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(page).toHaveURL(/from=3001-01-01&to=3001-01-31/);
    await expect(page.locator('.toolbar-count')).toHaveText('Articles: 1');
    await expect(results.getByRole('link')).toHaveCount(2); // the title and the author
    await expect(results.getByRole('link', { name: 'Zephyrine early survey' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Active filters' }).getByRole('listitem')).toHaveText(['From: 3001-01-01', 'To: 3001-01-31']);

    // A last date before the first is refused before anything is sent (FE-6).
    await filters.click();
    await dialog.getByLabel('To').fill('3000-12-31');
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(dialog.getByText('To is outside the allowed range.')).toBeVisible();
    await expect(page).toHaveURL(/to=3001-01-31/);
    await page.keyboard.press('Escape');

    // Back restores the previous search; Clear all in Filters, then an empty search field, shows everything again.
    await page.goBack();
    await expect(page).toHaveURL(/\?page=search&q=zephyr$/);
    await expect(words).toHaveValue('zephyr');
    await expect(page.locator('.toolbar-count')).toHaveText('Articles: 3');
    await words.fill('');
    await words.press('Enter');
    await expect(page).toHaveURL(/\/$/);

    // FTS5 syntax is only words; text with no word finds nothing.
    await page.goto('/?page=search&q=%22%29%28*');
    await expect(page.getByText('No articles match this search.')).toBeVisible();
    // A filter the page cannot use is shown, not sent; the Filters dialog names it.
    await page.goto('/?page=search&from=nope');
    await expect(page.getByText('Fix the search filters above to search.')).toBeVisible();
    await filters.click();
    await expect(dialog.getByText('From has an invalid format.')).toBeVisible();

    // Fixed and searched, then Back to the unusable filters: nothing of the search that ran stays on screen.
    await dialog.getByLabel('From').fill('3001-01-01');
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('table', { name: 'Results' })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/from=nope$/);
    await expect(page.getByText('Fix the search filters above to search.')).toBeVisible();
    await expect(page.getByRole('table', { name: 'Results' })).toHaveCount(0);
    await expect(page.locator('.toolbar-count')).toHaveText('');
  });

  test('a civilization from the search choices, and a member reading at level 3', async ({ page }) => {
    await page.goto('/?page=search&q=zephyrine');
    await page.locator('button[aria-controls="filters-dialog"]').click();
    const dialog = page.getByRole('dialog', { name: 'Filter articles' });
    await dialog.getByLabel('Civilization').selectOption({ label: 'AGT Bureau of Zoological Research' });
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(page).toHaveURL(/civilization=[0-9a-f-]{36}/);
    await expect(page.locator('.toolbar-count')).toHaveText('Articles: 1');

    await signIn(page.request, 'zephyr.reader');
    await page.goto('/?page=search&q=zephyrine');
    // A member's List counts what they may see, at their level (#55).
    await expect(page.locator('.toolbar-count')).toHaveText('Articles: 4');
    await expect(page.getByRole('link', { name: 'Zephyrine secret annex' })).toBeVisible();
  });

  test('bylines link to author pages, which show only what the reader may read', async ({ page }) => {
    await page.goto(`/?article=${ids.open}`);
    await page.locator('.article-byline').getByRole('link', { name: 'Zephyr Reporter' }).click();
    await expect(page).toHaveURL(new RegExp(`\\?author=${authorId}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Zephyr Reporter' })).toBeFocused();
    await expect(page.getByText('Articles you can read: 2')).toBeVisible();
    const table = page.getByRole('table', { name: 'Articles by Zephyr Reporter' });
    await expect(table.getByRole('link', { name: 'Zephyrine trade summit' })).toBeVisible();
    await expect(table).not.toContainText('Zephyrine secret annex');
    await expectNoAxeViolations(page, 'author page');
    await expectNoScroll(page, 'author page');

    // A deleted member's byline is text, and a made-up author has no page.
    await page.goto(`/?article=${ids.former}`);
    await expect(page.locator('.article-byline')).toHaveText('By Gone Writer');
    await expect(page.locator('.article-byline').getByRole('link')).toHaveCount(0);
    await page.goto('/?author=5f0c3a1e-2b4d-4c6e-8f10-123456789abc');
    await expect(page.getByRole('heading', { level: 1, name: 'Author not found' })).toBeFocused();
    await expectNoAxeViolations(page, 'missing author');

    await signIn(page.request, 'zephyr.reader');
    await page.goto(`/?author=${authorId}`);
    await expect(page.getByText('Articles you can read: 3')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Zephyrine secret annex' })).toBeVisible();
  });

  test('statistics count what the reader may read and link to the articles they count', async ({ page }) => {
    await page.goto('/');
    // Statistics is a header button and a dialog (#55); its close button takes focus.
    await page.getByRole('banner').getByRole('button', { name: 'Statistics' }).click();
    const dialog = page.getByRole('dialog', { name: 'Statistics' });
    await expect(dialog.getByRole('button', { name: 'Close statistics' })).toBeFocused();
    const months = dialog.getByRole('table', { name: 'By month' });
    await expect(months.getByRole('row', { name: /January 3001/ })).toBeVisible();
    const authors = dialog.getByRole('table', { name: 'By author' });
    await expect(authors.getByRole('row', { name: /Zephyr Reporter 2/ })).toBeVisible();
    await expect(authors.getByRole('row', { name: /Gone Writer/ }).getByRole('link')).toHaveCount(0);
    await expectNoAxeViolations(page, 'statistics');
    await expectNoScroll(page, 'statistics');

    await months.getByRole('link', { name: 'January 3001' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/\?page=search&from=3001-01-01&to=3001-01-31$/);
    await expect(page.getByRole('table', { name: 'Results' }).getByRole('link', { name: 'Zephyrine early survey' })).toBeVisible();

    // The former page's link opens the dialog (FE-4).
    await page.goto('/?page=stats');
    await page.getByRole('dialog', { name: 'Statistics' }).getByRole('table', { name: 'By author' }).getByRole('link', { name: 'Zephyr Reporter' }).click();
    await expect(page).toHaveURL(new RegExp(`\\?author=${authorId}$`));

    // A writer's list holds drafts and more besides: a count's link asks for Published, which is what it counts.
    await signIn(page.request, 'zephyr.reporter');
    await page.goto('/?page=stats');
    await page.getByRole('dialog', { name: 'Statistics' }).getByRole('table', { name: 'By month' }).getByRole('link', { name: 'January 3001' }).click();
    await expect(page).toHaveURL(/\?page=search&from=3001-01-01&to=3001-01-31&status=published$/);
    await expect(page.getByRole('list', { name: 'Active filters' }).getByRole('listitem').first()).toBeVisible();
  });

  test('a public article offers share links and Copy link; a restricted one Copy link only', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto(`/?article=${ids.open}`);
    const share = page.getByRole('region', { name: 'Share' });
    const url = new URL(`/?article=${ids.open}`, page.url()).href;
    const expected: Record<string, string> = {
      X: `https://x.com/intent/tweet?${new URLSearchParams({ text: 'Zephyrine trade summit', url })}`,
      Reddit: `https://www.reddit.com/submit?${new URLSearchParams({ url, title: 'Zephyrine trade summit' })}`,
      Facebook: `https://www.facebook.com/sharer/sharer.php?${new URLSearchParams({ u: url })}`,
      Bluesky: `https://bsky.app/intent/compose?${new URLSearchParams({ text: `Zephyrine trade summit ${url}` })}`,
    };
    for (const [name, href] of Object.entries(expected)) {
      const link = share.getByRole('link', { name: new RegExp(`^${name}`) });
      await expect(link).toHaveAttribute('href', href);
      await expect(link).toHaveAttribute('target', '_blank');
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
    await share.getByRole('button', { name: 'Copy link' }).click();
    await expect(share.getByText('Link copied.')).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
    await expectNoAxeViolations(page, 'share links');
    await expectNoScroll(page, 'article with share links');

    await signIn(page.request, 'zephyr.reader');
    await page.goto(`/?article=${ids.restricted}`);
    const restricted = page.getByRole('region', { name: 'Share' });
    await expect(restricted.getByRole('button', { name: 'Copy link' })).toBeVisible();
    await expect(restricted.getByRole('link')).toHaveCount(0);
    await expect(restricted).toContainText('This article is not public');
  });
});
