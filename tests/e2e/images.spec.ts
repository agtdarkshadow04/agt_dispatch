import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { ADMIN_STATE, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';

// Images (#9, docs/PLAN.md §5.2, spec §7.4, SEC-9): a Reporter inserts an image into the text and uploads a cover
// through the write page's dialog, the published article shows the cover, the member manages their images on My images
// (UPL-5), and the Admin's Images tab lists, deletes and cleans up (UPL-4). Every page and dialog is checked with axe
// (WCAG 2.2 AA) and at every UI-12 width (TEST-6).

const CSRF = { 'x-agt-request': '1' };
const PASSWORD = 'images e2e password 1';
const RUN = Date.now().toString(36);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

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

const reporter = `images.reporter.${RUN}`;
const editor = `images.editor.${RUN}`;

test.beforeAll(async ({ browser }) => {
  await createMember(browser, reporter, `Images Reporter ${RUN}`, 'Reporter');
  await createMember(browser, editor, `Images Editor ${RUN}`, 'Editor');
});

test('a Reporter inserts an image and uploads a cover, and the published article shows them', async ({ page, playwright }) => {
  await signInAs(page.request, reporter);
  const title = `E2E images ${RUN}`;
  await page.goto('/?page=write');
  await page.getByLabel('Title').fill(title);
  const body = page.getByRole('textbox', { name: 'Text' });
  await body.fill('Before the image.\nAfter the image.');
  // The caret at the line break: the image goes in as a paragraph of its own.
  await body.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(17, 17));

  const insert = page.getByRole('button', { name: 'Insert image' });
  await insert.click();
  const dialog = page.getByRole('dialog', { name: 'Insert image' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Image file')).toBeFocused();
  await expectNoAxeViolations(page, 'the Insert image dialog');
  // The browser checks the file first (FE-6): an SVG never leaves it.
  await dialog.getByLabel('Image file').setInputFiles({ name: 'drawing.svg', mimeType: 'image/svg+xml', buffer: SVG });
  await dialog.getByRole('button', { name: 'Insert image' }).click();
  await expect(dialog.getByText('Choose a PNG, JPEG, WebP or GIF image.')).toBeVisible();
  await expect(dialog.getByText('Image description is required.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(insert).toBeFocused();

  await insert.click();
  await dialog.getByLabel('Image file').setInputFiles({ name: 'map.png', mimeType: 'image/png', buffer: PNG });
  await dialog.getByLabel('Image description').fill('A [map] of Euclid');
  await dialog.getByRole('button', { name: 'Insert image' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: 'Image inserted into the text.' })).toBeVisible();
  await expect(body).toBeFocused();
  const text = await body.inputValue();
  expect(text).toMatch(/^Before the image\.\n\n!\[A \\\[map\\\] of Euclid\]\(\/uploads\/[0-9a-f-]{36}\.png\)\n\nAfter the image\.$/);

  await page.getByRole('button', { name: 'Show preview' }).click();
  await expect(page.locator('.write-preview').getByRole('img', { name: 'A [map] of Euclid' })).toBeVisible();

  // The cover is in the editor bar's Cover image dialog; its upload dialog opens over it, and Escape closes only that.
  const coverButton = page.getByRole('button', { name: 'Cover image', exact: true });
  await coverButton.click();
  const coverPanel = page.getByRole('dialog', { name: 'Cover image' });
  await expect(coverPanel).toBeVisible();
  await coverPanel.getByRole('button', { name: 'Upload a cover image' }).click();
  const coverDialog = page.getByRole('dialog', { name: 'Upload a cover image' });
  await expect(coverDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(coverDialog).toBeHidden();
  await expect(coverPanel).toBeVisible();
  await expect(coverPanel.getByRole('button', { name: 'Upload a cover image' })).toBeFocused();
  await coverPanel.getByRole('button', { name: 'Upload a cover image' }).click();
  await coverDialog.getByLabel('Image file').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: PNG });
  await coverDialog.getByLabel('Image description').fill('The Euclid hub at dawn');
  await coverDialog.getByRole('button', { name: 'Upload a cover image' }).click();
  await expect(coverDialog).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: 'Cover image uploaded.' })).toBeVisible();
  await expect(coverPanel.locator('.write-cover').getByRole('img', { name: 'The Euclid hub at dawn' })).toBeVisible();
  await expect(coverPanel.getByLabel('Cover image address')).toHaveCount(0);
  await expectNoAxeViolations(page, 'the Cover image dialog with a cover');
  await coverPanel.getByRole('button', { name: 'Done' }).click();
  await expect(coverPanel).toBeHidden();
  await expect(coverButton).toBeFocused();
  await expect(page.locator('.write-details-summary')).toContainText('Cover image set');
  await expectNoAxeViolations(page, 'the write page with a cover');
  await expectNoScroll(page, 'the write page with a cover');

  await page.getByRole('button', { name: 'Submit for review' }).click();
  await expect(page).toHaveURL(/\?page=search&author=me$/);

  // An Editor approves it at level 0, through the API: the review pages have their own tests.
  const editorRequest = await playwright.request.newContext({ baseURL: test.info().project.use.baseURL });
  await signInAs(editorRequest, editor);
  const queue = await (await editorRequest.get('/api/member/articles?scope=queue')).json() as { items: { id: string; title: string; version: number; categoryId?: string; category: { id: string }; releaseDate: string }[] };
  const article = queue.items.find((item) => item.title === title)!;
  const approved = await editorRequest.post(`/api/member/articles/${article.id}/approve`, {
    headers: CSRF, data: { version: article.version, securityLevel: 0, releaseDate: article.releaseDate, categoryId: article.category.id, civilizationId: null, announce: false },
  });
  expect(approved.status(), await approved.text()).toBe(200);
  await editorRequest.dispose();

  // A visitor reads it: the cover above the text, the image in it.
  await page.request.post('/api/member/logout', { headers: CSRF });
  await page.goto(`/?article=${article.id}`);
  const cover = page.locator('.article-cover').getByRole('img', { name: 'The Euclid hub at dawn' });
  await expect(cover).toBeVisible();
  expect(await cover.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  await expect(page.locator('.markdown-body').getByRole('img', { name: 'A [map] of Euclid' })).toBeVisible();
  await expectNoAxeViolations(page, 'an article with a cover');
  await expectNoScroll(page, 'an article with a cover');
});

test('My images lists the member\'s uploads, filters unused ones and deletes one after asking', async ({ page }) => {
  await signInAs(page.request, reporter);
  const uploaded = await page.request.post('/api/member/uploads', { headers: CSRF, multipart: { file: { name: 'spare.png', mimeType: 'image/png', buffer: PNG } } });
  expect(uploaded.status(), await uploaded.text()).toBe(201);
  const spare = await uploaded.json() as { id: string };

  await page.goto('/');
  await page.getByRole('button', { name: /^Your account:/ }).click();
  await page.getByRole('dialog').getByRole('link', { name: 'My images' }).click();
  await expect(page).toHaveURL(/\?page=images$/);
  await expect(page.getByRole('heading', { level: 1, name: 'My images' })).toBeFocused();
  const list = page.getByRole('list', { name: 'My images' });
  await expect(list.getByRole('listitem').filter({ has: page.locator(`img[src="/uploads/${spare.id}.png"]`) })).toContainText('Unused: deleted after');
  await expect(list).toContainText('Used in:');
  await expectNoAxeViolations(page, 'My images');
  await expectNoScroll(page, 'My images');

  await page.getByLabel('Unused only').check();
  await expect(list.getByText('Used in:')).toHaveCount(0);
  const item = list.getByRole('listitem').filter({ has: page.locator(`img[src="/uploads/${spare.id}.png"]`) });
  await item.getByRole('button', { name: /^Delete/ }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete the image' });
  await expect(confirm).toContainText('Delete this image for good?');
  await expectNoAxeViolations(page, 'the delete confirmation');
  await confirm.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Image deleted.' })).toBeVisible();
  await expect(item).toHaveCount(0);
  expect((await page.request.get(`/uploads/${spare.id}.png`)).status()).toBe(404);
});

test('the image dialog keeps focus while the draft autosaves, and Escape does not cancel an upload in progress', async ({ page }) => {
  await signInAs(page.request, reporter);
  await page.goto('/?page=write');
  await page.getByLabel('Title').fill(`E2E image dialog ${RUN}`);
  await page.getByRole('textbox', { name: 'Text' }).fill('Autosaved while the dialog is open.');
  await page.getByRole('button', { name: 'Insert image' }).click();
  const dialog = page.getByRole('dialog', { name: 'Insert image' });
  const description = dialog.getByLabel('Image description');
  await description.click();
  await description.pressSequentially('A quiet');
  // The autosave re-renders the write page: the member's place in the dialog stays where it was.
  await expect(page.getByText('Draft saved.')).toBeVisible();
  await expect(description).toBeFocused();
  await description.pressSequentially(' harbour');
  await expect(description).toHaveValue('A quiet harbour');

  // Hold the upload: the server has no slow mode to ask for.
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/member/uploads', async (route) => {
    await held;
    await route.continue();
  });
  await dialog.getByLabel('Image file').setInputFiles({ name: 'harbour.png', mimeType: 'image/png', buffer: PNG });
  await dialog.getByRole('button', { name: 'Insert image' }).click();
  await expect(dialog.getByText('Uploading the image…')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  release();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('textbox', { name: 'Text' })).toHaveValue(/!\[A quiet harbour\]\(\/uploads\/[0-9a-f-]+\.png\)/);
});

test('the Admin\'s Images tab shows the summary, previews from …/file, deletes and removes unused images', async ({ browser, page }) => {
  await signInAs(page.request, reporter);
  const unused = await (await page.request.post('/api/member/uploads', { headers: CSRF, multipart: { file: { name: 'left.png', mimeType: 'image/png', buffer: PNG } } })).json() as { id: string };

  const adminContext = await browser.newContext({ storageState: ADMIN_STATE });
  const admin = await adminContext.newPage();
  await admin.goto('/admin.html');
  await admin.getByRole('tab', { name: 'Images' }).click();
  await expect(admin.getByText(/^Images: \d+/)).toBeVisible();
  const item = admin.getByRole('listitem').filter({ has: admin.locator(`img[src="/api/admin/images/${unused.id}/file"]`) });
  await expect(item).toContainText(`Uploaded by ${reporter}`);
  expect(await item.locator('img').first().evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  // A use links to the public page.
  const used = admin.getByRole('listitem').filter({ hasText: `E2E images ${RUN}` }).first();
  await expect(used.getByRole('link', { name: `E2E images ${RUN}` })).toHaveAttribute('href', /^\/\?article=/);
  await expectNoAxeViolations(admin, 'the Images tab');
  await expectNoScroll(admin, 'the Images tab');

  await used.getByRole('button', { name: /^Delete/ }).click();
  await expect(admin.getByRole('alertdialog')).toContainText('Uses of this image: 1.');
  await admin.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();

  await admin.getByRole('button', { name: 'Remove unused images' }).click();
  const confirm = admin.getByRole('alertdialog', { name: 'Remove unused images' });
  await expect(confirm).toContainText('including images uploaded in the last 24 hours');
  await expectNoAxeViolations(admin, 'the clean-up confirmation');
  await confirm.getByRole('button', { name: 'Remove unused images' }).click();
  await expect(admin.getByRole('status').filter({ hasText: /^Images removed: \d+/ })).toBeVisible();
  await expect(item).toHaveCount(0);
  await expect(admin.getByText(/Unused: 0 /)).toBeVisible();
  await adminContext.close();
});

test('switching Unused only while more images load never mixes the old page into the new list', async ({ browser, page }) => {
  const pager = `images.pager.${RUN}`;
  await createMember(browser, pager, `Images Pager ${RUN}`, 'Reporter');
  await signInAs(page.request, pager);
  const upload = async (name: string) => {
    const response = await page.request.post('/api/member/uploads', { headers: CSRF, multipart: { file: { name, mimeType: 'image/png', buffer: PNG } } });
    expect(response.status(), await response.text()).toBe(201);
    return await response.json() as { id: string; url: string };
  };
  // The oldest image is used by a draft, so it is the only one on the full list's second page (25 a page).
  const used = await upload('used.png');
  const categories = await (await page.request.get('/api/categories')).json() as { items: { id: string }[] };
  const draft = await page.request.post('/api/member/articles', { headers: CSRF, data: {
    title: `E2E pager ${RUN}`, body: `![Used](${used.url})`, releaseDate: new Date().toISOString().slice(0, 10), categoryId: categories.items[0]!.id,
  } });
  expect(draft.status(), await draft.text()).toBe(201);
  for (let index = 0; index < 25; index += 1) await upload(`spare-${index}.png`);

  await page.goto('/?page=images');
  const list = page.getByRole('list', { name: 'My images' });
  await expect(list.locator(':scope > li')).toHaveCount(25);
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let heldDone: Promise<unknown> = Promise.resolve();
  await page.route('**/api/member/images?*', async (route) => {
    if (!new URL(route.request().url()).searchParams.has('cursor')) return route.continue();
    heldDone = held.then(() => route.continue()).catch(() => {});
    return heldDone;
  });
  await page.getByRole('button', { name: 'Show more' }).click();
  await page.getByLabel('Unused only').check();
  await expect(list.locator(':scope > li')).toHaveCount(25);
  release();
  // The held page (the used image) arrives after the switch and is dropped; give the page a moment to (not) show it.
  await heldDone;
  await page.waitForTimeout(250);
  await expect(list.locator(':scope > li')).toHaveCount(25);
  await expect(list.getByText('Used in:')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Show more' })).toHaveCount(0);
});
