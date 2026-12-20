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

// The article list (#55) is a table: a row is found by its checkbox, and while it is the only one selected its actions
// are in the toolbar and its details under it.
const checkbox = (page: Page, title: string) => page.getByRole('checkbox', { name: `Select ${title}` });
const row = (page: Page, title: string) => page.locator('tr').filter({ has: checkbox(page, title) });
const scopes = (page: Page) => page.getByRole('group', { name: 'Articles to show' });
async function select(page: Page, title: string) {
  await checkbox(page, title).check();
  return page.locator('.selection-actions');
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
    await expect(scopes(page)).toHaveCount(0);

    await page.goto('/?page=review');
    await expect(page.getByRole('heading', { level: 1, name: 'Moderation' })).toBeVisible();
    await expect(page.getByText('Sign in as an Editor or Chief Editor to moderate articles.')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await signInAs(page, 'writing.reader');
    await page.goto('/?page=write');
    await expect(page.getByText('Your role cannot write articles. Ask the administrator if you should be a Reporter.')).toBeVisible();
    await expect(scopes(page)).toHaveCount(0);
    await expect(page.getByRole('banner').getByRole('link', { name: 'Write an article' })).toHaveCount(0);
    await expect(page.getByRole('banner').getByRole('button', { name: /^Moderation/ })).toHaveCount(0);
    await page.goto('/?page=review');
    await expect(page.getByText('You do not have permission to do this.')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expectNoAxeViolations(page, 'the writing pages for a Reader');
  });

  test('a Reporter writes with a preview and a saved draft, an Editor sends it back, and approves it once revised', async ({ page }) => {
    await signInAs(page, 'writing.reporter');
    await page.goto('/');
    const header = page.getByRole('banner');
    // A Reporter writes but does not moderate (#55).
    await expect(header.getByRole('button', { name: /^Moderation/ })).toHaveCount(0);
    await header.getByRole('link', { name: 'Write an article' }).click();
    await expect(page).toHaveURL(/\?page=write$/);
    await expect(header.getByRole('link', { name: 'Write an article' })).toHaveAttribute('aria-current', 'page');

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
    // The Reporter offers levels up to their own only, in the Article details dialog.
    await page.getByRole('button', { name: 'Article details' }).click();
    const details = page.getByRole('dialog', { name: 'Article details' });
    await expect(details.getByLabel('Suggested security level').locator('option')).toHaveCount(3);
    await details.getByRole('button', { name: 'Done' }).click();
    await expect(details).toBeHidden();
    await expectNoAxeViolations(page, 'the write page');
    await expectNoScroll(page, 'the write page');

    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible();
    await expect(page).toHaveURL(/\?page=write&id=[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Edit article' })).toBeVisible();
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(page).toHaveURL(/\?page=my-articles$/);
    await expect(row(page, 'E2E expedition report').locator('.article-badges').getByText('Submitted', { exact: true })).toBeVisible();
    await expectNoAxeViolations(page, 'My articles');
    await expectNoScroll(page, 'My articles');

    // The Editor asks for changes, with a note the dialog requires.
    await signInAs(page, 'writing.editor');
    await page.goto('/');
    // The header's Moderation button counts what waits, and opens the dialog at the review queue (#55).
    await page.getByRole('banner').getByRole('button', { name: /^Moderation \(\d+\)$/ }).click();
    const moderation = page.getByRole('dialog', { name: 'Moderation' });
    await expect(moderation.getByRole('tab', { name: /^Review \(\d+\)$/ })).toHaveAttribute('aria-selected', 'true');
    await expect(moderation.getByRole('tab', { name: /^Review/ })).toBeFocused();
    await expect(moderation.getByRole('tab')).toHaveCount(1);
    await expect(page).toHaveURL(/\/$/);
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
    await expect(scopes(page).getByRole('link', { name: 'My articles (1)' })).toBeVisible();
    await expect(row(page, 'E2E expedition report').locator('.article-badges').getByText('Changes requested', { exact: true })).toBeVisible();
    const returned = await select(page, 'E2E expedition report');
    await expect(page.locator('.details-row')).toContainText('Note from Writing Editor: Please add the planet name.');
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
    await (await select(page, 'E2E trade route')).getByRole('link', { name: 'Propose an edit' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Propose an edit' })).toBeVisible();
    await expect(page.getByText('Your edit goes to the Editors for review.')).toBeVisible();
    await page.getByRole('textbox', { name: 'Text' }).fill('The route runs through four systems.');
    await page.getByRole('button', { name: 'Submit the edit' }).click();
    await expect(page).toHaveURL(/\?page=my-articles$/);
    await expect(row(page, 'E2E trade route').getByText('Edit waiting for review')).toBeVisible();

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
    await (await select(page, 'E2E retired outpost')).getByRole('button', { name: 'Request deletion' }).click();
    const request = page.getByRole('alertdialog', { name: 'Request deletion' });
    await request.getByLabel('Reason (optional)').fill('Out of date.');
    await request.getByRole('button', { name: 'Request deletion' }).click();
    await expect(row(page, 'E2E retired outpost').locator('.article-badges').getByText('Deletion requested', { exact: true })).toBeVisible();

    await signInAs(page, 'writing.chief');
    await page.goto('/');
    await page.getByRole('banner').getByRole('button', { name: /^Moderation \(\d+\)$/ }).click();
    const moderation = page.getByRole('dialog', { name: 'Moderation' });
    await expect(moderation.getByRole('tab')).toHaveText([/^Review/, /^Deletion requests/, 'Categories']);
    // The tabs follow the ARIA pattern: the arrow keys move and select (#55).
    await page.keyboard.press('ArrowRight');
    const deletionsTab = moderation.getByRole('tab', { name: /^Deletion requests \(\d+\)$/ });
    await expect(deletionsTab).toBeFocused();
    await expect(deletionsTab).toHaveAttribute('aria-selected', 'true');
    const requested = card(page, 'E2E retired outpost');
    await expect(requested).toContainText('Deletion requested by Writing Reporter: Out of date.');
    await expectNoAxeViolations(page, 'the deletion requests');
    await expectNoScroll(page, 'the deletion requests');
    await requested.getByRole('button', { name: 'Delete as requested' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Delete as requested' });
    await expect(confirm).toContainText('can be restored for 30 days');
    await confirm.getByRole('button', { name: 'Delete as requested' }).click();
    await expect(requested).toHaveCount(0);

    await page.keyboard.press('Escape');
    await expect(moderation).toHaveCount(0);
    await scopes(page).getByRole('link', { name: 'Deleted articles' }).click();
    await expect(row(page, 'E2E retired outpost').locator('.article-badges').getByText('Deleted', { exact: true })).toBeVisible();
    await expectNoAxeViolations(page, 'the deleted articles');
    await expectNoScroll(page, 'the deleted articles');
    await (await select(page, 'E2E retired outpost')).getByRole('button', { name: 'Restore' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Article restored.' })).toBeVisible();
    // The list remembers the scope chosen last (#55): `/` opens Deleted again, and Published shows the article.
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Deleted articles' })).toBeVisible();
    await scopes(page).getByRole('link', { name: 'Published' }).click();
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

    // The block-type select: opens from the keyboard, offers three heading levels, closes with Escape, focus returns.
    const blockType = page.getByRole('combobox', { name: 'Block type' });
    const stylesBefore = await page.locator('style').count();
    await blockType.focus();
    await page.keyboard.press('Enter');
    const listbox = page.getByRole('listbox');
    await expect(listbox).toBeVisible();
    // While it is open: the <style> elements it added, which it removes again on close.
    const added = await page.locator('style').evaluateAll((elements, before) => elements.slice(before).map((element) => element.textContent ?? ''), stylesBefore);
    // Headings 1–3 by name (#48), stored as ##–#### (the article title is the page's only heading 1).
    for (const name of ['Heading 1', 'Heading 2', 'Heading 3']) await expect(listbox.getByRole('option', { name })).toHaveCount(1);
    await expect(listbox.getByRole('option', { name: 'Heading 4' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(listbox).toBeHidden();
    await expect(blockType).toBeFocused();
    // The one exception (AGENTS.md, Deviations): opening the select makes Radix add two <style> elements, its scroll
    // lock and the rule that hides the list's scroll bar, which the CSP blocks. Chrome reports each one twice, as the
    // violation event and as its own console line. Any other blocked style, or anything else, fails the test.
    expect(added).toHaveLength(2);
    expect(added.some((text) => text.includes('body[data-scroll-locked]'))).toBe(true);
    expect(added.some((text) => text.startsWith('[data-radix-select-viewport]{scrollbar-width:none;'))).toBe(true);
    const violation = 'console: CSP violation: style-src-elem inline';
    const chromeLine = 'console: Applying inline style violates the following Content Security Policy directive \'style-src \'self\'\'.';
    expect(pageProblems.filter((problem) => problem !== violation && !problem.startsWith(chromeLine))).toEqual([]);
    expect(pageProblems.filter((problem) => problem === violation)).toHaveLength(added.length);
    expect(pageProblems.filter((problem) => problem.startsWith(chromeLine))).toHaveLength(added.length);
    const allowed = pageProblems.length;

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

    expect(pageProblems.length, pageProblems.join('\n')).toBe(allowed);
    pageProblems.length = 0;
  });
  test('Write an article starts a new article after a draft was saved, not the saved one', async ({ page }) => {
    await signInAs(page, 'writing.reporter');
    await page.goto('/?page=write');
    await page.getByLabel('Title').fill('E2E first draft');
    await page.getByRole('textbox', { name: 'Text' }).fill('The first draft.');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page).toHaveURL(/\?page=write&id=[0-9a-f-]{36}$/);
    const firstId = new URL(page.url()).searchParams.get('id')!;

    const writeLink = page.getByRole('banner').getByRole('link', { name: 'Write an article' });
    await expect(writeLink).not.toHaveAttribute('aria-current', 'page');
    await writeLink.click();
    await expect(page).toHaveURL(/\?page=write$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Write an article' })).toBeVisible();
    await expect(page.getByLabel('Title')).toHaveValue('');
    await page.getByLabel('Title').fill('E2E second draft');
    await page.getByRole('textbox', { name: 'Text' }).fill('The second draft.');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page).toHaveURL(/\?page=write&id=[0-9a-f-]{36}$/);
    expect(new URL(page.url()).searchParams.get('id')).not.toBe(firstId);

    const first = await (await page.request.get(`/api/member/articles/${firstId}`)).json() as { title: string };
    expect(first.title).toBe('E2E first draft');
  });

  test('a first save that ends after the member left the write page does not bring them back', async ({ page }) => {
    await signInAs(page, 'writing.reporter');
    // Hold each first save (POST) until the member has moved on: the server has no slow mode to ask for.
    const releases: (() => void)[] = [];
    await page.route('**/api/member/articles', async (route) => {
      if (route.request().method() === 'POST') await new Promise<void>((resolve) => releases.push(resolve));
      await route.continue();
    });
    const created = () => page.waitForResponse((response) => response.request().method() === 'POST'
      && response.url().endsWith('/api/member/articles') && response.status() === 201);

    // Left for the article list during the save.
    await page.goto('/?page=write');
    await page.getByLabel('Title').fill('E2E left behind');
    await page.getByRole('textbox', { name: 'Text' }).fill('Saved after the member left.');
    let posted = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/api/member/articles'));
    await page.getByRole('button', { name: 'Save draft' }).click();
    await posted;
    // The write page has no list links since #55: the header's logo leads back to the article list.
    await page.getByRole('banner').getByRole('link', { name: /home page$/ }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('#list-heading')).toBeVisible();
    let done = created();
    releases.shift()!();
    await done;
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('#list-heading')).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\?page=write$/);

    // A new article started during the save.
    await page.getByLabel('Title').fill('E2E replaced form');
    await page.getByRole('textbox', { name: 'Text' }).fill('Saved after Write an article.');
    posted = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/api/member/articles'));
    await page.getByRole('button', { name: 'Save draft' }).click();
    await posted;
    await page.getByRole('banner').getByRole('link', { name: 'Write an article' }).click();
    await expect(page.getByLabel('Title')).toHaveValue('');
    done = created();
    releases.shift()!();
    await done;
    await expect(page).toHaveURL(/\?page=write$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Write an article' })).toBeVisible();
    await expect(page.getByLabel('Title')).toHaveValue('');
    await page.unroute('**/api/member/articles');
  });

  test('text typed during a save is saved too, and Submit waits for the save in flight', async ({ page }) => {
    await signInAs(page, 'writing.reporter');
    await page.goto('/?page=write');
    await page.getByLabel('Title').fill('E2E slow save');
    const body = page.getByRole('textbox', { name: 'Text' });
    await body.fill('The first sentence.');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page).toHaveURL(/\?page=write&id=[0-9a-f-]{36}$/);
    const id = new URL(page.url()).searchParams.get('id')!;

    // Hold the next save until the author has typed more and clicked Submit: the server has no slow mode to ask for.
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let firstPut = true;
    await page.route(`**/api/member/articles/${id}`, async (route) => {
      if (route.request().method() === 'PUT' && firstPut) {
        firstPut = false;
        await held;
      }
      await route.continue();
    });
    await body.fill('The first sentence. The second sentence.');
    const saving = page.waitForRequest((request) => request.method() === 'PUT' && request.url().endsWith(id));
    await page.getByRole('button', { name: 'Save draft' }).click();
    await saving;
    await body.fill('The first sentence. The second sentence. Typed during the save.');
    await page.getByRole('button', { name: 'Submit for review' }).click();
    release();
    await expect(page).toHaveURL(/\?page=my-articles$/);
    await expect(page.getByRole('status').filter({ hasText: 'Article submitted for review.' })).toBeVisible();

    const saved = await (await page.request.get(`/api/member/articles/${id}`)).json() as { body: string; status: string };
    expect(saved).toMatchObject({ status: 'submitted', body: 'The first sentence. The second sentence. Typed during the save.' });
  });

  test('saving a draft from the form keeps its cover image', async ({ page }) => {
    // The form has no cover controls yet (#9, part 2): a save must still send the stored cover back, or it is removed.
    await signInAs(page, 'writing.reporter');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const uploaded = await page.request.post('/api/member/uploads', {
      headers: CSRF, multipart: { file: { name: 'cover.png', mimeType: 'image/png', buffer: png } },
    });
    expect(uploaded.status(), await uploaded.text()).toBe(201);
    const upload = await uploaded.json() as { id: string };
    const categories = await (await page.request.get('/api/categories')).json() as { items: { id: string }[] };
    const created = await page.request.post('/api/member/articles', {
      headers: CSRF,
      data: {
        title: 'E2E cover kept', summary: '', body: 'Text.', releaseDate: new Date().toISOString().slice(0, 10), location: '',
        categoryId: categories.items[0].id, civilizationId: null, suggestedLevel: 0, coverUploadId: upload.id, coverUrl: '', coverAlt: 'A test cover',
      },
    });
    expect(created.status(), await created.text()).toBe(201);
    const { article } = await created.json() as { article: { id: string } };

    await page.goto(`/?page=write&id=${article.id}`);
    await page.getByLabel('Title').fill('E2E cover kept, renamed');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible();
    const saved = await (await page.request.get(`/api/member/articles/${article.id}`)).json() as Record<string, unknown>;
    expect(saved).toMatchObject({ title: 'E2E cover kept, renamed', coverUploadId: upload.id, coverAlt: 'A test cover' });
  });

  test('opening a text in the visual editor does not rewrite it', async ({ page }) => {
    await signInAs(page, 'writing.reporter');
    await page.goto('/?page=write');
    await page.getByLabel('Title').fill('E2E normalized list');
    // Markdown MDXEditor would write differently (`*em*`, `**strong**`, `1.`) once it has read it.
    const markdown = '_First_ and __second__ items:\n\n1) first item\n2) second item';
    await page.getByRole('textbox', { name: 'Text' }).fill(markdown);
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page).toHaveURL(/\?page=write&id=[0-9a-f-]{36}$/);
    const id = new URL(page.url()).searchParams.get('id')!;

    await page.reload();
    await page.getByRole('button', { name: 'Visual' }).click();
    await expect(page.locator('.rich-editor-content[contenteditable="true"]')).toContainText('second item');
    await page.getByRole('button', { name: 'Plain Markdown' }).click();
    await expect(page.getByRole('textbox', { name: 'Text' })).toHaveValue(markdown);
    // Nothing to save: Save draft sends the text as it was, and the server has it unchanged.
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible();
    const saved = await (await page.request.get(`/api/member/articles/${id}`)).json() as { body: string };
    expect(saved.body).toBe(markdown);
  });
});
