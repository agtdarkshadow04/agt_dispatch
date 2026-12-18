import { createServer } from 'node:http';
import type { Server } from 'node:http';
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { ADMIN_STATE, E2E_EMBED_HOST_ORIGIN, E2E_EMBED_HOST_PORT, E2E_PORT, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';
import { deleteArticles, firstCategory, seedArticles } from './seed';

// The embed (#12, docs/PLAN.md §8, spec §10.11): the headline list at /embed, framed by an allowed origin and refused
// by any other, with its options, its links in a new tab, no cookie sent, axe (WCAG 2.2 AA) and 280 px (EMB-3,
// TEST-6). Its articles are released in the year 4000, so they come first, and are deleted again afterwards.

const CSRF = { 'x-agt-request': '1' };
const PASSWORD = 'embed e2e password 1';
const COVER = `http://127.0.0.1:${E2E_PORT}/AgtOfficialLogo.webp`;

/** A port of the host server that no config allows to frame the embed. */
const OTHER_HOST_PORT = E2E_EMBED_HOST_PORT + 1;
const HOST_PAGE = `<!doctype html><html lang="en"><title>Host</title><body style="background:#1d2633"><main>`
  + `<iframe src="http://127.0.0.1:${E2E_PORT}/embed?count=2&images=1" title="AGT Dispatch headlines" width="320" height="480">`
  + '</iframe></main></body></html>';

let ids: string[] = [];
// A real loopback server for the framing page: Chrome's local network checks refuse a page from page.route() (which
// it counts as public) framing the loopback server, which is not what this test is about.
const hosts: Server[] = [];

async function expectNoAxeViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const summary = results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`);
  expect(summary, `axe violations on ${label}`).toEqual([]);
}

const titles = (page: Page) => page.locator('.embed-title a').evaluateAll((links) => links.map((link) => link.firstChild?.textContent));

test.beforeAll(() => {
  ids = seedArticles([
    { title: 'Embed first headline', releaseDate: '4000-01-07', summary: 'The first summary.', cover: { url: COVER, alt: 'The AGT emblem' } },
    { title: 'Embed second headline', releaseDate: '4000-01-06', summary: 'The second summary.' },
    { title: 'Embed restricted headline', releaseDate: '4000-01-08', level: 1 },
    { title: 'Embed draft headline', releaseDate: '4000-01-09', status: 'draft' },
    ...[5, 4, 3, 2, 1].map((day) => ({ title: `Embed older headline ${day}`, releaseDate: `4000-01-0${day}` })),
  ]);
});

test.beforeAll(async () => {
  for (const port of [E2E_EMBED_HOST_PORT, OTHER_HOST_PORT]) {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(HOST_PAGE);
    });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    hosts.push(server);
  }
});

test.afterAll(async () => {
  deleteArticles(ids);
  for (const server of hosts) await new Promise((resolve) => server.close(resolve));
});

test('lists the newest level-0 headlines with both dates, opening each in a new tab', async ({ page }) => {
  await page.goto('/embed');
  await expect(page.locator('html')).toHaveAttribute('data-embed-theme', 'dark');
  await expect(page.getByRole('heading', { level: 1, name: 'Latest articles' })).toBeVisible();
  await expect(page.locator('.embed-item')).toHaveCount(5);
  expect(await titles(page)).toEqual([
    'Embed first headline', 'Embed second headline', 'Embed older headline 5', 'Embed older headline 4', 'Embed older headline 3',
  ]);
  const first = page.locator('.embed-item').first();
  await expect(first.locator('time')).toHaveAttribute('datetime', '4000-01-07');
  await expect(first.locator('.embed-dates')).toContainText('AGT 5716');
  await expect(first.locator('.embed-summary')).toHaveText('The first summary.');
  await expect(first.locator('img'), 'no thumbnails without images=1').toHaveCount(0);
  await expect(page.getByText('Embed restricted headline')).toHaveCount(0);
  await expect(page.getByText('Embed draft headline')).toHaveCount(0);

  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
  expect(await page.evaluate(() => localStorage.length), 'the embed keeps nothing in the browser').toBe(0);
  await expectNoAxeViolations(page, 'the embed');

  const link = first.getByRole('link', { name: 'Embed first headline (opens in a new tab)' });
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(link).toHaveAttribute('href', `/?article=${ids[0]}`);
  const more = page.getByRole('link', { name: 'More on AGT Dispatch (opens in a new tab)' });
  await expect(more).toHaveAttribute('target', '_blank');
  await expect(more).toHaveAttribute('rel', 'noopener noreferrer');
  const [opened] = await Promise.all([page.context().waitForEvent('page'), link.click()]);
  await opened.waitForLoadState();
  expect(opened.url()).toBe(`http://127.0.0.1:${E2E_PORT}/?article=${ids[0]}`);
  await expect(opened.getByRole('heading', { level: 1, name: 'Embed first headline' })).toBeVisible();
  await opened.close();
});

test('reads its options and falls back to the defaults on invalid values', async ({ page }) => {
  const category = firstCategory();
  await page.goto(`/embed?count=2&images=1&theme=transparent&lang=fr&category=${category.id}`);
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(page.locator('html')).toHaveAttribute('data-embed-theme', 'transparent');
  await expect(page.getByRole('heading', { level: 1, name: `Derniers articles : ${category.name}` })).toBeVisible();
  await expect(page.locator('.embed-item')).toHaveCount(2);
  await expect(page.getByRole('img', { name: 'The AGT emblem' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Embed first headline (s’ouvre dans un nouvel onglet)' })).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'the host page shows through').toBe('rgba(0, 0, 0, 0)');

  // axe cannot see a host page's background through a frame, so the transparent theme gets no contrast check: the
  // README tells operators it is for dark backgrounds. The same options on the dark theme:
  await page.goto(`/embed?images=1&lang=fr&category=${category.id}`);
  await expect(page.getByRole('img', { name: 'The AGT emblem' })).toBeVisible();
  await expectNoAxeViolations(page, 'the embed with images in French');

  await page.goto('/embed?count=99&images=yes&theme=light&lang=xx&category=nope');
  await expect(page.locator('html')).toHaveAttribute('data-embed-theme', 'dark');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('heading', { level: 1, name: 'Latest articles' })).toBeVisible();
  await expect(page.locator('.embed-item')).toHaveCount(5);
  await expect(page.locator('.embed-item img')).toHaveCount(0);
});

test('fits from 280 px, with 2× text', async ({ page }) => {
  await page.goto('/embed?images=1&count=20');
  await expect(page.locator('.embed-item').first()).toBeVisible();
  for (const width of [280, ...WIDTHS]) {
    await page.setViewportSize({ width, height: 700 });
    expect(await hasHorizontalScroll(page), `the embed at ${width}px`).toBe(false);
  }
  await page.setViewportSize({ width: 280, height: 700 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  expect(await hasHorizontalScroll(page), 'the embed at 280px with 2× text').toBe(false);
  await expectNoAxeViolations(page, 'the embed at 280 px');
});

test('sends no cookie and shows a member only what a visitor sees', async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ADMIN_STATE });
  const created = await admin.request.post('/api/admin/members', {
    headers: CSRF, data: { username: 'embed.chief', displayName: 'Embed Chief', role: 'Chief Editor', securityLevel: 5, password: PASSWORD },
  });
  expect(created.status(), await created.text()).toBe(201);
  await admin.close();

  const context = await browser.newContext();
  const signIn = await context.request.post('/api/member/login', { headers: CSRF, data: { username: 'embed.chief', password: PASSWORD } });
  expect(signIn.status()).toBe(200);
  const page = await context.newPage();
  const cookies: (string | undefined)[] = [];
  page.on('request', async (request) => {
    if (request.url().includes('/api/embed/headlines')) cookies.push((await request.allHeaders()).cookie);
  });
  await page.goto('/embed?count=3');
  await expect(page.locator('.embed-item')).toHaveCount(3);
  await expect(page.getByText('Embed restricted headline')).toHaveCount(0);
  expect(cookies).toEqual([undefined]);
  await context.close();
});

test('is framed by an allowed origin and refused by any other (EMB-2)', async ({ page, pageProblems }) => {
  await page.goto(`${E2E_EMBED_HOST_ORIGIN}/`);
  const frame = page.frameLocator('iframe');
  await expect(frame.locator('.embed-item')).toHaveCount(2);
  await expect(frame.getByRole('link', { name: 'Embed first headline (opens in a new tab)' })).toHaveAttribute('target', '_blank');
  await expect(frame.getByRole('img', { name: 'The AGT emblem' })).toBeVisible();
  await expectNoAxeViolations(page, 'the embed in a frame');

  await page.goto(`http://127.0.0.1:${OTHER_HOST_PORT}/`);
  await expect.poll(() => pageProblems.some((problem) => /frame-ancestors/.test(problem))).toBe(true);
  await expect(page.frameLocator('iframe').locator('.embed')).toHaveCount(0);
  // The refusal is the console error this test expects; nothing else may have been logged.
  expect(pageProblems.filter((problem) => !/frame-ancestors/.test(problem))).toEqual([]);
  pageProblems.length = 0;
});

// Embed headlines (#36): the footer's dialog builds the code, copies it and opens the preview.

test('the footer\'s Embed headlines builds, copies and previews the code', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const category = firstCategory();
  await page.goto('/');
  const opener = page.getByRole('contentinfo').getByRole('button', { name: 'Embed headlines' });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Embed headlines' });
  await expect(dialog.getByText(`The code works on ${E2E_EMBED_HOST_ORIGIN}.`)).toBeVisible();
  const code = dialog.getByLabel('Embed code');
  const base = `http://127.0.0.1:${E2E_PORT}/embed`;
  await expect(code).toHaveValue(`<iframe src="${base}?count=5" title="AGT Dispatch headlines" width="100%" height="640"></iframe>`);
  await expectNoAxeViolations(page, 'the Embed headlines dialog');

  await dialog.getByLabel('Number of headlines').selectOption('3');
  await dialog.getByLabel('Category').selectOption({ label: category.name });
  await dialog.getByLabel('Background').selectOption({ label: 'Transparent' });
  await dialog.getByLabel('Language').selectOption('fr');
  await dialog.getByLabel('Show cover images as thumbnails').check();
  const url = `${base}?count=3&category=${category.id}&images=1&theme=transparent&lang=fr`;
  const expected = `<iframe src="${url.replace(/&/g, '&amp;')}" title="Titres d’AGT Dispatch" width="100%" height="450"></iframe>`;
  await expect(code).toHaveValue(expected);

  await dialog.getByRole('button', { name: 'Copy code' }).click();
  await expect(dialog.getByRole('status')).toHaveText('The code was copied.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);

  const preview = dialog.getByRole('link', { name: 'Open preview (opens in a new tab)' });
  await expect(preview).toHaveAttribute('href', url);
  await expect(preview).toHaveAttribute('rel', 'noopener noreferrer');
  const [popup] = await Promise.all([page.waitForEvent('popup'), preview.click()]);
  await expect(popup.locator('html')).toHaveAttribute('data-embed-theme', 'transparent');
  await expect(popup.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(popup.locator('.embed-list')).toBeVisible();
  await popup.close();

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    expect(await hasHorizontalScroll(page), `no horizontal scroll at ${width} px`).toBe(false);
  }
  await page.setViewportSize({ width: 300, height: 900 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  expect(await hasHorizontalScroll(page), 'no horizontal scroll at 300 px with 2× text').toBe(false);
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  await page.setViewportSize({ width: 1180, height: 900 });

  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('Embed headlines is hidden while no site may frame the embed, and says when any site may', async ({ page }) => {
  let origins: string[] = [];
  // The allowed origins come from config.yaml only, so the public settings are changed in the browser (page.route).
  await page.route('**/api/settings/public', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), embedOrigins: origins } });
  });
  await page.goto('/');
  await expect(page.getByRole('contentinfo').getByRole('link', { name: 'Atom feed' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Embed headlines' })).toHaveCount(0);

  origins = ['*'];
  await page.reload();
  await page.getByRole('button', { name: 'Embed headlines' }).click();
  await expect(page.getByRole('dialog').getByText('The code works on any site.')).toBeVisible();
});
