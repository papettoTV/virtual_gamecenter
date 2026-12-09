import { randomUUID } from 'node:crypto';
import { test, expect } from '../../../../ci/ui-fixtures.mjs';
import { claimWelcomeAndRefresh } from './welcome-wallet.mjs';

async function enter(page, game) {
  await page.goto('/');
  const decline = page.getByRole('button', { name: '拒否する', exact: true });
  if (await decline.isVisible()) await decline.click();
  await expect(page.locator('.platform-credit-badge')).toHaveText(/^\d+$/);
  if (game === 'dot-wave') {
    if (Number(await page.locator('.platform-credit-badge').textContent()) === 0) await claimWelcomeAndRefresh(page);
  }
  await page.goto(`/cabinets/${randomUUID()}?game=${game}&start=1`);
}

async function dragAcross(page, locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  await page.evaluate(() => getSelection().removeAllRanges());
  await page.mouse.move(box.x + 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 12 });
  await page.mouse.up();
  return page.evaluate(() => getSelection().toString());
}

for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
  test(`DOT WAVE selection and repeated input in normal play ${viewport.width}`, async ({ page, isMobile }, info) => {
    test.setTimeout(60000);
    await page.setViewportSize(viewport);
    await enter(page, 'dot-wave');
    const main = page.locator('main.dot-wave');
    await expect(main).toHaveAttribute('data-phase', 'intro');
    const start = page.getByRole('button', { name: 'START / ゲーム開始', exact: true });
    await start.click();
    const confirmation = page.getByRole('dialog', { name: 'ゲームを開始しますか？', exact: true });
    await expect(confirmation).toBeVisible();
    // Exercise the real authorization dialog; cancelling must not start play.
    await confirmation.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(main).toHaveAttribute('data-phase', 'intro');
    await start.click();
    await confirmation.getByRole('button', { name: '1クレジットで開始', exact: true }).click();
    await expect(main).toHaveAttribute('data-phase', 'playing', { timeout: 12000 });
    const tap = main.locator('.duel-tap');
    await expect(tap).toBeEnabled();
    for (const selector of ['.duel-mode-info', '.duel-inline-score', '.dot-scene-wrap', '.duel-controls']) {
      await expect(main.locator(selector).first()).toHaveCSS('user-select', 'none');
    }
    for (const label of [main.locator('.duel-mode-info'), main.locator('.duel-inline-score')]) {
      expect(await dragAcross(page, label)).toBe('');
    }
    await tap.scrollIntoViewIfNeeded();
    for (let i = 0; i < 6; i++) {
      if (isMobile) await tap.tap();
      else await tap.click();
    }
    // Use actual browser touch input in the phone project, including a hold
    // and a drift outside the button. No synthetic production event hooks.
    if (isMobile) {
      const box = await tap.boundingBox();
      const session = await page.context().newCDPSession(page);
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await page.waitForTimeout(750);
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x, y: Math.max(1, box.y - 12) }] });
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await session.detach();
    } else {
      await tap.hover();
      await page.mouse.down();
      await page.waitForTimeout(750);
      await page.mouse.move(4, 4, { steps: 8 });
      await page.mouse.up();
    }
    expect(await page.evaluate(() => getSelection().toString())).toBe('');
    await expect(tap).toBeEnabled();
    if (isMobile) await tap.tap();
    else await tap.click();
    await page.keyboard.press('f');
    await main.locator('.duel-pause-toggle').click();
    await expect(main).toHaveAttribute('data-phase', 'paused');
    await main.locator('.duel-pause-toggle').click();
    await expect(main).toHaveAttribute('data-phase', 'playing');
    await info.attach('normal-play-after-hold', { body: await page.screenshot(), contentType: 'image/png' });
  });
}

// Keep each real cabinet in one viewport: rotation can replace its runtime and
// must not leave later assertions waiting on a previous game's preparation.
for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
  for (const game of ['buzz-barrier', 'deep-sea-salvage']) {
    test(`shared selection on real ${game} screen ${viewport.width}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await enter(page, game);
      const screen = page.locator(`#game-screen[data-game-id="${game}"]`);
      await expect(page.locator('.platform-credit-badge')).toHaveText(/^\d+$/);
      await expect.poll(() => page.evaluate(async () =>
        (await import('/src/features/sharing/share-service.ts')).liveSharing.getSnapshot()?.phase
      )).toBe('ready');
      await expect(screen).toBeVisible();
      await expect(screen.locator('canvas#game')).toBeVisible();
      await expect(screen).toHaveCSS('user-select', 'none');
      await expect(screen.locator('.game-frame')).toHaveCSS('user-select', 'none');
      await expect(screen.locator('.game-version')).toHaveCSS('-webkit-user-select', 'none');
    });
  }

  for (const expanded of [false, true]) {
    test(`shared editing and copyable text ${viewport.width} expanded=${expanded}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      // The real entry imports game-selection.css. Use an isolated DOM fixture
      // for selection exceptions, outside game-runtime clipping and remounts.
      await page.goto('/');
      await expect(page.locator('.platform-credit-badge')).toHaveText(/^\d+$/);
      const decline = page.getByRole('button', { name: '拒否する', exact: true });
      if (await decline.isVisible()) await decline.click();
      await page.evaluate(expanded => {
        const screen = document.createElement('section');
        screen.id = 'game-screen';
        screen.toggleAttribute('data-mobile-play', expanded);
        screen.style.cssText = 'position:fixed;inset:0;z-index:3000;background:#111526';
        const fixture = document.createElement('div');
        fixture.id = 'selection-fixture';
        fixture.className = 'game-frame';
        // Fit all fields even in landscape, with explicit usable editing boxes.
        fixture.style.cssText = 'position:absolute;inset:16px;display:grid;gap:8px;align-content:start;width:auto;height:auto;min-height:0;margin:0;overflow:auto;aspect-ratio:auto';
        fixture.innerHTML = '<p class="selection-label">Nearby game instructions and score</p><input aria-label="Selection input" value="Editable player name"><textarea aria-label="Selection textarea">Editable share text</textarea><div contenteditable="true" aria-label="Selection editor"><span>Editable caption</span></div><p class="share-url"><span>https://example.invalid/share/copy-me</span></p>';
        for (const field of fixture.children) {
          field.style.cssText = 'display:block;position:static;box-sizing:border-box;min-height:32px;margin:0;padding:4px;font-size:16px';
        }
        screen.append(fixture);
        document.body.append(screen);
      }, expanded);
      const fixture = page.locator('#selection-fixture');
      expect(await dragAcross(page, fixture.locator('.selection-label'))).toBe('');
      for (const selector of ['input', 'textarea', '[contenteditable] span', '.share-url span']) {
        await expect(fixture.locator(selector)).toHaveCSS('user-select', 'text');
        await expect(fixture.locator(selector)).toHaveCSS('-webkit-user-select', 'text');
      }
      for (const selector of ['input', 'textarea']) {
        const field = fixture.locator(selector);
        await expect(field).toBeVisible();
        await expect(field).toBeEditable();
        await field.fill('Select and edit');
        await field.press('ControlOrMeta+A');
        expect(await field.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('Select and edit');
        await page.keyboard.insertText('Updated');
        await expect(field).toHaveValue('Updated');
      }
      const editor = fixture.locator('[contenteditable]');
      await expect(editor).toBeVisible();
      await expect(editor).toBeEditable();
      await editor.fill('Edited caption');
      await expect(editor).toBeFocused();
      await expect(editor).toHaveText('Edited caption');
      await editor.press('ControlOrMeta+A');
      expect(await page.evaluate(() => getSelection().toString())).toBe('Edited caption');
      await page.keyboard.insertText('Updated caption');
      await expect(editor).toHaveText('Updated caption');
      expect(await dragAcross(page, fixture.locator('.share-url span'))).toContain('example.invalid');
      // Share prose also uses the actual share-url copyable container.
      await fixture.locator('.share-url span').evaluate(el => { el.textContent = 'Copy this shared game result'; });
      expect(await dragAcross(page, fixture.locator('.share-url span'))).toContain('shared game');
      await page.locator('#game-screen').evaluate(el => el.remove());
      await page.evaluate(() => {
        const p = document.createElement('p');
        p.id = 'outside-selection'; p.textContent = 'Ordinary page text remains selectable';
        document.body.append(p);
      });
      expect(await dragAcross(page, page.locator('#outside-selection'))).toContain('page text');
    });
  }
}
