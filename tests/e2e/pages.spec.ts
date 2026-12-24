import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { ADMIN_STATE, E2E_ADMIN, WIDTHS, expect, hasHorizontalScroll, test } from './fixtures';

// Both entries load cleanly, sign-in works through the UI, controls have accessible names, and axe finds no
// WCAG 2.2 AA violations (TEST-6, A11Y-1, A11Y-3, A11Y-5). Console errors and CSP violations fail every test.

async function expectNoAxeViolations(page: Page, label: string) {
  // Measure the settled page: a dialog fading in is semi-transparent, which axe would report as low contrast.
  await page.waitForFunction(() => document.getAnimations()
    .every((animation) => animation.playState !== 'running' || animation.effect?.getTiming().iterations === Infinity));
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const summary = results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`);
  expect(summary, `axe violations on ${label}`).toEqual([]);
}

test.describe('public page', () => {
  test('loads, links AGT Support, and passes axe', async ({ page }) => {
    await page.goto('/');
    // The front page is the article List (#60), its heading for screen readers only.
    await expect(page.getByRole('heading', { level: 1, name: 'Articles' })).toBeAttached();
    await expect(page).toHaveTitle('AGT Dispatch');
    await expect(page.getByRole('button', { name: 'Open settings' })).toBeVisible();
    const support = page.getByRole('link', { name: 'Contact AGT Support' });
    await expect(support).toHaveAttribute('href', 'https://www.nms-agt.com/support');
    await expect(support).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(page.getByRole('table', { name: 'Articles' })).toBeVisible();
    await expectNoAxeViolations(page, '/');
  });

  test('passes axe with the settings dialog open, and changes the language', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Open settings' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expectNoAxeViolations(page, 'the settings dialog');
    await page.getByLabel('Locale').selectOption('de');
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('table', { name: 'Artikel' })).toBeVisible();
  });

  // #35: the AGT footer, as the AGT Event Calendar's, with Support on site.supportUrl and the Atom feed last.
  test('the footer has the AGT links, the copyright line and the Atom feed', async ({ page }) => {
    await page.goto('/');
    const footer = page.getByRole('contentinfo');
    const links = footer.getByRole('navigation', { name: 'Footer links' }).getByRole('link');
    await expect(links).toHaveText([
      'Home', 'About', 'Team', 'Contribute', 'Galactic Archives', 'Engage', 'AGT NAVI', 'Terms', 'Support', 'Copyright', 'Atom feed',
    ], { ignoreCase: true });
    const expected = [
      'https://www.nms-agt.com', 'https://www.nms-agt.com/about-the-agt', 'https://www.nms-agt.com/team',
      'https://www.nms-agt.com/contribute', 'https://www.nms-agt.com/agt-galactic-archives', 'https://www.nms-agt.com/engage',
      'https://www.nms-agt.com/agt-navi', 'https://www.nms-agt.com/terms', 'https://www.nms-agt.com/support',
      'https://www.nms-agt.com/terms/copyright',
    ];
    for (const [index, href] of expected.entries()) {
      await expect(links.nth(index)).toHaveAttribute('href', href);
      await expect(links.nth(index)).toHaveAttribute('target', '_blank');
      await expect(links.nth(index)).toHaveAttribute('rel', 'noopener noreferrer');
    }
    await expect(links.last()).toHaveAttribute('href', '/api/articles.atom');
    await expect(footer).toContainText(`© ${new Date().getFullYear()} Alliance of Galactic Travellers`, { ignoreCase: true });
    await expectNoAxeViolations(page, 'the footer');
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      expect(await hasHorizontalScroll(page), `horizontal scroll at ${width}px`).toBe(false);
    }
  });

  // #37: the header's brand is the home link, from every view, by mouse and by keyboard.
  test('the header brand takes the reader home from every view', async ({ page }) => {
    // Home is the List without search words (#60).
    const searchBox = page.getByRole('searchbox', { name: 'Search articles' });
    const home = async () => {
      await expect(page).toHaveURL(/\/$/);
      await expect(searchBox).toHaveValue('');
      await expect(page.locator('.toolbar-count')).toHaveText(/^Articles: \d+$/);
    };
    const brand = page.getByRole('banner').getByRole('link', { name: /Alliance of Galactic Travellers.*home page$/ });
    // A search with words (#55: `?page=search` without filters is the front page itself) and the sign-in page; each
    // has loaded before going home is checked, so a page still loading cannot pass for one without it.
    const views = [
      { path: '/?page=search&q=brand', loaded: page.locator('.toolbar-count').filter({ hasText: /^Articles: \d+$/ }) },
      { path: '/?page=login', loaded: page.getByRole('heading', { level: 1, name: 'Sign in' }) },
    ];
    for (const { path, loaded } of views) {
      await page.goto(path);
      await expect(loaded).toBeVisible();
      await expect(brand).toHaveAttribute('href', '/');
      await brand.click();
      await home();
    }
    await page.goto('/?page=search&q=brand');
    await expect(views[0].loaded).toBeVisible();
    await brand.focus();
    await page.keyboard.press('Enter');
    await home();
    await expectNoAxeViolations(page, '/ after the brand link');
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      await expect(brand).toBeVisible();
      expect(await hasHorizontalScroll(page), `horizontal scroll at ${width}px`).toBe(false);
    }
  });
});

test.describe('admin dashboard', () => {
  test('signs in and out through the UI', async ({ page }) => {
    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expectNoAxeViolations(page, 'the sign-in screen');
    await page.getByLabel('Username').fill(E2E_ADMIN.username);
    await page.getByLabel('Password').fill('not the password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toContainText('The username or password is incorrect.');
    await page.getByLabel('Password').fill(E2E_ADMIN.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  });

  test.describe('signed in', () => {
    test.use({ storageState: ADMIN_STATE });

    test('every tab loads, names its controls and passes axe', async ({ page }) => {
      await page.goto('/admin');
      const tabs = page.getByRole('tab');
      await expect(tabs.first()).toBeVisible();
      await expect(tabs).toHaveText(['Articles', 'Images', 'Civilizations', 'Members', 'Discord', 'Settings', /Server log/, 'Audit log', 'Backup & restore', 'Account']);
      const count = await tabs.count();
      for (let index = 0; index < count; index += 1) {
        const tab = tabs.nth(index);
        const name = (await tab.textContent())?.trim() ?? '';
        await tab.click();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByRole('tabpanel')).toBeVisible();
        await page.waitForLoadState('networkidle');
        await expectNoAxeViolations(page, `the ${name} tab`);
      }
    });

    test('the site title and the support link follow the dashboard settings', async ({ page }) => {
      const headers = { 'x-agt-request': '1' };
      const set = (values: Record<string, unknown>) => page.request.put('/api/admin/settings', { headers, data: { values } });
      expect((await set({ 'site.title': 'Galactic News', 'site.supportUrl': 'https://support.example.org/' })).status()).toBe(200);
      try {
        await page.goto('/');
        await expect(page).toHaveTitle('Galactic News');
        await expect(page.getByRole('link', { name: 'Contact AGT Support' })).toHaveAttribute('href', 'https://support.example.org/');
        await expect(page.getByRole('contentinfo').getByRole('link', { name: 'Support', exact: true })).toHaveAttribute('href', 'https://support.example.org/');
      } finally {
        expect((await set({ 'site.title': null, 'site.supportUrl': null })).status()).toBe(200);
      }
    });
  });
});
