import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { ADMIN_STATE, E2E_DIRECTORY_PORT, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';

// The Admin's Civilizations tab (#11, plan §5.3, spec §10.10) against the fake directory that playwright.config.ts
// starts, which serves tests/fixtures/civilizations/civilizations.csv: 22 entries, 3 of them in the 44-entry seed. The
// list may also hold entries Chief Editors added by hand (articles.spec.ts), so the counts start from what it has. The
// sync stays (it never changes what is offered); the entries this test selects are cleared again at the end.

const CSRF = { 'x-agt-request': '1' };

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

test('the Civilizations tab: sync, search, select and clear, mark seen, and a failed sync', async ({ browser, playwright }) => {
  const adminContext = await browser.newContext({ storageState: ADMIN_STATE });
  const page = await adminContext.newPage();
  const directory = await playwright.request.newContext({ baseURL: `http://127.0.0.1:${E2E_DIRECTORY_PORT}` });
  const list = page.getByRole('region', { name: 'Entries' });
  const sync = page.getByRole('region', { name: 'Civilizations' });
  const search = list.getByRole('searchbox', { name: 'Search names' });
  const show = list.getByLabel('Show');

  const before = await (await page.request.get('/api/admin/civilizations')).json() as { items: { selected: boolean }[] };
  const total = before.items.length;
  const selected = before.items.filter((item) => item.selected).length;
  const synced = total + 19;
  const counts = (picked: number, fresh: number, unlisted: number, all = synced) => `${all} entries · ${picked} selected · ${fresh} new · ${unlisted} no longer listed`;

  try {
    await page.goto('/admin');
    await page.getByRole('tab', { name: 'Civilizations' }).click();
    await expect(page.getByRole('heading', { name: 'Civilizations', level: 2 })).toBeVisible();
    await expect(sync.getByText('The list has not been synced yet.')).toBeVisible();
    await expect(sync.getByText(`http://127.0.0.1:${E2E_DIRECTORY_PORT}/civilizations.csv`)).toBeVisible();
    await expect(sync.getByText('Synced only when you choose Sync now.', { exact: false })).toBeVisible();
    await expect(list.getByText(counts(selected, 0, 0, total))).toBeVisible();
    await expect(list.getByRole('button', { name: 'Mark all as seen' })).toBeDisabled();
    await expectNoAxeViolations(page, 'the Civilizations tab');

    // Sync now: 19 new entries arrive unselected and New; the 41 seed entries the cut lacks are marked, still selected.
    // The list read after the sync is held until a checkbox change has settled: it is dropped, and read again.
    let releaseList!: () => void;
    const listHeld = new Promise<void>((resolve) => { releaseList = resolve; });
    let listRequested!: () => void;
    const listRequest = new Promise<void>((resolve) => { listRequested = resolve; });
    await page.route('**/api/admin/civilizations', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      listRequested();
      await listHeld;
      await route.continue();
    }, { times: 1 });
    await sync.getByRole('button', { name: 'Sync now' }).click();
    await expect(sync.getByRole('status')).toHaveText('Synced: the directory has 22 entries; 19 added, 41 no longer listed.');
    await listRequest;
    const portal = list.getByRole('checkbox', { name: 'Portal Insurance', exact: true });
    await portal.uncheck();
    await expect(list.getByRole('status')).toHaveText('Portal Insurance is no longer offered in the article form.');
    releaseList();
    await expect(list.getByText(counts(selected - 1, 19, 41))).toBeVisible();
    await portal.check();
    await expect(list.getByText(counts(selected, 19, 41))).toBeVisible();
    await expect(sync.getByText('(19 added, 41 no longer listed)')).toBeVisible();

    await show.selectOption({ label: 'New' });
    await expect(list.getByText(`Showing 19 of ${synced}.`)).toBeVisible();
    await show.selectOption({ label: 'All entries' });
    await search.fill('FÜLKWINN');
    await expect(list.getByText(`Showing 1 of ${synced}.`)).toBeVisible();
    await search.fill('Zen');
    const zen = list.getByRole('listitem').filter({ hasText: /^Zen/ });
    await expect(zen.getByText('New', { exact: true })).toBeVisible();
    const zenBox = list.getByRole('checkbox', { name: 'Zen', exact: true });
    await expect(zenBox).not.toBeChecked();

    // One entry at a time: offered, then no longer; either clears its New mark. A list read while the change is still
    // on its way (here Refresh, answered before the held request reaches the server) does not undo the tick.
    let releaseSelection!: () => void;
    const held = new Promise<void>((resolve) => { releaseSelection = resolve; });
    await page.route('**/api/admin/civilizations/selection', async (route) => { await held; await route.continue(); });
    await zenBox.check();
    const refreshed = page.waitForResponse((response) => response.url().endsWith('/api/admin/civilizations') && response.request().method() === 'GET');
    await sync.getByRole('button', { name: 'Refresh' }).click();
    await refreshed;
    await expect(zenBox).toBeChecked();
    releaseSelection();
    await expect(list.getByRole('status')).toHaveText('Zen is now offered in the article form.');
    await page.unroute('**/api/admin/civilizations/selection');
    await expect(zen.getByText('New', { exact: true })).toHaveCount(0);
    await expect(list.getByText(counts(selected + 1, 18, 41))).toBeVisible();
    await zenBox.uncheck();
    await expect(list.getByRole('status')).toHaveText('Zen is no longer offered in the article form.');
    await expect(list.getByText(counts(selected, 18, 41))).toBeVisible();

    // Everything a search shows, after a confirmation.
    await search.fill('galactic');
    await show.selectOption({ label: 'New' });
    await expect(list.getByText(`Showing 3 of ${synced}.`)).toBeVisible();
    await list.getByRole('button', { name: 'Select all shown (3)' }).click();
    const offer = page.getByRole('alertdialog', { name: 'Offer these civilizations?' });
    await expect(offer).toBeVisible();
    await expectNoAxeViolations(page, 'the select confirmation');
    await offer.getByRole('button', { name: 'Offer them' }).click();
    await expect(list.getByRole('status')).toHaveText('3 entries are now offered in the article form.');
    await expect(list.getByText('No entry matches.')).toBeVisible();
    await expect(list.getByText(counts(selected + 3, 15, 41))).toBeVisible();

    // Clearing asks first; Escape cancels and puts focus back.
    await show.selectOption({ label: 'Selected' });
    const clear = list.getByRole('button', { name: /^Clear all shown \(\d+\)$/ });
    await clear.click();
    const stop = page.getByRole('alertdialog', { name: 'Stop offering these civilizations?' });
    await expect(stop.getByText('Articles keep their civilization.', { exact: false })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(stop).toHaveCount(0);
    await expect(clear).toBeFocused();
    await expect(list.getByText(counts(selected + 3, 15, 41))).toBeVisible();

    // The article form offers the selected entries.
    const offered = await (await page.request.get('/api/admin/civilizations')).json() as { items: { name: string; selected: boolean }[] };
    expect(offered.items.filter((item) => item.selected).map((item) => item.name)).toContain('Fülkwinn Galactic Republic');

    await search.fill('');
    await show.selectOption({ label: 'All entries' });
    await list.getByRole('button', { name: 'Mark all as seen' }).click();
    await expect(list.getByRole('status')).toHaveText('15 entries are no longer marked New.');
    await expect(list.getByText(counts(selected + 3, 0, 41))).toBeVisible();
    await expect(list.getByRole('button', { name: 'Mark all as seen' })).toBeDisabled();
    await expectNoScroll(page, 'the Civilizations tab');

    // A failed sync changes nothing and says why, on the tab and in its status.
    expect((await directory.post('/fail')).status()).toBe(204);
    await sync.getByRole('button', { name: 'Sync now' }).click();
    await expect(sync.getByRole('alert')).toHaveText('The sync failed: the directory answered HTTP 500. Nothing was changed.');
    await expect(sync.getByText('The last sync failed: the directory answered HTTP 500. Nothing was changed.')).toBeVisible();
    await expect(list.getByText(counts(selected + 3, 0, 41))).toBeVisible();
    await expectNoAxeViolations(page, 'the Civilizations tab after a failed sync');
  } finally {
    await directory.post('/recover');
    await directory.dispose();
    // Leave the article form as it was: no synced entry offered.
    const after = await (await page.request.get('/api/admin/civilizations')).json() as { items: { id: string; source: string; selected: boolean }[] };
    const ids = after.items.filter((item) => item.source === 'sync' && item.selected).map((item) => item.id);
    if (ids.length > 0) {
      expect((await page.request.post('/api/admin/civilizations/selection', { headers: CSRF, data: { ids, selected: false } })).status()).toBe(200);
    }
    await adminContext.close();
  }
});
