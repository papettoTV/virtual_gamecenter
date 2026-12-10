import { test, expect } from '../../../../ci/ui-fixtures.mjs';

test.describe('JS無効の初期HTML', () => {
  test.use({ javaScriptEnabled: false });
  for (const width of [390, 1280]) {
    test(`トップの本文と紹介リンクが見える ${width}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 844 });
      const response = await page.goto('/');
      expect(response.status()).toBe(200);
      await expect(page.locator('#home-initial h1')).toHaveText('PULBASE（パルベース）');
      await expect(page.getByText('PULBASEは、ライブ観戦から始まるオンラインゲームセンターです。')).toBeVisible();
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://pulbase.com/');
      for (const path of ['/about', '/guide', '/games/buzz-barrier', '/games/dot-wave', '/games/deep-sea-salvage']) {
        const link = page.locator(`#home-initial a[href="${path}"]`);
        await expect(link).toBeVisible();
        await link.click();
        expect(new URL(page.url()).pathname).toBe(path);
        await expect(page.locator('h1')).toBeVisible();
        await page.goto('/');
      }
      await expect(page.locator('#home-initial h1')).toBeVisible();
      // A Chromium capture failure must not prevent the HTML and navigation assertions.
      let screenshot;
      try {
        screenshot = await page.screenshot();
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('(Page.captureScreenshot): Unable to capture screenshot')) throw error;
        info.annotations.push({ type: 'screenshot-unavailable', description: `Chromium could not capture initial HTML at width ${width}.` });
        return;
      }
      await info.attach(`initial-html-${width}`, { body: screenshot, contentType: 'image/png' });
    });
  }
});

test('React起動後は初期本文が重複せず既存のトップが表示される', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.showcase-description > p')).toHaveCount(3);
  await expect(page.locator('#home-initial')).toHaveCount(0);
});

test('未知パスはGETとHEADで404、起動クエリはリダイレクトせず200', async ({ request }) => {
  for (const method of ['get', 'head']) {
    const missing = await request[method]('/seo-review-missing');
    expect(missing.status()).toBe(404);
    expect(missing.headers()['x-robots-tag']).toContain('noindex');
    const play = await request[method]('/?game=buzz-barrier', { maxRedirects: 0 });
    expect(play.status()).toBe(200);
    expect(play.headers()['x-robots-tag']).toContain('noindex');
  }
});
