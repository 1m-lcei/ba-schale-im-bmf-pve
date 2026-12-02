import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { once } from 'node:events';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer } from 'vite';
import { loadAchievementDefinitions } from '../tools/achievements';
import { PRESETS } from '../src/presets';
import { storedAchievementRecord } from './achievement-storage';
import { encodeAchievements } from '../src/achievement-storage';
import type { Board } from '../src/model';
import { renderedText } from './rendered-text';

declare global {
  interface Window {
    solverCalls: { op: string; opened?: number[] }[];
    solverResets: number;
    ps18Sample: Board;
    oldSolverResult: Promise<{ value?: { cell: number | null; valid: boolean }; error?: string }>;
    adviceRequests: {
      state: { opened: number[] };
      resolve: (result: { cell: number | null; valid: boolean }) => void;
    }[];
  }
}

const project = resolve(fileURLToPath(new URL('..', import.meta.url)));
const vite = resolve(project, 'node_modules/vite/bin/vite.js');
const screenshots = resolve(project, 'artifacts/browser-tool');
const base = 'http://127.0.0.1:5187';
const ACHIEVEMENTS = loadAchievementDefinitions('build');

test('achievement labels preserve HTML characters before and after unlocking', { timeout: 30_000 }, async () => {
  const markup = `<em data-audit-marker="parsed">B</em> & "quotes" 'apostrophe' &lt;literal&gt;`;
  const definitions = [
    {
      id: 1,
      medal: 'bronze',
      name: `Name ${markup}`,
      description: `Locked ${markup}`,
      unlockedDescription: `Earned ${markup}`,
    },
    { id: 2, medal: 'silver', name: `Fallback ${markup}`, description: `Description ${markup}` },
  ];
  const server = await createServer({ root: project, server: { host: '127.0.0.1', port: 0 } });
  let browser: Browser | undefined;
  try {
    await server.listen();
    const address = server.httpServer?.address();
    assert.ok(address && typeof address !== 'string');
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage();
    page.setDefaultTimeout(10_000);
    await page.route('**/src/achievements.ts', (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: `export const ACHIEVEMENTS = ${JSON.stringify(definitions)};`,
      }),
    );
    await page.route('**/src/solver-client.ts', (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: 'export async function recommend() { return { cell: 0, valid: true }; } export function resetSolver() {} export async function sample() { return []; }',
      }),
    );
    await page.goto(`http://127.0.0.1:${address.port}`);
    await page.locator('.recommend-card[aria-busy="false"]').waitFor();
    for (const earned of [false, true]) {
      await storedAchievementRecord(
        page,
        encodeAchievements({ 1: earned, 2: earned, 3: false, 4: false, 5: false, 6: false, winStreak: 0 }),
      );
      await page.locator('#top-menu summary').click();
      await page.locator('#open-achievements').click();
      for (const [index, entry] of definitions.entries()) {
        const card = page.locator('.achievement').nth(index);
        const description = earned ? (entry.unlockedDescription ?? entry.description) : entry.description;
        const metal = index === 0 ? '銅' : '銀';
        assert.equal(
          await card.locator('span').textContent(),
          `${earned ? `${entry.name}${metal}・` : ''}${description}`,
        );
        assert.equal(await card.locator('small').textContent(), `${earned ? `${metal}・` : ''}${description}`);
        assert.equal(
          await card.getAttribute('aria-label'),
          `${earned ? `${entry.name}、` : ''}${description}、${earned ? `${metal}トロフィー、獲得済み` : '未獲得'}`,
        );
      }
      assert.equal(
        await page.locator('[data-audit-marker]').count(),
        0,
        'achievement strings must not create elements or attributes',
      );
      assert.equal(await page.locator('.achievement.earned').count(), earned ? definitions.length : 0);
      await page.keyboard.press('Escape');
    }
  } finally {
    await browser?.close();
    await server.close();
  }
});

async function waitForServer(server: ChildProcess, url = base): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw new Error(`Vite exited with ${server.exitCode}`);
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* server is starting */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Vite did not become ready');
}

async function openApp(browser: Browser, mobile = false): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    deviceScaleFactor: mobile ? 2 : 1,
    isMobile: mobile,
    hasTouch: mobile,
  });
  await context.addInitScript(() => {
    const calls: { op: string; opened?: number[] }[] = [];
    window.solverCalls = calls;
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      postMessage(
        message: { op: string; state?: { opened: number[] } },
        options?: Transferable[] | StructuredSerializeOptions,
      ): void {
        calls.push({ op: message.op, opened: message.state?.opened });
        if (Array.isArray(options)) super.postMessage(message, options);
        else super.postMessage(message, options);
      }
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.locator('.recommend-card[aria-busy="false"]').waitFor();
  return { page, close: () => context.close() };
}

async function openedCount(page: Page): Promise<number> {
  return page
    .locator('.stat-line .stat strong')
    .first()
    .evaluate((element) => Number(element.firstChild?.textContent));
}

async function selectPreset(page: Page, id: string): Promise<void> {
  await page.locator('#preset-select').click();
  await page.locator(`#preset-dialog [data-preset="${id}"]`).click();
  await page.locator('#preset-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#preset-select').getAttribute('data-current-preset'), id);
}

async function assertPresetPicker(page: Page, hasRecords = false): Promise<void> {
  const currentPreset = await page.locator('#preset-select').getAttribute('data-current-preset');
  assert.doesNotMatch(await renderedText(page.locator('.preset-picker')), /マス/);
  await page.locator('#preset-select').focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#preset-dialog').evaluate((dialog) => dialog.matches('dialog:modal')), true);
  assert.equal(await page.locator('#preset-dialog .preset-option').count(), PRESETS.length);
  assert.equal(await page.locator('#preset-reset-note').isVisible(), hasRecords);
  assert.equal(
    await page.locator('#preset-dialog [aria-pressed="true"]').evaluate((button) => button === document.activeElement),
    true,
  );
  assert.equal(await page.locator('#preset-close').count(), 1);
  const descriptions: string[] = [];
  for (const preset of PRESETS) {
    const option = page.locator(`#preset-dialog [data-preset="${preset.id}"]`);
    const text = await renderedText(option);
    descriptions.push(text);
    assert.doesNotMatch(text, /PS\d{2}|L08|G10|戦略|選択中/);
    const shapeDescription = preset.kinds
      .map(({ width, height, count }) => `縦${height}×横${width}が${count}個`)
      .join('、');
    assert.equal(await option.getAttribute('aria-label'), shapeDescription);
    if (preset.id === currentPreset)
      assert.equal(
        await page.locator('#preset-select').getAttribute('aria-label'),
        `備品の組み合わせを変更：${shapeDescription}`,
      );
    assert.match(text, new RegExp(`${preset.itemCount}個・${preset.area}マス`));
    assert.equal(await option.getAttribute('aria-pressed'), String(preset.id === currentPreset));
    assert.equal(await option.locator('.item-shape').count(), preset.kinds.length);
    assert.deepEqual(
      await option.locator('.preset-item b').allInnerTexts(),
      preset.kinds.map(({ count }) => `× ${count}`),
    );
    for (const [index, kind] of preset.kinds.entries()) {
      assert.equal(await option.locator('.item-shape').nth(index).locator('i').count(), kind.width * kind.height);
    }
    const bounds = await option.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= (page.viewportSize()?.width ?? 0));
  }
  assert.equal(new Set(descriptions).size, PRESETS.length, 'shape/count choices are distinct');
  assert.doesNotMatch(await renderedText(page.locator('body')), /PS\d{2}|\bL08\b|\bG10\b/);
  const viewportWidth = page.viewportSize()?.width;
  if (viewportWidth === 1440 || viewportWidth === 390)
    await page.screenshot({ path: resolve(screenshots, `preset-picker-${viewportWidth}.png`) });
  await page.keyboard.press('Escape');
  await page.locator('#preset-dialog').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.id === 'preset-select');
  await page.keyboard.press('Enter');
  await page.locator('#preset-close').focus();
  await page.keyboard.press('Enter');
  await page.locator('#preset-dialog').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.id === 'preset-select');
  const arrow = await page.locator('.preset-change svg').boundingBox();
  const button = await page.locator('#preset-select').boundingBox();
  assert.ok(arrow && button && Math.abs(arrow.y + arrow.height / 2 - button.y - button.height / 2) < 1);
  await page.keyboard.press('Enter');
  await page.mouse.click(4, 4);
  await page.locator('#preset-dialog').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.id === 'preset-select');
}

async function assertCompactHeader(page: Page): Promise<void> {
  assert.equal(await page.locator('.hero, .top-note').count(), 0);
  assert.equal(await page.locator('.brand').isVisible(), true);
  assert.equal(await page.locator('#top-menu summary').isVisible(), true);
  assert.equal(await page.locator('#app h2').filter({ hasText: 'プレイモード' }).count(), 0);
  assert.equal(await page.locator('.topbar #helper-tab').textContent(), '次の一手');
  assert.equal(await page.locator('.topbar #duel-tab').textContent(), '対局');
  const header = await page.locator('.topbar').boundingBox();
  const brand = await page.locator('.brand').boundingBox();
  const menu = await page.locator('#top-menu summary').boundingBox();
  const modes = await page.locator('.mode-buttons').boundingBox();
  const board = await page.locator('.main-stack > .card').first().boundingBox();
  assert.ok(header && brand && menu && modes && board);
  const picker = await page.locator('.preset-picker').boundingBox();
  assert.ok(picker);
  assert.ok(picker.y - header.y - header.height < 80, 'preset selection follows the header');
  assert.ok(board.y - picker.y - picker.height < 40, 'board follows preset selection without a large gap');
  if ((page.viewportSize()?.width ?? 0) <= 760) {
    assert.ok(menu.y + menu.height <= brand.y, 'menu comes above the brand');
    assert.ok(brand.y + brand.height <= modes.y, 'mode buttons come below the brand');
    assert.ok(Math.abs(modes.x + modes.width - header.x - header.width) < 2, 'mode buttons align right');
  } else {
    assert.ok(brand.x + brand.width <= modes.x, 'mode buttons follow the brand');
    assert.ok(modes.x + modes.width <= menu.x, 'mode buttons sit left of the menu');
    assert.ok(Math.abs(modes.y - menu.y) < 2, 'mode buttons and menu share a row');
  }
  assert.ok(header.x >= 0 && header.x + header.width <= (page.viewportSize()?.width ?? 0));
}

async function assertMobileConfirmClear(page: Page): Promise<void> {
  const bar = await page.locator('.helper-confirm-bar').boundingBox();
  const board = await page.locator('#player-board').boundingBox();
  assert.ok(bar && board);
  assert.ok(bar.y >= 0 && bar.y + bar.height <= 844, 'confirmation bar stays in the mobile viewport');
  assert.ok(
    board.y + board.height <= bar.y || bar.y + bar.height <= board.y,
    'confirmation bar must not cover board cells',
  );
}

async function assertBoardCoordinates(page: Page): Promise<void> {
  const layout = await page.locator('#player-board').evaluate((board) => {
    const center = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    };
    const axes = board.closest('.board-coordinates');
    if (!axes) throw Error('Board coordinates missing');
    return {
      cells: Array.from(board.querySelectorAll('[data-cell]'), (cell) => ({
        ...center(cell),
        label: cell.getAttribute('aria-label'),
      })),
      ranks: Array.from(axes.querySelectorAll('.board-ranks span'), (rank) => ({
        ...center(rank),
        text: rank.textContent,
      })),
      files: Array.from(axes.querySelectorAll('.board-files span'), (file) => ({
        ...center(file),
        text: file.textContent,
      })),
    };
  });
  assert.deepEqual(
    layout.ranks.map((rank) => rank.text),
    ['5', '4', '3', '2', '1'],
  );
  assert.equal(layout.files.map((file) => file.text).join(''), 'abcdefghi');
  assert.equal(layout.cells.length, 45);
  for (const [index, cell] of layout.cells.entries()) {
    const rank = layout.ranks[Math.floor(index / 9)];
    const file = layout.files[index % 9];
    assert.ok(cell.label?.startsWith(`${file.text}${rank.text}、`));
    assert.ok(rank.x < cell.x && Math.abs(rank.y - cell.y) < 2, 'rank sits left of its row');
    assert.ok(file.y > cell.y && Math.abs(file.x - cell.x) < 2, 'file sits below its column');
  }
}

async function dragMouse(page: Page, from: number, to: number): Promise<void> {
  await page.locator('.recommend-card[aria-busy="false"]').waitFor();
  const first = page.locator(`#player-board [data-cell="${from}"]`);
  const last = page.locator(`#player-board [data-cell="${to}"]`);
  await first.waitFor({ state: 'visible' });
  await last.waitFor({ state: 'visible' });
  await first.scrollIntoViewIfNeeded();
  const a = await first.boundingBox();
  const b = await last.boundingBox();
  assert.ok(a && b);
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 5 });
  await page.mouse.up();
}

async function dragTouch(page: Page, from: number, to: number): Promise<void> {
  await page.locator('.recommend-card[aria-busy="false"]').waitFor();
  const a = await page.locator(`#player-board [data-cell="${from}"]`).boundingBox();
  const b = await page.locator(`#player-board [data-cell="${to}"]`).boundingBox();
  assert.ok(a && b);
  const session = await page.context().newCDPSession(page);
  const point = (box: NonNullable<typeof a>) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(a)] });
  await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(b)] });
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await session.detach();
}

test('helper drafts require confirmation and fully open inferred rectangles on desktop and touch', {
  timeout: 360_000,
}, async () => {
  await mkdir(screenshots, { recursive: true });
  const dist = resolve(project, 'dist');
  const distFiles = await readdir(dist, { recursive: true });
  assert.equal(distFiles.filter((file) => file.endsWith('.map')).length, 0, 'production ships no source maps');
  assert.ok(
    !distFiles.some((file) => /(?:^|[/\\])achievements\.json$/i.test(file)),
    'private definitions stay out of dist',
  );
  const server = spawn(process.execPath, [vite, '--host', '127.0.0.1', '--port', '5187', '--strictPort'], {
    cwd: project,
    stdio: 'ignore',
    windowsHide: true,
  });
  let browser: Browser | undefined;
  try {
    await waitForServer(server);
    const absolutePrivate = resolve(project, 'private/achievements.json').replaceAll('\\', '/');
    for (const url of [`${base}/private/achievements.json`, `${base}/@fs/${absolutePrivate}`]) {
      const response = await fetch(url);
      assert.ok([403, 404].includes(response.status), 'development server must deny private file routes');
    }
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const staticContext = await browser.newContext({ javaScriptEnabled: false });
    const staticPage = await staticContext.newPage();
    await staticPage.goto(base, { waitUntil: 'domcontentloaded' });
    for (const selector of ['header#top', '#helper-tab', '#duel-tab', '#top-menu', '#achievements-dialog'])
      assert.equal(await staticPage.locator(selector).count(), 1, `${selector} must be present before JavaScript runs`);
    assert.equal(await staticPage.locator('#trophy-symbol').count(), 0, 'sprite is no longer inline');
    assert.equal(await staticPage.locator('#app').evaluate((app) => app.childElementCount), 0);
    await staticContext.close();
    const desktop = await openApp(browser);
    const errors: string[] = [];
    desktop.page.on('pageerror', (error) => errors.push(error.message));
    const page = desktop.page;
    for (const width of [900, 761, 760, 560, 390, 320, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      await assertCompactHeader(page);
      await assertPresetPicker(page);
      await assertBoardCoordinates(page);
      const main = await page.locator('.main-stack').boundingBox();
      const record = await page.locator('section[aria-labelledby="input-title"]').boundingBox();
      assert.ok(main && record);
      if (width > 760) assert.ok(record.x >= main.x + main.width, 'record panel sits beside the board');
      else assert.ok(record.y >= main.y + main.height, 'record panel follows the board on narrow screens');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
    await assertCompactHeader(page);
    await page.screenshot({ path: resolve(screenshots, 'desktop-compact-header.png') });
    assert.equal(await page.locator('#player-board [data-cell]').count(), 45);
    const initialMove = await page.locator('.recommend-text').textContent();
    assert.match(initialMove ?? '', /^[a-i][1-5]$/);
    assert.equal(await page.title(), 'ペロ決算 次の一手＆CPU対戦');
    assert.equal(await page.locator('.recommend-speaker').textContent(), 'ペロ帝');
    assert.equal(await page.locator('.recommend-icon .crest').isVisible(), true);
    assert.equal(await page.locator('.recommend-icon .eyes i').count(), 2);
    assert.equal(await page.locator('#pet-perotei').count(), 0, 'helper mascot cannot be petted');
    assert.equal(await renderedText(page.locator('.recommend-bubble')), `ペロ帝\n${initialMove} を開けるペロ`);
    assert.equal(await page.locator('#input-title').textContent(), '記録');
    await page.locator('#top-menu summary').focus();
    await page.keyboard.press('Enter');
    await page.locator('#open-achievements').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#achievements-dialog').isVisible(), true);
    assert.equal(await page.locator('#achievements-title').textContent(), '実績');
    await page.locator('#achievement-list .achievement').first().waitFor();
    const decoration = await page.evaluate(() => {
      const heading = document.querySelector<HTMLElement>('#achievements-dialog .dialog-head');
      if (!heading) throw Error('Dialog heading missing');
      const line = getComputedStyle(heading);
      return {
        lineWidth: parseFloat(line.borderBottomWidth),
        lineStyle: line.borderBottomStyle,
        shapes: ['#achievements-dialog', '.achievement', '.card', '.cell'].map((selector) => {
          const element = document.querySelector<HTMLElement>(selector);
          if (!element) throw Error(`${selector} missing`);
          const style = getComputedStyle(element);
          return {
            selector,
            radius: parseFloat(style.borderTopLeftRadius),
            shape: style.getPropertyValue('corner-shape'),
          };
        }),
        squircleSupported: CSS.supports('corner-shape', 'squircle'),
      };
    });
    assert.ok(decoration.lineWidth > 0 && decoration.lineStyle !== 'none', 'heading has a divider');
    for (const shape of decoration.shapes) {
      assert.ok(shape.radius > 0, `${shape.selector} keeps a round-corner fallback`);
      if (decoration.squircleSupported)
        assert.match(shape.shape, /squircle|superellipse\(2\)/, `${shape.selector} uses squircle`);
    }
    assert.equal(await page.locator('#close-achievements').count(), 0);
    assert.equal(await page.locator('#achievements-dialog').getAttribute('aria-labelledby'), 'achievements-title');
    const dialog = await page.locator('#achievements-dialog').boundingBox();
    assert.ok(dialog);
    await page.mouse.click(dialog.x + dialog.width / 2, dialog.y + 10);
    assert.equal(await page.locator('#achievements-dialog').isVisible(), true, 'inside padding keeps dialog open');
    const spriteHref = await page.locator('#achievements-dialog .trophy-svg use').first().getAttribute('href');
    assert.ok(spriteHref);
    const spriteUrl = new URL(spriteHref, page.url());
    assert.equal(spriteUrl.hash, '#trophy-symbol');
    assert.ok(spriteUrl.pathname.endsWith('.svg'));
    assert.equal((await page.request.get(spriteUrl.href)).status(), 200);
    assert.equal(await page.locator('#achievements-dialog .trophy-svg use').count(), ACHIEVEMENTS.length);
    await page.waitForFunction(() => {
      const trophy = document.querySelector<SVGGraphicsElement>('#achievements-dialog .trophy-svg');
      return trophy !== null && trophy.getBBox().width > 0 && trophy.getBBox().height > 0;
    });
    const unearned = await page.locator('#achievements-dialog .achievement:not(.earned)').evaluateAll((cards) =>
      cards.map((card) => {
        const trophy = card.querySelector('.trophy-svg');
        if (!trophy) throw Error('Trophy SVG missing');
        return {
          fill: getComputedStyle(trophy).fill,
          text: card.textContent ?? '',
          details: card.querySelector('small')?.textContent ?? '',
          label: card.getAttribute('aria-label') ?? '',
          classes: trophy.getAttribute('class') ?? '',
        };
      }),
    );
    assert.equal(unearned.length, ACHIEVEMENTS.length);
    assert.equal(new Set(unearned.map((entry) => entry.fill)).size, 1);
    for (const [index, entry] of ACHIEVEMENTS.entries()) {
      assert.equal(unearned[index].text, entry.description);
      assert.equal(unearned[index].details, entry.description);
      assert.equal(unearned[index].label, `${entry.description}、未獲得`);
      assert.doesNotMatch(unearned[index].classes, /\b(bronze|silver|gold)\b/);
    }
    await page.screenshot({ path: resolve(screenshots, 'desktop-trophies.png') });
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#achievements-dialog').isVisible(), false);
    await page.waitForFunction(() => document.querySelector('#top-menu summary') === document.activeElement);

    const firstCell = page.locator('#player-board [data-cell="0"]');
    await firstCell.click({ button: 'right' });
    assert.equal(await page.locator('#draft-summary').count(), 0);
    await page.keyboard.press('Escape');
    await firstCell.hover();
    await page.mouse.down();
    await firstCell.dispatchEvent('pointerup', { pointerId: 42, isPrimary: false });
    await firstCell.dispatchEvent('pointercancel', { pointerId: 42, isPrimary: false });
    assert.equal(await page.locator('#draft-summary').count(), 0);
    await page.mouse.up();
    assert.equal(await firstCell.getAttribute('aria-pressed'), 'true');
    await page.locator('#cancel-draft').click();
    await firstCell.focus();
    await page.keyboard.press('Enter');
    assert.match((await page.locator('#draft-summary').textContent()) ?? '', /空マス1マス/);
    assert.equal(await openedCount(page), 0);
    assert.equal(await page.locator('#player-board [data-cell="0"].draft').count(), 1);
    await page.screenshot({ path: resolve(screenshots, 'desktop-helper-pending.png'), fullPage: true });
    await page.locator('#helper-confirm').focus();
    await page.keyboard.press('Enter');
    await page.locator('#player-board [data-cell="0"].empty').waitFor();
    assert.equal(await openedCount(page), 1);
    assert.equal(await page.locator('#player-board [data-cell="0"]').textContent(), '1');
    assert.match((await page.locator('#player-board [data-cell="0"]').getAttribute('aria-label')) ?? '', /1番目/);
    await page.locator('.recommend-card[aria-busy="false"]').waitFor();
    assert.match((await page.locator('.recommend-text').textContent()) ?? '', /^[a-i][1-5]$/);

    await dragMouse(page, 10, 20);
    assert.match((await page.locator('#draft-summary').textContent()) ?? '', /2×2備品4マス/);
    assert.equal(await openedCount(page), 1);
    assert.equal(await page.locator('#player-board .item-open.kind-1').count(), 0);
    await page.locator('#helper-confirm').click();
    assert.equal(await page.locator('#player-board .item-open.kind-1').count(), 4);
    assert.equal(await page.locator('#player-board .item-known.kind-1').count(), 0);
    assert.equal(await openedCount(page), 5);
    for (const cell of [10, 11, 19, 20])
      assert.equal(await page.locator(`#player-board [data-cell="${cell}"]`).textContent(), '2');
    await page
      .locator('.recommend-text')
      .filter({ hasText: /^[a-i][1-5]$/ })
      .waitFor();
    await page.screenshot({ path: resolve(screenshots, 'desktop-helper-item.png'), fullPage: true });

    await dragMouse(page, 10, 20);
    assert.match((await page.locator('#draft-error').textContent()) ?? '', /重な/);
    assert.equal(await page.locator('#helper-confirm').isDisabled(), true);
    assert.equal(await openedCount(page), 5);
    await page.locator('#cancel-draft').click();
    await dragMouse(page, 0, 20);
    assert.match((await page.locator('#draft-error').textContent()) ?? '', /形ではありません/);
    assert.equal(await page.locator('#helper-confirm').isDisabled(), true);
    assert.equal(await openedCount(page), 5);
    await page.locator('#cancel-draft').click();

    await page.locator('#player-board [data-cell="10"]').click();
    await page.locator('#correct').click();
    assert.equal(await openedCount(page), 1);
    assert.equal(await page.locator('#player-board .item-open.kind-1').count(), 0);
    await page.locator('#undo').click();
    assert.equal(await openedCount(page), 5);
    await page.locator('#reset-helper').click();
    assert.equal(await openedCount(page), 0);

    await dragMouse(page, 10, 20);
    await page.locator('#helper-confirm').click();
    await page.locator('#player-board [data-cell="0"]').click();
    assert.equal(await page.locator('#player-board [data-cell="0"]').textContent(), '');
    assert.equal(await page.locator('#player-board [data-cell="10"]').textContent(), '1');
    await page.locator('#helper-confirm').click();
    await dragMouse(page, 30, 31);
    assert.equal(await page.locator('#player-board [data-cell="30"]').textContent(), '');
    await page.locator('#helper-confirm').click();
    for (const cell of [10, 11, 19, 20])
      assert.equal(await page.locator(`#player-board [data-cell="${cell}"]`).textContent(), '1');
    assert.equal(await page.locator('#player-board [data-cell="0"]').textContent(), '2');
    for (const cell of [30, 31])
      assert.equal(await page.locator(`#player-board [data-cell="${cell}"]`).textContent(), '3');
    assert.match((await page.locator('#player-board [data-cell="31"]').getAttribute('aria-label')) ?? '', /3番目/);
    await page.screenshot({ path: resolve(screenshots, 'desktop-helper-numbered.png'), fullPage: true });
    await page.locator('#player-board [data-cell="0"]').click();
    await page.locator('#correct').click();
    assert.equal(await page.locator('#player-board [data-cell="30"]').textContent(), '2');
    await page.locator('#undo').click();
    assert.equal(await page.locator('#player-board [data-cell="0"]').textContent(), '2');
    assert.equal(await page.locator('#player-board [data-cell="30"]').textContent(), '3');
    await page.locator('#reset-helper').click();
    assert.equal(await openedCount(page), 0);

    await dragMouse(page, 27, 39);
    assert.match((await page.locator('#draft-summary').textContent()) ?? '', /2×4備品8マス/);
    assert.equal(await openedCount(page), 0);
    await page.locator('#helper-confirm').click();
    assert.equal(await page.locator('#player-board .item-open.kind-2').count(), 8);
    assert.equal(await page.locator('#player-board .item-known.kind-2').count(), 0);
    await page
      .locator('.recommend-text')
      .filter({ hasText: /^[a-i][1-5]$/ })
      .waitFor();
    await page.locator('#undo').click();
    assert.equal(await openedCount(page), 0);

    await dragMouse(page, 4, 32);
    assert.match((await page.locator('#draft-summary').textContent()) ?? '', /2×4備品8マス/);
    await page.locator('#helper-confirm').click();
    assert.equal(await page.locator('#player-board .item-open.kind-2').count(), 8);
    await dragMouse(page, 27, 39);
    assert.match((await page.locator('#draft-error').textContent()) ?? '', /1 個まで/);
    assert.equal(await page.locator('#helper-confirm').isDisabled(), true);
    await page.locator('#cancel-draft').click();
    await page.locator('#player-board [data-cell="0"]').click();
    assert.match((await page.locator('#draft-summary').textContent()) ?? '', /空マス1マス/);
    await page.locator('#helper-confirm').click();
    assert.equal(await openedCount(page), 9);
    await page.locator('#reset-helper').click();
    assert.equal(await openedCount(page), 0);
    await page.locator('#undo').click();
    assert.equal(await openedCount(page), 9);
    await page.locator('#player-board [data-cell="44"]').click();
    assert.ok(
      await page
        .locator('[aria-labelledby="input-title"]')
        .getByText(/選択中：i1/)
        .isVisible(),
    );
    await page.locator('#manual-shape').click();
    await page.locator('[data-kind="0"]').click();
    assert.equal(await page.locator('#anchor-row option:checked').textContent(), '1');
    assert.equal(await page.locator('#anchor-col option:checked').textContent(), 'h');
    await page.locator('#cancel-draft').click();
    await page.locator('#top-menu summary').click();
    await page.locator('#open-achievements').click();
    assert.equal(await page.locator('#achievements-dialog').isVisible(), true, 'menu works after helper rerenders');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#achievements-dialog').isVisible(), false);
    assert.equal(errors.length, 0);
    await desktop.close();

    for (const [status, message, phrase] of [
      ['invalid', /この観測に合う配置がありません/, '盤面にエラーがあるペロ'],
      ['error', /^計算できませんでした。$/, '—'],
      ['complete', /すべて回収しました/, '完了ペロ'],
    ] as const) {
      const statusPage: Page = await browser.newPage();
      await statusPage.route('**/src/solver-client.ts*', (route) =>
        route.fulfill({
          contentType: 'text/javascript',
          body: `export const recommend = () => new Promise((resolve, reject) => {
            window.addEventListener('finish-validation', () => {
              if ('${status}' === 'error') reject(Error('Worker failed: PS20-G10-d4.book.json'));
              else resolve({ cell: null, valid: '${status}' !== 'invalid' });
            }, { once: true });
          });
          export const sample = async () => [];
          export const resetSolver = () => {};`,
        }),
      );
      await statusPage.goto(base, { waitUntil: 'networkidle' });
      assert.match(
        (await statusPage.locator('[aria-labelledby="input-title"] .message').textContent()) ?? '',
        /計算中/,
      );
      await statusPage.evaluate(() => window.dispatchEvent(new Event('finish-validation')));
      await statusPage.locator('.recommend-card[aria-busy="false"]').waitFor();
      assert.match((await statusPage.locator('[aria-labelledby="input-title"] .message').textContent()) ?? '', message);
      assert.equal(await statusPage.locator('.recommend-text').textContent(), phrase);
      assert.equal(await statusPage.locator('#player-board .recommended').count(), 0);
      if (status === 'error') {
        await statusPage.locator('#duel-tab').click();
        await statusPage.locator('#retry-game:enabled').waitFor();
        assert.equal(await statusPage.locator('.main-stack .input-help').textContent(), '対戦を始められませんでした。');
      }
      await statusPage.close();
    }

    const pendingPage = await browser.newPage();
    await pendingPage.route('**/src/solver-client.ts*', (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: `window.adviceRequests = [];
        window.solverResets = 0;
        export const recommend = (state, presetId) => new Promise(resolve => {
          window.adviceRequests.push({ state, presetId, resolve });
        });
        export const resetSolver = () => { window.solverResets++; };
        export const sample = async () => [
          { kind: 0, cells: [0, 1] }, { kind: 0, cells: [2, 3] }, { kind: 0, cells: [4, 5] },
          { kind: 1, cells: [9, 10, 18, 19] }, { kind: 1, cells: [11, 12, 20, 21] },
          { kind: 1, cells: [13, 14, 22, 23] }, { kind: 1, cells: [15, 16, 24, 25] },
          { kind: 2, cells: [27, 28, 29, 30, 36, 37, 38, 39] }
        ];`,
      }),
    );
    await pendingPage.goto(base, { waitUntil: 'networkidle' });
    await pendingPage.waitForFunction(() => window.adviceRequests.length === 1);
    for (const cell of [0, 1]) {
      await pendingPage.locator(`#player-board [data-cell="${cell}"]`).click();
      await pendingPage.locator('#helper-confirm').click();
    }
    await pendingPage.waitForFunction(() => window.adviceRequests.length === 3);
    assert.deepEqual(
      await pendingPage.evaluate(() =>
        window.adviceRequests.map((request: { state: { opened: number[] } }) => request.state.opened),
      ),
      [[], [0], [0, 1]],
    );
    await pendingPage.evaluate(() => window.adviceRequests[2].resolve({ cell: 2, valid: true }));
    await pendingPage.locator('.recommend-card[aria-busy="false"]').waitFor();
    assert.equal(await pendingPage.locator('.recommend-text').textContent(), 'c5');
    await pendingPage.evaluate(() => {
      window.adviceRequests[1].resolve({ cell: 3, valid: false });
      window.adviceRequests[0].resolve({ cell: 4, valid: true });
    });
    assert.equal(await pendingPage.locator('.recommend-text').textContent(), 'c5');
    assert.equal(await pendingPage.locator('#player-board [data-cell="2"].recommended').count(), 1);
    await pendingPage.locator('#player-board [data-cell="3"]').click();
    await pendingPage.locator('#helper-confirm').click();
    await pendingPage.waitForFunction(() => window.adviceRequests.length === 4);
    const resetsBefore = await pendingPage.evaluate(() => window.solverResets);
    await pendingPage.locator('#duel-tab').click();
    await pendingPage.locator('#duel-open').waitFor();
    assert.ok(
      (await pendingPage.evaluate(() => window.solverResets)) > resetsBefore,
      'leaving helper terminates obsolete solver work',
    );
    await pendingPage.evaluate(() => window.adviceRequests[3].resolve({ cell: 8, valid: false }));
    await pendingPage.locator('#helper-tab').click();
    await pendingPage.waitForFunction(() => window.adviceRequests.length === 5);
    assert.deepEqual(await pendingPage.evaluate(() => window.adviceRequests[4].state.opened), [0, 1, 3]);
    await pendingPage.evaluate(() => window.adviceRequests[4].resolve({ cell: 5, valid: true }));
    await pendingPage.locator('.recommend-card[aria-busy="false"]').waitFor();
    assert.equal(await pendingPage.locator('.recommend-text').textContent(), 'f5');
    await pendingPage.locator('#duel-tab').click();
    await pendingPage.locator('#player-board [data-cell="0"]').click();
    await pendingPage.locator('#duel-open').click();
    await pendingPage.waitForFunction(() => window.adviceRequests.length === 6);
    await pendingPage.locator('#helper-tab').click();
    await pendingPage.evaluate(() => window.adviceRequests[5].resolve({ cell: 13, valid: true }));
    await pendingPage.locator('#duel-tab').click();
    await pendingPage.locator('#duel-open').waitFor();
    assert.equal(await openedCount(pendingPage), 0, 'obsolete CPU result cannot commit a paused duel round');
    assert.equal(await pendingPage.locator('.stat-line .stat strong').nth(2).textContent(), '0');
    assert.equal(await pendingPage.locator('#duel-open').isEnabled(), false, 'paused move selection is cleared');
    await pendingPage.locator('#player-board [data-cell="0"]').click();
    assert.equal(await pendingPage.locator('#duel-open').isEnabled(), true, 'paused duel accepts another move');
    await pendingPage.close();

    const mobile = await openApp(browser, true);
    mobile.page.on('pageerror', (error) => errors.push(error.message));
    await assertCompactHeader(mobile.page);
    await assertBoardCoordinates(mobile.page);
    await mobile.page.screenshot({ path: resolve(screenshots, 'mobile-compact-header.png') });
    await mobile.page.locator('#top-menu summary').click();
    await mobile.page.locator('#open-achievements').click();
    assert.equal(await mobile.page.locator('#achievements-dialog').isVisible(), true);
    await mobile.page.waitForFunction(() => {
      const trophy = document.querySelector<SVGGraphicsElement>('#achievements-dialog .trophy-svg');
      return trophy !== null && trophy.getBBox().width > 0 && trophy.getBBox().height > 0;
    });
    await mobile.page.screenshot({ path: resolve(screenshots, 'mobile-trophies.png') });
    await mobile.page.touchscreen.tap(8, 8);
    assert.equal(await mobile.page.locator('#achievements-dialog').isVisible(), false);
    await mobile.page.locator('#player-board [data-cell="0"]').click();
    assert.match((await mobile.page.locator('#draft-summary').textContent()) ?? '', /空マス1マス/);
    assert.equal(await openedCount(mobile.page), 0);
    await assertMobileConfirmClear(mobile.page);
    await mobile.page.screenshot({ path: resolve(screenshots, 'mobile-helper-pending.png') });
    await mobile.page.locator('#helper-confirm').click();
    await mobile.page.locator('#player-board [data-cell="0"].empty').waitFor();
    await dragTouch(mobile.page, 10, 20);
    assert.match((await mobile.page.locator('#draft-summary').textContent()) ?? '', /2×2備品4マス/);
    assert.equal(await openedCount(mobile.page), 1);
    await assertMobileConfirmClear(mobile.page);
    await mobile.page.locator('#helper-confirm').click();
    assert.equal(await mobile.page.locator('#player-board .item-open.kind-1').count(), 4);
    assert.equal(await mobile.page.locator('#player-board .item-known.kind-1').count(), 0);
    await mobile.page.screenshot({ path: resolve(screenshots, 'mobile-helper-item.png'), fullPage: true });
    const size = await mobile.page.locator('#player-board').evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, viewport: innerWidth };
    });
    assert.ok(size.left >= 0 && size.right <= size.viewport, `board fits mobile viewport: ${JSON.stringify(size)}`);
    assert.equal(errors.length, 0);
    await assertPresetPicker(mobile.page, true);
    assert.equal(await mobile.page.locator('#preset-select').getAttribute('data-current-preset'), 'PS20');
    for (const [id, total, strategy, opening] of [
      ['PS09', 8, '二手節約戦略', 'b3'],
      ['PS11', 9, '二手節約戦略', 'b3'],
      ['PS17', 12, '二手節約戦略', 'a3'],
      ['PS18', 12, '二手節約戦略', 'e3'],
      ['PS20', 8, '適応市松模様戦略', 'e4'],
    ] as const) {
      await selectPreset(mobile.page, id);
      assert.equal(await openedCount(mobile.page), 0);
      assert.equal(await mobile.page.locator('#undo').isDisabled(), true);
      assert.equal(await mobile.page.locator('.helper-confirm-bar').count(), 0);
      assert.equal(await mobile.page.locator('.stat-line .stat em').nth(1).textContent(), `/ ${total}`);
      assert.equal(await renderedText(mobile.page.locator('.preset-strategy')), `採用戦略\n${strategy}`);
      assert.doesNotMatch(await renderedText(mobile.page.locator('.side-stack')), /戦略/);
      assert.doesNotMatch(await renderedText(mobile.page.locator('body')), /PS\d{2}|\bL08\b|\bG10\b/);
      await mobile.page
        .locator('.recommend-text')
        .filter({ hasText: /^[a-i][1-5]$/ })
        .waitFor();
      assert.equal(await mobile.page.locator('.recommend-text').textContent(), opening);
      const callsBeforeDuel = await mobile.page.evaluate(
        () => window.solverCalls.filter((call: { op: string }) => call.op === 'recommend').length,
      );
      await mobile.page.locator('#duel-tab').click();
      await mobile.page.locator('#duel-open').waitFor();
      assert.equal(
        await mobile.page.evaluate(
          () => window.solverCalls.filter((call: { op: string }) => call.op === 'recommend').length,
        ),
        callsBeforeDuel,
        `${id} starts duel without helper recommendation work`,
      );
      await mobile.page.locator('#player-board [data-cell="0"]').click();
      await mobile.page.locator('#duel-open').click();
      await mobile.page.waitForFunction(
        () => document.querySelector('.stat-line .stat:last-child strong')?.textContent === '1',
      );
      assert.equal(await openedCount(mobile.page), 1);
      await mobile.page.locator('#helper-tab').click();
    }
    assert.equal(
      await mobile.page.evaluate(() => window.solverCalls.some((call: { op: string }) => call.op === 'validate')),
      false,
      'all presets combine feasibility with recommendation in one worker request',
    );
    await mobile.page.screenshot({ path: resolve(screenshots, 'mobile-presets.png'), fullPage: true });
    await mobile.close();

    const previewBase = 'http://127.0.0.1:5194/tool/';
    const preview = spawn(
      process.execPath,
      [vite, 'preview', '--host', '127.0.0.1', '--port', '5194', '--strictPort', '--base', '/tool/'],
      {
        cwd: project,
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    try {
      await waitForServer(preview, previewBase);
      const production = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await production.goto(previewBase, { waitUntil: 'networkidle' });
      await storedAchievementRecord(
        production,
        encodeAchievements({ 1: true, 2: true, 3: true, 4: true, 5: true, 6: true, winStreak: 3 }),
      );
      await production.locator('#top-menu summary').click();
      await production.locator('#open-achievements').click();
      await production.locator('#achievements-dialog .achievement').first().waitFor();
      const cards = await production.locator('#achievements-dialog .achievement').evaluateAll((elements) =>
        elements.map((card) => ({
          name: card.querySelector('span')?.firstChild?.textContent ?? '',
          detail: card.querySelector('small')?.textContent ?? '',
          label: card.getAttribute('aria-label') ?? '',
          classes: card.getAttribute('class') ?? '',
        })),
      );
      assert.equal(cards.length, ACHIEVEMENTS.length);
      const grades = { bronze: '銅', silver: '銀', gold: '金' };
      for (const [index, entry] of ACHIEVEMENTS.entries()) {
        const description = entry.unlockedDescription ?? entry.description;
        assert.ok(cards[index].name === entry.name, `${entry.id} name mismatch`);
        assert.ok(cards[index].detail === `${grades[entry.medal]}・${description}`, `${entry.id} detail mismatch`);
        assert.ok(
          cards[index].label === `${entry.name}、${description}、${grades[entry.medal]}トロフィー、獲得済み`,
          `${entry.id} aria mismatch`,
        );
        assert.match(cards[index].classes, new RegExp(`\\b${entry.medal}\\b`));
      }
      const href = await production.locator('#achievements-dialog .trophy-svg use').first().getAttribute('href');
      assert.ok(href);
      const sprite = new URL(href, production.url());
      assert.match(sprite.pathname, /^\/tool\/assets\/trophy-.*\.svg$/);
      assert.equal((await production.request.get(sprite.href)).status(), 200);
      await production.waitForFunction(() => {
        const trophy = document.querySelector<SVGGraphicsElement>('#achievements-dialog .trophy-svg');
        return trophy !== null && trophy.getBBox().width > 0 && trophy.getBBox().height > 0;
      });
      await production.screenshot({ path: resolve(screenshots, 'mobile-subpath-trophies.png') });
      await production.close();
    } finally {
      preview.kill();
      if (preview.exitCode === null)
        await Promise.race([once(preview, 'exit'), new Promise((resolve) => setTimeout(resolve, 3000))]);
    }
  } finally {
    await browser?.close();
    server.kill();
    if (server.exitCode === null)
      await Promise.race([once(server, 'exit'), new Promise((resolve) => setTimeout(resolve, 3000))]);
  }
});

async function createRunnerServer() {
  const { backend } = JSON.parse(await readFile(resolve(project, 'public/runner/runtime.json'), 'utf8'));
  return createServer({ root: project, mode: backend, server: { host: '127.0.0.1', port: 0 } });
}

test('PS18 can be chosen in CPU mode and the CPU collects every cell of a sampled board', {
  timeout: 360_000,
}, async () => {
  const server = await createRunnerServer();
  let browser: Browser | undefined;
  try {
    await server.listen();
    const address = server.httpServer?.address();
    assert.ok(address && typeof address !== 'string');
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage();
    page.setDefaultTimeout(120_000);
    const books: string[] = [];
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (path.endsWith('.book.json')) books.push(basename(path));
    });
    // Read the real sample so the player can spend all empty moves first.
    await page.route('**/src/solver-client.ts', (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: `import { sample as compute } from '/src/solver-client.ts?real';
export { recommend, resetSolver } from '/src/solver-client.ts?real';
export async function sample(presetId) {
  const board = await compute(presetId);
  if (presetId === 'PS18') window.ps18Sample = board;
  return board;
}`,
      }),
    );
    await page.goto(`http://127.0.0.1:${address.port}`);
    await page.locator('.recommend-text').filter({ hasText: 'e4' }).waitFor();
    assert.equal(await page.locator('#preset-select').getAttribute('data-current-preset'), 'PS20');
    await page.locator('#duel-tab').click();
    await page.locator('#duel-open').waitFor();
    await page.locator('#preset-select').click();
    for (const [id, counts, area] of [
      ['PS17', ['× 6', '× 4', '× 2'], 32],
      ['PS18', ['× 7', '× 3', '× 2'], 31],
    ] as const) {
      const option = page.locator(`#preset-dialog [data-preset="${id}"]`);
      assert.deepEqual(await option.locator('.preset-item b').allInnerTexts(), counts);
      assert.equal(await option.locator('.preset-option-footer').textContent(), `12個・${area}マス`);
    }
    await page.getByRole('button', { name: '縦1×横2が7個、縦1×横3が3個、縦1×横4が2個', exact: true }).click();
    assert.equal(await page.locator('#preset-select').getAttribute('data-current-preset'), 'PS18');
    await page.locator('#duel-open').waitFor();
    const occupied = new Set((await page.evaluate(() => window.ps18Sample)).flatMap((item) => item.cells));
    assert.equal(occupied.size, 31);
    assert.deepEqual(books, ['PS20-G10-d4.book.json']);

    const empty = Array.from({ length: 45 }, (_, cell) => cell).filter((cell) => !occupied.has(cell));
    const result = page.locator('#duel-result');
    for (let round = 1; round <= 45 && !(await result.count()); round++) {
      const recover = page.locator('#duel-recover');
      if (round > empty.length && (await recover.isEnabled())) await recover.click();
      else {
        const cell =
          round <= empty.length
            ? page.locator(`#player-board [data-cell="${empty[round - 1]}"]`)
            : page.locator('#player-board [data-cell]:not(.empty, .item-open)').first();
        await cell.click();
        await page.locator('#duel-open').click();
      }
      await page.waitForFunction(
        (expected) =>
          document.querySelector('.stat-line .stat:last-child strong')?.textContent === String(expected) ||
          Boolean(document.querySelector('.message.error')?.textContent),
        round,
      );
      assert.equal(await page.locator('.message.error').textContent(), '');
    }
    assert.match((await page.locator('.result-score').textContent()) ?? '', /ペロ帝 \d+手で全回収/);
    await page.locator('#toggle-cpu').click();
    const cpu = page.locator('.cpu-board');
    assert.equal(await cpu.locator('.item-open').count(), 31);
    for (const [kind, count] of [7, 3, 2].entries()) {
      assert.equal(await cpu.locator(`.item-boundary.kind-${kind}`).count(), count);
    }
    assert.deepEqual(books, ['PS20-G10-d4.book.json', 'PS18-L08-d4.book.json']);
    await mkdir(screenshots, { recursive: true });
    await page.screenshot({ path: resolve(screenshots, 'ps18-cpu-complete.png'), fullPage: true });
  } finally {
    await browser?.close();
    await server.close();
  }
});

test('opening books load per recommendation and recover independently', { timeout: 120_000 }, async () => {
  const server = await createRunnerServer();
  let browser: Browser | undefined;
  try {
    await server.listen();
    const address = server.httpServer?.address();
    assert.ok(address && typeof address !== 'string');
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage();
    const requests: string[] = [];
    const ps20 = 'PS20-G10-d4.book.json';
    const ps11 = 'PS11-L08-d4.book.json';
    let ps11Response: 'unavailable' | 'corrupt' | 'ok' = 'unavailable';
    await page.route('**/*.book.json', async (route) => {
      const name = basename(new URL(route.request().url()).pathname);
      requests.push(name);
      if (name === ps11 && ps11Response === 'unavailable') await route.fulfill({ status: 503, body: '' });
      else if (name === ps11 && ps11Response === 'corrupt') await route.fulfill({ status: 200, body: '{}' });
      else await route.continue();
    });

    await page.goto(`http://127.0.0.1:${address.port}`);
    await page.waitForFunction(() => /^[a-i][1-5]$/.test(document.querySelector('.recommend-text')?.textContent ?? ''));
    assert.deepEqual(requests, [ps20]);

    requests.length = 0;
    const sample = await page.evaluate(async () => {
      const url = '/src/solver-client.ts';
      const solver = (await import(url)) as typeof import('../src/solver-client');
      solver.resetSolver();
      return solver.sample('PS11');
    });
    assert.equal(sample.length, PRESETS.find((preset) => preset.id === 'PS11')?.itemCount);
    assert.deepEqual(requests, []);

    const recommend = (presetId: string, opened: number[] = []) =>
      page.evaluate(
        async ({ presetId, opened }) => {
          const url = '/src/solver-client.ts';
          const solver = (await import(url)) as typeof import('../src/solver-client');
          return solver.recommend({ opened, items: [] }, presetId);
        },
        { presetId, opened },
      );
    await assert.rejects(recommend('PS11'), /PS11 \(503\)/);
    assert.deepEqual(await recommend('PS20'), { cell: 13, valid: true });
    await assert.rejects(recommend('PS20', [45]));
    ps11Response = 'corrupt';
    await assert.rejects(recommend('PS11'));
    ps11Response = 'ok';
    assert.deepEqual(await recommend('PS11'), { cell: 19, valid: true });
    assert.deepEqual(await recommend('PS20'), { cell: 13, valid: true });
    assert.deepEqual(requests, [ps11, ps20, ps11, ps11]);

    ps11Response = 'unavailable';
    await page.locator('#preset-select').click();
    await page.locator('[data-preset="PS11"]').click();
    await page.locator('#retry-advice').waitFor();
    const expected = '計算に必要なデータを取得できませんでした（HTTP 503）。';
    assert.equal(await page.locator('.message.error').textContent(), expected);
    assert.equal(await page.locator('#app-status').textContent(), expected);
  } finally {
    await browser?.close();
    await server.close();
  }
});

test('reset during real runner initialization rejects old work and starts fresh', { timeout: 120_000 }, async () => {
  const server = await createRunnerServer();
  let browser: Browser | undefined;
  try {
    await server.listen();
    const address = server.httpServer?.address();
    assert.ok(address && typeof address !== 'string');
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${address.port}`);
    await page.locator('.recommend-card[aria-busy="false"]').waitFor({ timeout: 120_000 });
    let release!: () => void;
    let observed!: () => void;
    const blocked = new Promise<void>((resolve) => {
      observed = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = false;
    await page.route('**/runner/**/*.wasm', async (route) => {
      if (!held) {
        held = true;
        observed();
        await gate;
      }
      await route.continue().catch(() => {});
    });
    await page.evaluate(async () => {
      const moduleUrl = '/src/solver-client.ts';
      const solver = (await import(moduleUrl)) as typeof import('../src/solver-client');
      solver.resetSolver();
      window.oldSolverResult = solver.recommend({ opened: [], items: [] }, 'PS09').then(
        (value: { cell: number | null; valid: boolean }) => ({ value }),
        (error: unknown) => ({ error: String(error) }),
      );
    });
    await blocked;
    const old = await page.evaluate(async () => {
      const moduleUrl = '/src/solver-client.ts';
      const solver = (await import(moduleUrl)) as typeof import('../src/solver-client');
      solver.resetSolver();
      return window.oldSolverResult;
    });
    assert.match(old.error ?? '', /取り消/);
    release();
    const oracle = (await readFile(resolve(project, 'tests/fixtures/runner-oracle.jsonl'), 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line))
      .find(
        (item) => item.op === 'recommend' && item.request.presetId === 'PS20' && item.request.state.opened.length === 0,
      );
    assert.ok(oracle);
    const fresh = await page.evaluate(async () => {
      const moduleUrl = '/src/solver-client.ts';
      const solver = (await import(moduleUrl)) as typeof import('../src/solver-client');
      return solver.recommend({ opened: [], items: [] }, 'PS20');
    });
    assert.deepEqual(fresh, oracle.expected);
  } finally {
    await browser?.close();
    await server.close();
  }
});

test('duel retry starts a fresh worker after a transient runtime load failure', { timeout: 120_000 }, async () => {
  const server = await createRunnerServer();
  let browser: Browser | undefined;
  try {
    await server.listen();
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage();
    const url = server.resolvedUrls?.local[0];
    assert.ok(url);
    await page.goto(url);
    await page.locator('.recommend-card[aria-busy="false"]').waitFor();
    await page.locator('#duel-tab').click();
    await page.locator('#duel-open').waitFor();

    let attempts = 0;
    await page.route(/\/runner\/(?:browser\/netwasm\.page\.mjs|_framework\/dotnet\.js)$/, (route) =>
      ++attempts === 1 ? route.fulfill({ status: 503, body: '' }) : route.continue(),
    );
    await selectPreset(page, 'PS11');
    await page.locator('#retry-game:enabled').waitFor();
    assert.match((await page.locator('#app-status').textContent()) ?? '', /計算に必要なデータを読み込めませんでした/);
    await page.locator('#retry-game').click();
    await page.locator('#duel-open').waitFor();
    assert.equal(attempts, 2);
    assert.equal(await page.locator('#preset-select').getAttribute('data-current-preset'), 'PS11');
  } finally {
    await browser?.close();
    await server.close();
  }
});
