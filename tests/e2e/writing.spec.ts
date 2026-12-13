import AxeBuilder from '@axe-core/playwright';
import type { Browser, Page } from '@playwright/test';
import { ADMIN_STATE, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';

// Writing and review (#8, docs/PLAN.md §3, §4, §6): a Reporter writes and submits, an Editor sends it back, approves
// it and decides a proposed edit, a Chief Editor handles a deletion request and restores the article. The visual
// editor runs under the production CSP (the STACK-3/UI-9/A11Y-2 deviation in AGENTS.md). Every page and dialog is
// checked with axe (WCAG 2.2 AA) and at every UI-12 width (TEST-6).

const CSRF = { 'x-agt-request': '1' };
const PASSWORD = 'writing e2e password 1';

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

async function createMember(browser: Browser, username: string, displayName: string, role: string, securityLevel: number) {
  const context = await browser.newContext({ storageState: ADMIN_STATE });
  const response = await context.request.post('/api/admin/members', {
    headers: CSRF, data: { username, displayName, role, securityLevel, password: PASSWORD },
  });
  const text = await response.text();
  // A retried worker runs beforeAll again: a member made by the first run is fine.
  if (response.status() !== 201) expect(text, text).toContain('"field":"username","code":"duplicate"');
  await context.close();
}

/** Signs the page in as a member, ending any other member's session in it first. */
async function signInAs(page: Page, username: string) {
  await page.request.post('/api/member/logout', { headers: CSRF });
  const response = await page.request.post('/api/member/login', { headers: CSRF, data: { username, password: PASSWORD } });
  expect(response.status(), await response.text()).toBe(200);
}

/** Writes and submits an article as the signed-in Reporter, through the form. */
async function writeAndSubmit(page: Page, title: string, body: string) {
  await page.goto('/?page=write');
  await expect(page.getByRole('heading', { level: 1, name: 'Write an article' })).toBeVisible();
  await page.getByLabel('Title').fill(title);
  await page.getByRole('textbox', { name: 'Text' }).fill(body);
  await page.getByRole('button', { name: 'Submit for review' }).click();
  await expect(page).toHaveURL(/\?page=my-articles$/);
  await expect(page.getByRole('status').filter({ hasText: 'Article submitted for review.' })).toBeVisible();
}

function card(page: Page, title: string) {
  return page.getByRole('article', { name: title });
}

test.beforeAll(async ({ browser }) => {
  await createMember(browser, 'writing.reporter', 'Writing Reporter', 'Reporter', 2);
  await createMember(browser, 'writing.editor', 'Writing Editor', 'Editor', 5);
  await createMember(browser, 'writing.chief', 'Writing Chief', 'Chief Editor', 5);
  await createMember(browser, 'writing.reader', 'Writing Reader', 'Reader', 5);
});

test.describe('writing and review', () => {
  test('visitors and Readers get no writing pages', async ({ page }) => {
    await page.goto('/?page=write');
    await expect(page.getByRole('heading', { level: 1, name: 'Writing pages' })).toBeVisible();
    await expect(page.getByText('Sign in as a Reporter, Editor or Chief Editor to write and review articles.')).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Writing' })).toHaveCount(0);

    await signInAs(page, 'writing.reader');
    await page.goto('/?page=review');
    await expect(page.getByText('Your role cannot write articles. Ask the administrator if you should be a Reporter.')).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Writing' })).toHaveCount(0);
    await expectNoAxeViolations(page, 'the writing pages for a Reader');
  });

  test('a Reporter writes with a preview and a saved draft, an Editor sends it back, and approves it once revised', async ({ page }) => {
    await signInAs(page, 'writing.reporter');
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Writing' });
    await expect(nav.getByRole('link', { name: 'Review' })).toHaveCount(0);
    await nav.getByRole('link', { name: 'Write an article' }).click();
    await expect(page).toHaveURL(/\?page=write$/);
    await expect(nav.getByRole('link', { name: 'Write an article' })).toHaveAttribute('aria-current', 'page');

    // The shared rules are checked before anything is sent.
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(page.getByText('Title is required.')).toBeVisible();

    await page.getByLabel('Title').fill('E2E expedition report');
    await page.getByRole('textbox', { name: 'Text' }).fill('## Day one\n\nWe found a **calm** planet.\n\n<script>alert(1)</script>');
    await page.getByRole('button', { name: 'Show preview' }).click();
    const preview = page.getByRole('complementary', { name: 'Preview' });
    await expect(preview.getByRole('heading', { level: 3, name: 'E2E expedition report' })).toBeVisible();
    await expect(preview.getByRole('heading', { level: 2, name: 'Day one' })).toBeVisible();
    await expect(preview).toContainText('<script>alert(1)</script>');
    // The Reporter offers levels up to their own only.
    await expect(page.getByLabel('Suggested security level').locator('option')).toHaveCount(3);
    await expectNoAxeViolations(page, 'the write page');
    await expectNoScroll(page, 'the write page');

    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible();
    await expect(page).toHaveURL(/\?page=write&id=[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Edit article' })).toBeVisible();
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(page).toHaveURL(/\?page=my-articles$/);
    await expect(card(page, 'E2E expedition report').locator('.article-badges').getByText('Submitted', { exact: true })).toBeVisible();
    await expectNoAxeViolations(page, 'My articles');
    await expectNoScroll(page, 'My articles');

    // The Editor asks for changes, with a note the dialog requires.
    await signInAs(page, 'writing.editor');
    await page.goto('/?page=review');
    await expect(page.getByRole('navigation', { name: 'Writing' }).getByRole('link', { name: /^Review \(\d+\)$/ })).toBeVisible();
    const queued = card(page, 'E2E expedition report');
    await expect(queued).toContainText('By Writing Reporter');
    await expectNoAxeViolations(page, 'the review queue');
    await expectNoScroll(page, 'the review queue');
    const requestChanges = queued.getByRole('button', { name: 'Request changes' });
    await requestChanges.click();
    const dialog = page.getByRole('alertdialog', { name: 'Request changes' });
    await expect(dialog).toBeVisible();
    await expectNoAxeViolations(page, 'the request-changes dialog');
    await dialog.getByRole('button', { name: 'Request changes' }).click();
    await expect(dialog.getByText(/required/)).toBeVisible();
    await dialog.getByLabel('Note to the author').fill('Please add the planet name.');
    await dialog.getByRole('button', { name: 'Request changes' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Sent back to the author.' })).toBeVisible();
    await expect(queued).toHaveCount(0);

    // The Reporter sees the note, revises and submits again.
    await signInAs(page, 'writing.reporter');
    await page.goto('/?page=my-articles');
    await expect(page.getByRole('navigation', { name: 'Writing' }).getByRole('link', { name: 'My articles (1)' })).toBeVisible();
    const returned = card(page, 'E2E expedition report');
    await expect(returned.locator('.article-badges').getByText('Changes requested', { exact: true })).toBeVisible();
    await expect(returned).toContainText('Note from Writing Editor: Please add the planet name.');
    await returned.getByRole('link', { name: 'Edit' }).click();
    await expect(page.getByText('Note from Writing Editor:')).toBeVisible();
    await page.getByLabel('Title').fill('E2E expedition to Calypso');
    await page.getByRole('button', { name: 'Submit again' }).click();
    await expect(page).toHaveURL(/\?page=my-articles$/);

    // The Editor approves it, with the final level and the date in the dialog.
    await signInAs(page, 'writing.editor');
    await page.goto('/?page=review');
    await card(page, 'E2E expedition to Calypso').getByRole('button', { name: 'Approve' }).click();
    const approve = page.getByRole('alertdialog', { name: 'Approve' });
    await expect(approve.getByLabel('Security level')).toHaveValue('0');
    await expect(approve.getByLabel('Announce on Discord')).toBeEnabled();
    await approve.getByLabel('Security level').selectOption('1');
    await expect(approve.getByLabel('Announce on Discord')).toBeDisabled();
    await approve.getByLabel('Security level').selectOption('0');
    await expectNoAxeViolations(page, 'the approve dialog');
    await approve.getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Article approved and published.' })).toBeVisible();

    // Published: on the front page for visitors.
    await page.request.post('/api/member/logout', { headers: CSRF });
    await page.goto('/');
    await expect(page.getByRole('table', { name: 'Latest news' }).getByRole('link', { name: 'E2E expedition to Calypso' })).toBeVisible();
  });

  test('a Reporter proposes an edit of their published article, and an Editor accepts it from the diff', async ({ page }) => {
    await signInAs(page, 'writing.reporter');
    await writeAndSubmit(page, 'E2E trade route', 'The route runs through three systems.');
    await signInAs(page, 'writing.editor');
    await page.goto('/?page=review');
    await card(page, 'E2E trade route').getByRole('button', { name: 'Approve' }).click();
    await page.getByRole('alertdialog', { name: 'Approve' }).getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Article approved and published.' })).toBeVisible();

    await signInAs(page, 'writing.reporter');
    await page.goto('/?page=my-articles');
    await card(page, 'E2E trade route').getByRole('link', { name: 'Propose an edit' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Propose an edit' })).toBeVisible();
    await expect(page.getByText('Your edit goes to the Editors for review.')).toBeVisible();
    await page.getByRole('textbox', { name: 'Text' }).fill('The route runs through four systems.');
    await page.getByRole('button', { name: 'Submit the edit' }).click();
    await expect(page).toHaveURL(/\?page=my-articles$/);
    await expect(card(page, 'E2E trade route').getByText('Edit waiting for review')).toBeVisible();

    await signInAs(page, 'writing.editor');
    await page.goto('/?page=review');
    const queued = card(page, 'E2E trade route');
    const diff = queued.locator('.diff-lines');
    await expect(diff.locator('del')).toContainText('three systems');
    await expect(diff.locator('ins')).toContainText('four systems');
    await expectNoAxeViolations(page, 'a proposed edit in the queue');
    await expectNoScroll(page, 'a proposed edit in the queue');
    await queued.getByRole('button', { name: 'Accept the edit' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Edit accepted: the article is updated.' })).toBeVisible();

    await page.goto('/');
    await page.getByRole('link', { name: 'E2E trade route' }).click();
    await expect(page.getByRole('article')).toContainText('The route runs through four systems.');
  });

  test('a deletion request goes to the Chief Editors, who delete the article and restore it', async ({ page }) => {
    await signInAs(page, 'writing.reporter');
    await writeAndSubmit(page, 'E2E retired outpost', 'The outpost closed.');
    await signInAs(page, 'writing.editor');
    await page.goto('/?page=review');
    await card(page, 'E2E retired outpost').getByRole('button', { name: 'Approve' }).click();
    await page.getByRole('alertdialog', { name: 'Approve' }).getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Article approved and published.' })).toBeVisible();

    await signInAs(page, 'writing.reporter');
    await page.goto('/?page=my-articles');
    await card(page, 'E2E retired outpost').getByRole('button', { name: 'Request deletion' }).click();
    const request = page.getByRole('alertdialog', { name: 'Request deletion' });
    await request.getByLabel('Reason (optional)').fill('Out of date.');
    await request.getByRole('button', { name: 'Request deletion' }).click();
    await expect(card(page, 'E2E retired outpost').locator('.article-badges').getByText('Deletion requested', { exact: true })).toBeVisible();

    await signInAs(page, 'writing.chief');
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Writing' });
    await nav.getByRole('link', { name: /^Deletion requests \(\d+\)$/ }).click();
    await expect(page).toHaveURL(/\?page=deletions$/);
    const requested = card(page, 'E2E retired outpost');
    await expect(requested).toContainText('Deletion requested by Writing Reporter: Out of date.');
    await expectNoAxeViolations(page, 'the deletion requests');
    await expectNoScroll(page, 'the deletion requests');
    await requested.getByRole('button', { name: 'Delete as requested' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Delete as requested' });
    await expect(confirm).toContainText('can be restored for 30 days');
    await confirm.getByRole('button', { name: 'Delete as requested' }).click();
    await expect(requested).toHaveCount(0);

    await nav.getByRole('link', { name: 'Deleted articles' }).click();
    const deleted = card(page, 'E2E retired outpost');
    await expect(deleted.locator('.article-badges').getByText('Deleted', { exact: true })).toBeVisible();
    await expectNoAxeViolations(page, 'the deleted articles');
    await expectNoScroll(page, 'the deleted articles');
    await deleted.getByRole('button', { name: 'Restore' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Article restored.' })).toBeVisible();
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'E2E retired outpost' })).toBeVisible();
  });

  test('the visual editor works under the CSP, keeps the text in step, and its popovers return focus', async ({ page, pageProblems }) => {
    await signInAs(page, 'writing.reporter');
    const response = await page.goto('/?page=write');
    expect(response?.headers()['content-security-policy']).toContain("style-src 'self'");
    await page.getByLabel('Title').fill('E2E visual article');
    await page.getByRole('button', { name: 'Visual' }).click();
    await expect(page.getByRole('button', { name: 'Visual' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.mdxeditor.dark-theme')).toHaveCount(1);
    const editor = page.locator('.rich-editor-content[contenteditable="true"]');
    await expect(editor).toHaveAccessibleName('Text');
    await editor.click();
    await page.keyboard.type('Notes from the visual editor.');
    await expectNoAxeViolations(page, 'the visual editor');
    await expectNoScroll(page, 'the visual editor');
    expect(pageProblems).toEqual([]);

    // The block-type select: opens from the keyboard, offers headings 2–4 only, closes with Escape, focus returns.
    const blockType = page.getByRole('combobox', { name: 'Block type' });
    await blockType.focus();
    await page.keyboard.press('Enter');
    const listbox = page.getByRole('listbox');
    await expect(listbox).toBeVisible();
    await expect(listbox.getByRole('option', { name: 'Heading 2' })).toHaveCount(1);
    await expect(listbox.getByRole('option', { name: 'Heading 1' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(listbox).toBeHidden();
    await expect(blockType).toBeFocused();

    // The link dialog opens and closes with Escape.
    await editor.click();
    await page.getByRole('button', { name: 'Create link' }).click();
    await expect(page.locator('.mdxeditor-popup-container input').first()).toBeVisible();
    await page.keyboard.press('Escape');

    // What the visual editor wrote is the Markdown the plain mode shows and the server saves.
    await page.getByRole('button', { name: 'Plain Markdown' }).click();
    await expect(page.getByRole('textbox', { name: 'Text' })).toHaveValue(/Notes from the visual editor\./);
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible();

    // The one exception (AGENTS.md, Deviations): the Radix select's scroll-lock <style> element, which the CSP blocks.
    // Chrome reports it twice: as the violation event and as its own console message.
    const radixStyle = (problem: string) => problem === 'console: CSP violation: style-src-elem inline'
      || problem.startsWith('console: Applying inline style violates the following Content Security Policy directive \'style-src \'self\'\'.');
    expect(pageProblems.filter((problem) => !radixStyle(problem))).toEqual([]);
    pageProblems.length = 0;
  });
});
