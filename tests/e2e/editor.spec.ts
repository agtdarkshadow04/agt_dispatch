import { deflateSync } from 'node:zlib';
import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test';
import { ADMIN_STATE, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';

// The write page's editor in the AGT Knowledge Base's layout (#48): the Plain / Visual Markdown switch, the Markdown
// guide link, the eye-icon preview toggle with the preview beside the text, images inserted at the caret and shown in
// visual mode, check lists, and headings named 1–3 but stored as ##–####. Checked with axe (WCAG 2.2 AA) and at every
// UI-12 width (TEST-6).

const CSRF = { 'x-agt-request': '1' };
const PASSWORD = 'editor e2e password 1';
const RUN = Date.now().toString(36);
/** A grey PNG of this size: big enough for the visual editor's image toolbar to sit on it, as on a real image. */
function png(width: number, height: number): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const byte of bytes) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.alloc((width + 1) * height, 0x80);
  for (let row = 0; row < height; row += 1) rows[row * (width + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

const PNG = png(240, 120);

/**
 * Puts the caret at the end of a block of the visual editor. Lexical reads the caret from `selectionchange`, which
 * fires after the key press, so the next two frames let it catch up before the next key.
 */
async function caretAtEnd(page: Page, block: Locator) {
  await block.click();
  await page.keyboard.press('End');
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}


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

async function createMember(browser: Browser, username: string) {
  const context = await browser.newContext({ storageState: ADMIN_STATE });
  const response = await context.request.post('/api/admin/members', {
    headers: CSRF, data: { username, displayName: `Editor Test ${RUN}`, role: 'Reporter', securityLevel: 5, password: PASSWORD },
  });
  expect(response.status(), await response.text()).toBe(201);
  await context.close();
}

async function signInAs(request: APIRequestContext, username: string) {
  await request.post('/api/member/logout', { headers: CSRF });
  const response = await request.post('/api/member/login', { headers: CSRF, data: { username, password: PASSWORD } });
  expect(response.status(), await response.text()).toBe(200);
}

const reporter = `editor.reporter.${RUN}`;

test.beforeAll(async ({ browser }) => {
  await createMember(browser, reporter);
});

test('the editor bar: the mode switch, the Markdown guide and the preview beside the text', async ({ page }) => {
  await signInAs(page.request, reporter);
  await page.goto('/?page=write');
  const mode = page.getByRole('group', { name: 'Editor mode' });
  await expect(mode.getByRole('button', { name: 'Plain Markdown' })).toHaveAttribute('aria-pressed', 'true');
  await expect(mode.getByRole('button', { name: 'Visual Markdown' })).toHaveAttribute('aria-pressed', 'false');

  const guide = page.getByRole('link', { name: 'Markdown guide' });
  await expect(guide).toHaveAttribute('href', 'https://www.markdownguide.org/basic-syntax/');
  await expect(guide).toHaveAttribute('target', '_blank');
  await expect(guide).toHaveAttribute('rel', 'noopener noreferrer');

  const text = page.getByRole('textbox', { name: 'Text' });
  await text.fill('## Side by side');
  const toggle = page.getByRole('button', { name: 'Show preview' });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  const hide = page.getByRole('button', { name: 'Hide preview' });
  await expect(hide).toHaveAttribute('aria-pressed', 'true');
  await expect(hide).toBeFocused();
  const preview = page.getByRole('complementary', { name: 'Preview' });
  await expect(preview.getByRole('heading', { level: 2, name: 'Side by side' })).toBeVisible();
  // Beside the text on a wide screen, below it on a narrow one.
  const textBox = (await text.boundingBox())!;
  expect((await preview.boundingBox())!.x).toBeGreaterThanOrEqual(textBox.x + textBox.width);
  await page.setViewportSize({ width: 760, height: 900 });
  expect((await preview.boundingBox())!.y).toBeGreaterThan((await text.boundingBox())!.y);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expectNoAxeViolations(page, 'the editor bar with the preview');
  await expectNoScroll(page, 'the editor bar with the preview');
  await hide.click();
  await expect(preview).toHaveCount(0);
});

test('visual mode: images at the caret, check lists, and headings 1–3 stored as ##–####', async ({ page, pageProblems }) => {
  await signInAs(page.request, reporter);
  await page.goto('/?page=write');
  await page.getByLabel('Title').fill(`E2E editor ${RUN}`);
  await page.getByRole('textbox', { name: 'Text' }).fill('First paragraph.\n\nLast paragraph.');
  await page.getByRole('button', { name: 'Visual Markdown' }).click();
  const editor = page.locator('.rich-editor-content[contenteditable="true"]');
  await expect(editor.getByText('Last paragraph.')).toBeVisible();
  const toolbar = page.locator('.mdxeditor-toolbar');

  // Heading 1 and Heading 3 from the block menu. Radix adds two <style> elements the CSP blocks each time it opens
  // (the deviation in AGENTS.md); the visual editor's own test counts them, so this one only sets them aside.
  const blockType = page.getByRole('combobox', { name: 'Block type' });
  await editor.getByText('First paragraph.').click();
  await blockType.click();
  await page.getByRole('option', { name: 'Heading 1' }).click();
  await editor.getByText('Last paragraph.').click();
  await blockType.click();
  await page.getByRole('option', { name: 'Heading 3' }).click();

  // A check list from the toolbar.
  await caretAtEnd(page, editor.getByText('Last paragraph.'));
  await page.keyboard.press('Enter');
  await toolbar.getByRole('radio', { name: 'Check list' }).click();
  await page.keyboard.type('Pack the scanner');

  // The rich toolbar's Insert image opens Dispatch's dialog, which requires a description, and inserts at the caret
  // (here a new paragraph after the first heading).
  await caretAtEnd(page, editor.getByText('First paragraph.'));
  await page.keyboard.press('Enter');
  await toolbar.getByRole('button', { name: 'Insert image' }).click();
  const dialog = page.getByRole('dialog', { name: 'Insert image' });
  await expect(dialog.getByLabel('Image file')).toBeFocused();
  await dialog.getByLabel('Image file').setInputFiles({ name: 'map.png', mimeType: 'image/png', buffer: PNG });
  await dialog.getByRole('button', { name: 'Insert image' }).click();
  await expect(dialog.getByText('Image description is required.')).toBeVisible();
  await expectNoAxeViolations(page, 'the visual editor\'s image dialog');
  await dialog.getByLabel('Image description').fill('A map of Euclid');
  await dialog.getByRole('button', { name: 'Insert image' }).click();
  await expect(dialog).toBeHidden();
  await expect(editor.getByRole('img', { name: 'A map of Euclid' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Image inserted into the text.' })).toBeVisible();

  // The page's own Insert image goes to the caret too, without leaving visual mode.
  await caretAtEnd(page, editor.getByText('Last paragraph.'));
  await page.keyboard.press('Enter');
  await page.locator('.editor-toolbar-actions').getByRole('button', { name: 'Insert image' }).click();
  const pageDialog = page.getByRole('dialog', { name: 'Insert image' });
  await pageDialog.getByLabel('Image file').setInputFiles({ name: 'route.png', mimeType: 'image/png', buffer: PNG });
  await pageDialog.getByLabel('Image description').fill('The route home');
  await pageDialog.getByRole('button', { name: 'Insert image' }).click();
  await expect(editor.getByRole('img', { name: 'The route home' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Visual Markdown' })).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: 'Plain Markdown' }).click();
  const markdown = await page.getByRole('textbox', { name: 'Text' }).inputValue();
  expect(markdown).toMatch(/^## First paragraph\.\n\n!\[A map of Euclid\]/);
  expect(markdown).toMatch(/\n#### Last paragraph\.\n\n!\[The route home\]/);
  expect(markdown).toMatch(/!\[A map of Euclid\]\(\/uploads\/[0-9a-f-]{36}\.png\)/);
  expect(markdown).toMatch(/!\[The route home\]\(\/uploads\/[0-9a-f-]{36}\.png\)/);
  expect(markdown).toMatch(/\n[-*] \[ \] Pack the scanner/);
  expect(markdown.indexOf('A map of Euclid')).toBeLessThan(markdown.indexOf('Last paragraph.'));
  expect(markdown.indexOf('The route home')).toBeGreaterThan(markdown.indexOf('Last paragraph.'));
  expect(markdown).not.toMatch(/<img|<u>|width=/);
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible();

  const csp = (problem: string) => problem === 'console: CSP violation: style-src-elem inline'
    || problem.startsWith('console: Applying inline style violates the following Content Security Policy directive \'style-src \'self\'\'.');
  expect(pageProblems.filter((problem) => !csp(problem))).toEqual([]);
  pageProblems.length = 0;
});

test('a text with raw HTML images stays plain Markdown: nothing is parsed, loaded or rewritten', async ({ page }) => {
  await signInAs(page.request, reporter);
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  await page.goto('/?page=write');
  await page.getByLabel('Title').fill(`E2E raw HTML ${RUN}`);
  // A self-closing tag parses as JSX, a closed one as HTML (which MDXEditor's image importer reads with innerHTML);
  // an unclosed one is already a parse error. Each must leave the text unsupported, as before #48.
  const bodies = [
    'Before.\n\n<img src="https://x.example/a.png" alt="x" width="10" />',
    'An inline <img src="https://x.example/b.png" alt="x" /> tag.',
    'Before.\n\n<img src="https://x.example/c.png" alt="x" width="10"></img>',
  ];
  for (const body of bodies) {
    const text = page.getByRole('textbox', { name: 'Text' });
    await text.fill(body);
    await page.getByRole('button', { name: 'Visual Markdown' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'The visual editor cannot show part of this text' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Plain Markdown' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.rich-editor-content img')).toHaveCount(0);
    await expect(text).toHaveValue(body);
  }
  expect(requests.filter((url) => url.includes('x.example'))).toEqual([]);
});

test('visual mode edits an image\'s description in place, and stays within the page at every width', async ({ page }) => {
  await signInAs(page.request, reporter);
  await page.goto('/?page=write');
  await page.getByLabel('Title').fill(`E2E editor alt ${RUN}`);
  const upload = await page.request.post('/api/member/uploads', { headers: CSRF, multipart: { file: { name: 'old.png', mimeType: 'image/png', buffer: PNG } } });
  expect(upload.status(), await upload.text()).toBe(201);
  const { url } = await upload.json() as { url: string };
  await page.getByRole('textbox', { name: 'Text' }).fill(`Before.\n\n![Old description](${url})\n\nAfter.`);
  await page.getByRole('button', { name: 'Visual Markdown' }).click();
  const editor = page.locator('.rich-editor-content[contenteditable="true"]');
  const image = editor.getByRole('img', { name: 'Old description' });
  await expect(image).toBeVisible();
  await expectNoAxeViolations(page, 'the visual editor with an image');
  await expectNoScroll(page, 'the visual editor with an image');

  // The image's own toolbar sits over it: Edit image opens Dispatch's dialog with the description only.
  await image.hover();
  await editor.getByRole('button', { name: 'Edit image' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit image' });
  await expect(dialog.getByLabel('Image file')).toHaveCount(0);
  await expect(dialog.getByLabel('Image description')).toBeFocused();
  await dialog.getByLabel('Image description').fill('New description');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(editor.getByRole('img', { name: 'New description' })).toBeVisible();
  await page.getByRole('button', { name: 'Plain Markdown' }).click();
  await expect(page.getByRole('textbox', { name: 'Text' })).toHaveValue(`Before.\n\n![New description](${url})\n\nAfter.`);
});
