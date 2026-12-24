import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { ADMIN_STATE, E2E_PORT, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';

// Markdown import (#33): a Reporter picks Markdown files or a folder on My articles; the browser reads them and shows a
// preview (what each becomes, what was changed or left out, likely duplicates); Import creates one draft per file
// through the ordinary create route, whose image check refuses another member's upload. The dialog is checked with axe
// (WCAG 2.2 AA) and at every UI-12 width (TEST-6).

const CSRF = { 'x-agt-request': '1' };
const PASSWORD = 'import e2e password 1';
const RUN = Date.now().toString(36);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const BASE = `http://127.0.0.1:${E2E_PORT}`;
const today = new Date().toISOString().slice(0, 10);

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

async function createMember(browser: Browser, username: string, displayName: string, role: string, securityLevel = 1) {
  const context = await browser.newContext({ storageState: ADMIN_STATE });
  const response = await context.request.post('/api/admin/members', {
    headers: CSRF, data: { username, displayName, role, securityLevel, password: PASSWORD },
  });
  expect(response.status(), await response.text()).toBe(201);
  await context.close();
}

async function signInAs(request: APIRequestContext, username: string) {
  await request.post('/api/member/logout', { headers: CSRF });
  const response = await request.post('/api/member/login', { headers: CSRF, data: { username, password: PASSWORD } });
  expect(response.status(), await response.text()).toBe(200);
}

async function upload(request: APIRequestContext): Promise<string> {
  const response = await request.post('/api/member/uploads', { headers: CSRF, multipart: { file: { name: 'map.png', mimeType: 'image/png', buffer: PNG } } });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json() as { url: string }).url;
}

const importer = `import.reporter.${RUN}`;
const other = `import.other.${RUN}`;
const existing = `E2E import existing ${RUN}`;
let category = '';
let ownImage = '';
let othersImage = '';

test.beforeAll(async ({ browser, playwright }) => {
  await createMember(browser, importer, `Import Reporter ${RUN}`, 'Reporter');
  await createMember(browser, other, `Import Other ${RUN}`, 'Reporter');
  const request = await playwright.request.newContext({ baseURL: BASE });
  await signInAs(request, other);
  othersImage = await upload(request);
  await signInAs(request, importer);
  ownImage = await upload(request);
  const categories = await (await request.get('/api/categories')).json() as { items: { id: string; name: string; active: boolean }[] };
  const active = categories.items.filter((item) => item.active);
  category = active[active.length - 1].name;
  const created = await request.post('/api/member/articles', {
    headers: CSRF, data: { title: existing, body: 'Already here.', releaseDate: today, categoryId: active[0].id },
  });
  expect(created.status(), await created.text()).toBe(201);
  await request.dispose();
});

const file = (name: string, text: string) => ({ name, mimeType: 'text/markdown', buffer: Buffer.from(text) });

test('a Reporter previews and imports Markdown files as drafts', async ({ page }) => {
  await signInAs(page.request, importer);
  await page.goto('/?page=my-articles');
  const open = page.getByRole('button', { name: 'Import Markdown files' });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Import Markdown files' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Markdown files')).toBeFocused();

  const good = `E2E import survey ${RUN}`;
  await dialog.getByLabel('Markdown files').setInputFiles([
    file('survey.md', [
      '---', `title: ${good}`, `releaseDate: ${today}`, `category: ${category.toUpperCase()}`, 'level: 4', 'author: Someone Else', '---', '',
      `![The map](${BASE}${ownImage})`, '',
    ].join('\n')),
    file('again.md', `---\ntitle: ${existing.toLowerCase()}\nreleaseDate: ${today}\n---\nA second copy.`),
    file('borrowed.md', `---\ntitle: E2E import borrowed ${RUN}\nreleaseDate: ${today}\n---\n![Not mine](${othersImage})`),
    file('notes.txt', 'Not Markdown.'),
  ]);
  const preview = dialog.getByRole('list', { name: 'Files to import' });
  const card = (name: string) => preview.locator(':scope > li').filter({ hasText: name });
  await expect(preview.locator(':scope > li')).toHaveCount(4);
  await expect(card('survey.md')).toContainText('Becomes a draft');
  await expect(card('survey.md')).toContainText(good);
  await expect(card('survey.md')).toContainText(category);
  await expect(card('survey.md')).toContainText('Level 4 is above your own: level 1 is used.');
  await expect(card('survey.md')).toContainText('Not imported: author.');
  await expect(card('again.md')).toContainText(`Looks like “${existing}”, an article you can already see.`);
  await expect(card('notes.txt')).toContainText('Not a Markdown file (.md).');
  await expect(card('notes.txt')).toContainText('Not imported');
  await expectNoAxeViolations(page, 'the import preview');
  await expectNoScroll(page, 'the import preview');

  await dialog.getByRole('button', { name: 'Import as drafts (3)' }).click();
  await expect(dialog.getByRole('status')).toContainText('2 of 4 files were imported as drafts.');
  await expect(card('survey.md')).toContainText('Imported as a draft');
  await expect(card('again.md')).toContainText('Imported as a draft');
  // The server's image check refuses another member's upload, as in the editor.
  await expect(card('borrowed.md')).toContainText('It links to an image another member uploaded');
  await expectNoAxeViolations(page, 'the import results');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  await expect(page.getByText('Imported drafts: 2.')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: `Select ${good}` })).toBeVisible();

  // The draft holds this site's image as an upload path again, at the importer's level.
  const mine = await (await page.request.get('/api/member/articles?scope=mine')).json() as { items: { title: string; body: string; suggestedLevel: number; status: string }[] };
  const imported = mine.items.find((item) => item.title === good);
  expect(imported).toMatchObject({ body: `![The map](${ownImage})\n`, suggestedLevel: 1, status: 'draft' });
  expect(mine.items.filter((item) => item.title.toLowerCase() === existing.toLowerCase())).toHaveLength(2);
});

test('a Reporter imports a whole folder, which skips files that are not Markdown', async ({ page }) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dispatch-import-'));
  try {
    writeFileSync(path.join(dir, 'one.md'), `---\ntitle: E2E import folder one ${RUN}\n---\nOne.`);
    writeFileSync(path.join(dir, 'two.markdown'), `---\ntitle: E2E import folder two ${RUN}\n---\nTwo.`);
    writeFileSync(path.join(dir, '.DS_Store'), 'binary');
    await signInAs(page.request, importer);
    await page.goto('/?page=my-articles');
    await page.getByRole('button', { name: 'Import Markdown files' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import Markdown files' });
    await dialog.getByLabel('Or a whole folder').setInputFiles(dir);
    const preview = dialog.getByRole('list', { name: 'Files to import' });
    await expect(preview.locator(':scope > li')).toHaveCount(2);
    await expect(preview).toContainText('No valid release date: today is used.');
    await dialog.getByRole('button', { name: 'Import as drafts (2)' }).click();
    await expect(dialog.getByRole('status')).toContainText('2 of 2 files were imported as drafts.');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('checkbox', { name: `Select E2E import folder two ${RUN}` })).toBeVisible();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
