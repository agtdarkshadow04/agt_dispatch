import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { ADMIN_STATE, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';

// Inline buttons (#34): a Reporter inserts buttons of each style through the write page's Insert button dialog, in
// plain and in visual mode, the visual editor keeps their titles through a switch and back, and the published article
// shows them as links styled as buttons, a paragraph of them as a centred row. The dialog and the article are checked
// with axe (WCAG 2.2 AA), at every UI-12 width and at 300 px with 2× text (TEST-6).

const CSRF = { 'x-agt-request': '1' };
const PASSWORD = 'buttons e2e password 1';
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

const reporter = `buttons.reporter.${RUN}`;
const editor = `buttons.editor.${RUN}`;

test.beforeAll(async ({ browser }) => {
  await createMember(browser, reporter, `Buttons Reporter ${RUN}`, 'Reporter');
  await createMember(browser, editor, `Buttons Editor ${RUN}`, 'Editor');
});

async function insertButton(page: Page, text: string, url: string, style: 'Primary' | 'Secondary' | 'Subtle') {
  await page.getByRole('button', { name: 'Insert button' }).click();
  const dialog = page.getByRole('dialog', { name: 'Insert button' });
  await expect(dialog.getByLabel('Button text')).toBeFocused();
  await dialog.getByLabel('Button text').fill(text);
  await dialog.getByLabel('Button address').fill(url);
  await dialog.getByRole('radio', { name: style }).check();
  await dialog.getByRole('button', { name: 'Insert button' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: 'Button inserted into the text.' })).toBeVisible();
}

test('a Reporter inserts buttons in both modes, and the published article shows them as a centred row', async ({ page, playwright, pageProblems }) => {
  await signInAs(page.request, reporter);
  const title = `E2E buttons ${RUN}`;
  await page.goto('/?page=write');
  await page.getByLabel('Title').fill(title);
  const body = page.getByRole('textbox', { name: 'Text' });
  await body.fill('Join us on the next expedition.\n\n');
  await body.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(element.value.length, element.value.length));

  // The dialog: focus on the text, the browser's checks (FE-6) with the URL rule every link follows, Escape.
  const insert = page.getByRole('button', { name: 'Insert button' });
  await insert.click();
  const dialog = page.getByRole('dialog', { name: 'Insert button' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Button text')).toBeFocused();
  await expect(dialog.getByRole('radio', { name: 'Primary' })).toBeChecked();
  await expect(dialog.getByText('Put buttons in a paragraph of their own, with a blank line before and after, to show them centred.')).toBeVisible();
  await expect(dialog.locator('.button-preview .button-primary')).toHaveText('Button text');
  await expectNoAxeViolations(page, 'the Insert button dialog');
  await expectNoScroll(page, 'the Insert button dialog');
  await dialog.getByRole('button', { name: 'Insert button' }).click();
  await expect(dialog.getByText('Button text is required.')).toBeVisible();
  await expect(dialog.getByText('Button address is required.')).toBeVisible();
  await dialog.getByLabel('Button text').fill('Sign up');
  await dialog.getByLabel('Button address').fill('javascript:alert(1)');
  await dialog.getByRole('button', { name: 'Insert button' }).click();
  await expect(dialog.getByText('Button address has an invalid format.')).toBeVisible();
  // The preview follows the text and the style.
  await dialog.getByRole('radio', { name: 'Subtle' }).check();
  await expect(dialog.locator('.button-preview .markdown-button-subtle')).toHaveText('Sign up');
  await expectNoAxeViolations(page, 'the Insert button dialog with errors');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(insert).toBeFocused();
  await expect(body).toHaveValue('Join us on the next expedition.\n\n');

  // Plain mode: each button at the caret.
  await body.focus();
  await body.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(element.value.length, element.value.length));
  await insertButton(page, 'Sign [up]', 'https://example.org/join', 'Primary');
  await expect(body).toBeFocused();
  await page.keyboard.type(' ');
  await insertButton(page, 'Read the rules', 'https://example.org/Rules_(2026)', 'Secondary');
  await page.keyboard.type(' ');
  await insertButton(page, 'Maybe later', 'https://example.org/later', 'Subtle');
  await expect(body).toHaveValue('Join us on the next expedition.\n\n'
    + '[Sign \\[up\\]](https://example.org/join "button:primary") '
    + '[Read the rules](<https://example.org/Rules_(2026)> "button:secondary") '
    + '[Maybe later](https://example.org/later "button:subtle")');

  // Visual mode shows them as links, keeps their titles, and takes a button at its caret.
  await page.getByRole('button', { name: 'Visual' }).click();
  const visual = page.locator('.rich-editor-content[contenteditable="true"]');
  await expect(visual.getByRole('link', { name: 'Read the rules' })).toBeVisible();
  await visual.getByText('Join us on the next expedition.').click();
  await page.keyboard.press('End');
  await insertButton(page, 'Visual button', 'https://example.org/visual', 'Secondary');
  await expect(visual.getByRole('link', { name: 'Visual button' })).toBeVisible();
  await page.getByRole('button', { name: 'Plain Markdown' }).click();
  const text = await body.inputValue();
  expect(text).toContain('[Visual button](https://example.org/visual "button:secondary")');
  expect(text).toContain('"button:primary"');
  // The visual editor writes the same address with escaped parentheses instead of angle brackets: the same link.
  expect(text).toMatch(/\[Read the rules\]\((<https:\/\/example\.org\/Rules_\(2026\)>|https:\/\/example\.org\/Rules_\\\(2026\\\)) "button:secondary"\)/);
  expect(text).toContain('[Maybe later](https://example.org/later "button:subtle")');
  expect(text.indexOf('Visual button')).toBeLessThan(text.indexOf('Read the rules'));

  // The live preview renders them as the article will.
  await page.getByRole('button', { name: 'Show preview' }).click();
  await expect(page.locator('.write-preview p.markdown-button-row').getByRole('link')).toHaveCount(3);

  await page.getByRole('button', { name: 'Submit for review' }).click();
  await expect(page).toHaveURL(/\?page=my-articles$/);

  // An Editor approves it at level 0, through the API: the review pages have their own tests.
  const editorRequest = await playwright.request.newContext({ baseURL: test.info().project.use.baseURL });
  await signInAs(editorRequest, editor);
  const queue = await (await editorRequest.get('/api/member/articles?scope=queue')).json() as { items: { id: string; title: string; version: number; category: { id: string }; releaseDate: string }[] };
  const article = queue.items.find((item) => item.title === title)!;
  const approved = await editorRequest.post(`/api/member/articles/${article.id}/approve`, {
    headers: CSRF, data: { version: article.version, securityLevel: 0, releaseDate: article.releaseDate, categoryId: article.category.id, civilizationId: null, announce: false },
  });
  expect(approved.status(), await approved.text()).toBe(200);
  await editorRequest.dispose();

  // A visitor reads it: links styled as buttons, in a new tab with noopener noreferrer, the row centred.
  await page.request.post('/api/member/logout', { headers: CSRF });
  await page.goto(`/?article=${article.id}`);
  const markdown = page.locator('.markdown-body');
  const primary = markdown.getByRole('link', { name: 'Sign [up]' });
  await expect(primary).toHaveAttribute('href', 'https://example.org/join');
  await expect(primary).toHaveAttribute('target', '_blank');
  await expect(primary).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(primary).toHaveClass(/button-primary/);
  await expect(primary).not.toHaveAttribute('title', /.*/);
  await expect(markdown.getByRole('link', { name: 'Read the rules' })).toHaveClass(/button-secondary/);
  await expect(markdown.getByRole('link', { name: 'Maybe later' })).toHaveClass(/markdown-button-subtle/);
  // "Visual button" shares a paragraph with the sentence, so only the row of three is centred.
  await expect(markdown.locator('p.markdown-button-row').getByRole('link')).toHaveCount(3);
  await expect(markdown.getByRole('link', { name: 'Visual button' })).toHaveClass(/button-secondary/);
  expect(await markdown.locator('p.markdown-button-row').evaluate((element) => getComputedStyle(element).justifyContent)).toBe('center');

  // Keyboard: the buttons are reached with Tab, with a visible focus indicator.
  await markdown.getByRole('link', { name: 'Visual button' }).focus();
  await page.keyboard.press('Tab');
  await expect(primary).toBeFocused();
  expect(await primary.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe('none');

  await expectNoAxeViolations(page, 'an article with buttons');
  await expectNoScroll(page, 'an article with buttons');

  // 300 px with 2× text: the row wraps, the page does not scroll sideways (UI-12, A11Y-6).
  await page.evaluate(() => window.localStorage.setItem('agt_dispatch_settings', JSON.stringify({ fontScale: '2x', locale: 'en', timeZone: 'Auto' })));
  await page.setViewportSize({ width: 300, height: 900 });
  await page.reload();
  await expect(primary).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).not.toBe('16px');
  expect(await hasHorizontalScroll(page), 'an article with buttons at 300px with 2× text').toBe(false);
  expect(pageProblems).toEqual([]);
});
