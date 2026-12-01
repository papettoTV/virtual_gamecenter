import { test, expect } from '../../../../ci/ui-fixtures.mjs';

const paths = ['/about', '/guide', '/games/buzz-barrier', '/games/dot-wave', '/games/deep-sea-salvage'];
for (const width of [390, 1280]) {
  for (const path of paths) {
    test(`public guide ${path} at ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 844 });
      const response = await page.goto(path);
      expect(response.status()).toBe(200);
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `https://pulbase.com${path}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      for (const link of await page.locator('a').all()) {
        await link.scrollIntoViewIfNeeded();
        await expect(link).toBeVisible();
        await link.click({ trial: true });
        const href = await link.getAttribute('href');
        if (href.startsWith('#')) await expect(page.locator(href)).toHaveCount(1);
      }
      for (const target of ['/legal/terms', '/legal/privacy']) {
        const legal = await page.request.get(target, { maxRedirects: 0 });
        expect(legal.status()).toBe(200);
      }
      if (path.startsWith('/games/')) {
        const id = path.split('/').at(-1);
        await expect(page.getByRole('link', { name: 'このゲームで遊ぶ', exact: true })).toHaveAttribute('href', `/?game=${id}`);
        await expect(page.getByRole('link', { name: '観戦状況を見る' })).toHaveAttribute('href', `/#showcase-${id}`);
        await expect(page.locator('figcaption')).toContainText('参考プレイ画面');
        await expect(page.locator('.guide-game-reading small')).toHaveText(/^v\S+/);
      }
      await page.evaluate(() => scrollTo(0, 0));
      await testInfo.attach('public-guide', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
    });
  }
}
