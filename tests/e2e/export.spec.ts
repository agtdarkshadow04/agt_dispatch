import { readFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Browser, Download, Page } from '@playwright/test';
import yauzl from 'yauzl';
import { ADMIN_STATE, E2E_PORT, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';

// Markdown export (#33): Download as Markdown on an article's page and in the writing lists, built in the browser,
// with upload links absolute on `site.publicUrl`; Export as Markdown (ZIP) on My articles and on the Admin's Articles
// tab. Every page is checked with axe (WCAG 2.2 AA) and at every UI-12 width (TEST-6).

const CSRF = { 'x-agt-request': '1' };
const PASSWORD = 'export e2e password 1';
const RUN = Date.now().toString(36);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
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

async function text(download: Download): Promise<string> {
  return readFile(await download.path(), 'utf8');
}

/** The names of the files in a downloaded ZIP. */
async function zipNames(download: Download): Promise<string[]> {
  const buffer = await readFile(await download.path());
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error);
      const names: string[] = [];
      zip.on('entry', (entry: yauzl.Entry) => { names.push(entry.fileName); zip.readEntry(); });
      zip.on('end', () => resolve(names));
      zip.on('error', reject);
      zip.readEntry();
    });
  });
}

const reporter = `export.reporter.${RUN}`;
const editor = `export.editor.${RUN}`;
// Reporters submit today's date; the Editor approves with a past one (a later one would schedule the article).
const today = new Date().toISOString().slice(0, 10);
const releaseDate = '2001-04-02';
const published = `E2E export published ${RUN}`;
const draft = `E2E export draft ${RUN}`;
let publishedId = '';
let imageUrl = '';

test.beforeAll(async ({ browser, playwright }) => {
  await createMember(browser, reporter, `Export Reporter ${RUN}`, 'Reporter');
  await createMember(browser, editor, `Export Editor ${RUN}`, 'Editor');
  const request = await playwright.request.newContext({ baseURL: BASE });
  await signInAs(request, reporter);
  const upload = await request.post('/api/member/uploads', { headers: CSRF, multipart: { file: { name: 'map.png', mimeType: 'image/png', buffer: PNG } } });
  expect(upload.status(), await upload.text()).toBe(201);
  imageUrl = (await upload.json() as { url: string }).url;
  const categories = await (await request.get('/api/categories')).json() as { items: { id: string; name: string }[] };
  const categoryId = categories.items[0].id;
  const create = async (title: string, body: string) => {
    const response = await request.post('/api/member/articles', { headers: CSRF, data: { title, body, releaseDate: today, categoryId } });
    expect(response.status(), await response.text()).toBe(201);
    return await response.json() as { article: { id: string; version: number } };
  };
  await create(draft, 'Still being written.');
  const { article } = await create(published, `The survey is done.\n\n![The map](${imageUrl})`);
  const submitted = await request.post(`/api/member/articles/${article.id}/submit`, { headers: CSRF, data: { version: article.version } });
  expect(submitted.status(), await submitted.text()).toBe(200);
  const { version } = (await submitted.json() as { article: { version: number } }).article;
  await signInAs(request, editor);
  const approved = await request.post(`/api/member/articles/${article.id}/approve`, {
    headers: CSRF, data: { version, securityLevel: 0, releaseDate, categoryId, civilizationId: null, announce: false },
  });
  expect(approved.status(), await approved.text()).toBe(200);
  publishedId = article.id;
  await request.dispose();
});

test('a reader downloads an article as Markdown with absolute image links', async ({ page }) => {
  await page.goto(`/?article=${publishedId}`);
  await expect(page.getByRole('heading', { level: 1, name: published })).toBeVisible();
  const button = page.getByRole('button', { name: 'Download as Markdown' });
  await expectNoAxeViolations(page, 'the article page');
  await expectNoScroll(page, 'the article page');
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  expect(download.suggestedFilename()).toBe(`${releaseDate}-e2e-export-published-${RUN}.md`);
  const markdown = await text(download);
  expect(markdown).toMatch(new RegExp(`^---\\ntitle: E2E export published ${RUN}\\n`));
  expect(markdown).toContain(`releaseDate: ${releaseDate}\n`);
  expect(markdown).toContain('level: 0\n');
  expect(markdown).toContain(`author: Export Reporter ${RUN}\n`);
  expect(markdown).toContain(`---\n\nThe survey is done.\n\n![The map](${BASE}${imageUrl})`);
});

// Since #55 members export from the article list: selected articles' Export downloads one as `.md`, several as a ZIP.
const row = (page: Page, title: string) => page.getByRole('checkbox', { name: `Select ${title}` });
const exportButton = (page: Page) => page.locator('.action-bar').getByRole('button', { name: /^Export/ });

test('a Reporter exports a draft as Markdown and their own articles as a ZIP', async ({ page }) => {
  await signInAs(page.request, reporter);
  await page.goto('/?page=my-articles');
  await expect(row(page, draft)).toBeVisible();
  await expectNoAxeViolations(page, 'My articles');
  await expectNoScroll(page, 'My articles');

  await row(page, draft).check();
  const [single] = await Promise.all([page.waitForEvent('download'), exportButton(page).click()]);
  expect(single.suggestedFilename()).toBe(`${today}-e2e-export-draft-${RUN}.md`);
  const markdown = await text(single);
  expect(markdown).toContain(`title: E2E export draft ${RUN}\n`);
  // A draft has no final level yet: the suggested one, and no publication date.
  expect(markdown).toContain('level: 0\n');
  expect(markdown).not.toContain('published:');

  await row(page, published).check();
  await expect(exportButton(page)).toHaveAccessibleName('Export (2)');
  const [zip] = await Promise.all([page.waitForEvent('download'), exportButton(page).click()]);
  expect(zip.suggestedFilename()).toMatch(/^dispatch-articles-\d{4}-\d{2}-\d{2}\.zip$/);
  await expect(page.getByRole('status').filter({ hasText: 'The export was downloaded.' })).toBeVisible();
  const names = await zipNames(zip);
  expect(names.sort()).toEqual([`${releaseDate}-e2e-export-published-${RUN}.md`, `${today}-e2e-export-draft-${RUN}.md`].sort());
});

test('an Editor exports a published article they can read, but never another member\'s draft', async ({ page }) => {
  await signInAs(page.request, editor);
  await page.goto(`/?page=search&q=${RUN}`);
  await row(page, published).check();
  const [single] = await Promise.all([page.waitForEvent('download'), exportButton(page).click()]);
  expect(single.suggestedFilename()).toBe(`${releaseDate}-e2e-export-published-${RUN}.md`);
  expect(await text(single)).toContain(`![The map](${BASE}${imageUrl})`);
  // Never another member's draft: it is in no list the Editor has.
  await page.goto('/?page=all-articles');
  await expect(row(page, published)).toBeVisible();
  await expect(row(page, draft)).toHaveCount(0);
});

test('the Admin exports every article but drafts from the Articles tab', async ({ browser }) => {
  const context = await browser.newContext({ storageState: ADMIN_STATE });
  const page = await context.newPage();
  await page.goto('/admin');
  await expect(page.getByRole('tab', { name: 'Articles' })).toHaveAttribute('aria-selected', 'true');
  const panel = page.getByRole('tabpanel');
  await expect(panel.getByRole('article', { name: published })).toBeVisible();
  await expectNoAxeViolations(page, 'the Articles tab');
  await expectNoScroll(page, 'the Articles tab');

  const [single] = await Promise.all([
    page.waitForEvent('download'), panel.getByRole('article', { name: published }).getByRole('button', { name: 'Download as Markdown' }).click(),
  ]);
  expect(await text(single)).toContain(`![The map](${BASE}${imageUrl})`);

  const [zip] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Export as Markdown (ZIP)' }).click()]);
  expect(zip.suggestedFilename()).toMatch(/^dispatch-all-articles-\d{4}-\d{2}-\d{2}\.zip$/);
  const names = await zipNames(zip);
  expect(names).toContain(`${releaseDate}-e2e-export-published-${RUN}.md`);
  expect(names).not.toContain(`${today}-e2e-export-draft-${RUN}.md`);
  await context.close();
});
