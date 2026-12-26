import { test, expect } from '../../../../ci/ui-fixtures.mjs';
import { claimWelcomeAndRefresh } from './welcome-wallet.mjs';

for (const [source, medium, code, codeKey] of [
  ['youtube', 'organic_video', 'bb_v001', 'video_code'],
  ['youtube', 'organic_video', 'bb_v002', 'video_code'],
  ['x', 'organic_social', 'xp_001', 'post_code'],
]) {
  test(`${source}の ${code} は到達・ゲストでの開始を別々に一度計測する`, async ({ page, isMobile }) => {
    await page.route('https://www.googletagmanager.com/gtag/js?*', route => route.fulfill({
      contentType: 'application/javascript', body: '',
    }));
    await page.route(/\/analytics\.js(?:\?|$)/, async route => {
      const response = await route.fetch();
      const script = await response.text();
      expect(script).toContain('&& !isLocal &&');
      await route.fulfill({ response, body: script.replace('&& !isLocal &&', '&&') });
    });
    const events = (name) => page.evaluate(eventName => [...(window.dataLayer ?? [])]
      .filter(command => command[1] === eventName).map(command => command[2]), name);
    const starts = () => events('game_play_start');
    const arrivals = () => events('campaign_landing');
    await page.goto(`/?game=buzz-barrier&utm_source=${source}&utm_medium=${medium}&utm_campaign=buzz_barrier&utm_content=${code}`);
    await expect(page).toHaveURL(/\/cabinets\/[^?]+\?game=buzz-barrier/);
    expect(await arrivals()).toEqual([]);
    await page.getByRole('button', { name: '同意する', exact: true }).click();
    expect(await page.evaluate(() => window.PulbaseAnalytics.getSnapshot().active)).toBe(true);
    expect(await arrivals()).toEqual([{
      game_id: 'buzz-barrier', campaign_source: source, [codeKey]: code,
      page_location: 'http://127.0.0.1:5174/', page_referrer: '', page_title: 'PULBASE',
    }]);
    await expect(page.locator('.platform-credit-badge')).toHaveText(/^\d+$/);
    await claimWelcomeAndRefresh(page);
    expect(await starts()).toEqual([]);
    if (isMobile) await page.getByRole('button', { name: 'ゲーム開始', exact: true }).tap();
    else {
      await expect(page.locator('[data-ready-start-key="Space"]')).toBeVisible();
      await page.keyboard.press('Space');
    }
    const confirm = page.getByRole('dialog', { name: 'ゲームを開始しますか？' });
    await expect(confirm).toBeVisible();
    expect(await starts()).toEqual([]);
    await confirm.getByRole('button', { name: '1クレジットで開始', exact: true }).evaluate(button => {
      button.click();
      button.click();
    });
    await expect.poll(starts).toEqual([{
      game_id: 'buzz-barrier', campaign_source: source, [codeKey]: code,
      page_location: 'http://127.0.0.1:5174/cabinets/live', page_referrer: '', page_title: 'PULBASE',
    }]);
    expect(await arrivals()).toHaveLength(1);
  });
}
