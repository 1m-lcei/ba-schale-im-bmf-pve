import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { createServer } from 'vite';
import type { Board } from '../src/model';
import { loadAchievementDefinitions } from '../tools/achievements';
import { readAchievements, storedAchievementRecord } from './achievement-storage';

declare global {
  interface Window {
    achievementNotifications: number[];
    restoreAchievementWrites: () => void;
  }
}

const project = resolve(fileURLToPath(new URL('..', import.meta.url)));
const artifacts = resolve(project, 'artifacts/achievements-e2e');
const definitions = loadAchievementDefinitions('build');
const ids = definitions.map(({ id }) => id).sort((a, b) => a - b);
const board: Board = [
  { kind: 0, cells: [0, 1] },
  { kind: 0, cells: [2, 3] },
  { kind: 0, cells: [4, 5] },
  { kind: 1, cells: [9, 10, 18, 19] },
  { kind: 1, cells: [11, 12, 20, 21] },
  { kind: 1, cells: [13, 14, 22, 23] },
  { kind: 1, cells: [15, 16, 24, 25] },
  { kind: 2, cells: [27, 28, 29, 30, 36, 37, 38, 39] },
];
const occupied = board.flatMap(({ cells }) => cells);
const empty = Array.from({ length: 45 }, (_, cell) => cell).filter((cell) => !occupied.includes(cell));
// Only board sampling is fixed; CPU decisions still use the real Worker and WASM runner.
const fixtureModule = `export { recommend, resetSolver } from '/src/solver-client.ts?real';
export async function sample() { return ${JSON.stringify(board)}; }`;

async function earnedIds(page: Page): Promise<number[]> {
  const saved = await readAchievements(page);
  return ids.filter((id) => saved[id] === true);
}

async function openAchievements(page: Page): Promise<void> {
  await page.locator('#top-menu summary').click();
  await page.locator('#open-achievements').click();
  await page.locator('.achievement').first().waitFor();
}

async function play(page: Page, path: number[], previousOpenings = 0): Promise<number> {
  for (const [index, cell] of path.entries()) {
    if (await page.locator('.result-title').count()) return index;
    const target = page.locator(`#player-board [data-cell="${cell}"]`);
    if (await target.evaluate((element) => element.classList.contains('item-known'))) {
      await page.locator('#duel-recover').click();
    } else {
      await target.click();
      await page.locator('#duel-open').click();
    }
    await page.waitForFunction(
      (count) => document.querySelector('.stat-line .stat strong')?.firstChild?.textContent?.trim() === String(count),
      previousOpenings + index + 1,
    );
    assert.ok(await target.evaluate((element) => element.matches('.item-open, .empty')), `cell ${cell} did not open`);
    assert.equal((await page.locator('.message.error').allTextContents()).join(''), '');
  }
  return path.length;
}

async function nextDuel(page: Page): Promise<void> {
  await page.locator('#next-game').click();
  await page.locator('#duel-open').waitFor();
}

test('all six achievements unlock through play, notify once, and survive reload', { timeout: 360_000 }, async () => {
  await mkdir(artifacts, { recursive: true });
  await Promise.all(
    ['results.json', 'all-earned.png', 'failure.png', 'trace.zip'].map((name) =>
      rm(resolve(artifacts, name), { force: true }),
    ),
  );
  const server = await createServer({ root: project, server: { host: '127.0.0.1', port: 0 } });
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  try {
    await server.listen();
    const address = server.httpServer?.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
    await context.tracing.start({ screenshots: true, snapshots: true });
    page = await context.newPage();
    page.setDefaultTimeout(30_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(() => {
      window.achievementNotifications = [];
      new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          const ticker = mutation.target as HTMLElement;
          if (ticker.id === 'achievement-ticker')
            window.achievementNotifications.push(Number(ticker.dataset.achievementId));
        }
      }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-achievement-id'] });
    });
    await page.route('**/src/solver-client.ts*', (route) => {
      if (new URL(route.request().url()).searchParams.has('real')) return route.continue();
      return route.fulfill({ contentType: 'text/javascript', body: fixtureModule });
    });
    await page.clock.install();
    await page.goto(base, { waitUntil: 'networkidle' });
    assert.equal(await page.locator('#preset-select').getAttribute('data-current-preset'), 'PS20');
    assert.deepEqual(ids, [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(await earnedIds(page), []);
    await openAchievements(page);
    assert.equal(await page.locator('.achievement.earned').count(), 0);
    const petDefinition = definitions.find(({ id }) => id === 2);
    assert.ok(petDefinition);
    assert.equal(
      await page.locator('.achievement small').nth(definitions.indexOf(petDefinition)).textContent(),
      petDefinition.description,
    );
    await page.keyboard.press('Escape');
    await page.locator('#duel-tab').click();
    await page.locator('#duel-open').waitFor();
    await page.locator('#pet-perotei').focus();
    for (let stroke = 0; stroke < 5; stroke++) await page.keyboard.press(stroke % 2 ? 'ArrowLeft' : 'ArrowRight');
    assert.deepEqual(await earnedIds(page), [], 'five strokes must not earn the pet achievement');
    await page.keyboard.press('ArrowLeft');
    await page.locator('#achievement-ticker[data-achievement-id="2"]').waitFor();
    assert.deepEqual(await earnedIds(page), [2]);
    const badge = page.getByRole('img', { name: '全実績を達成', includeHidden: true });
    assert.equal(await badge.isVisible(), false);

    // Learn the CPU's completion count from a real losing duel and the result UI.
    await play(page, [...empty, ...occupied]);
    assert.match((await page.locator('.result-title').textContent()) ?? '', /ペロ帝の勝ち/);
    assert.deepEqual(await earnedIds(page), [1, 2]);
    await page.locator('#toggle-cpu').click();
    const cpuTurns = await page.locator('.cpu-board [aria-label*="手目"]').count();
    assert.ok(cpuTurns > 31 && cpuTurns < 45, `fixture must leave room for 31-opening and narrow wins: ${cpuTurns}`);

    await nextDuel(page);
    assert.equal(await play(page, occupied), 30);
    assert.match((await page.locator('.result-title').textContent()) ?? '', /あなたの勝ち/);
    assert.deepEqual(await earnedIds(page), [1, 2, 3], '30 openings and one win must not earn IDs 4 or 6');

    await nextDuel(page);
    assert.equal(await play(page, [empty[0], ...occupied]), 31);
    assert.match((await page.locator('.result-title').textContent()) ?? '', /あなたの勝ち/);
    assert.deepEqual(await earnedIds(page), cpuTurns === 32 ? ids : [1, 2, 3, 4, 6]);
    assert.equal((await readAchievements(page)).winStreak, 2);

    await nextDuel(page);
    assert.equal(await play(page, [...empty.slice(0, cpuTurns - occupied.length - 1), ...occupied]), cpuTurns - 1);
    assert.match((await page.locator('.result-title').textContent()) ?? '', /あなたの勝ち/);
    await page.locator('#toggle-cpu').click();
    assert.equal(await page.locator('.cpu-board .item-open').count(), occupied.length - 1);
    assert.deepEqual(await earnedIds(page), ids);
    await badge.waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.querySelector<HTMLImageElement>('#achievement-badge')?.naturalWidth);
    await page.clock.runFor(30_000);
    const notifications = await page.evaluate(() => window.achievementNotifications);
    assert.deepEqual(
      [...notifications].sort((a, b) => a - b),
      ids,
      'each achievement must notify exactly once',
    );
    assert.equal(await page.locator('#achievement-ticker').isVisible(), false);
    await openAchievements(page);
    for (const [index, entry] of definitions.entries()) {
      const card = page.locator('.achievement').nth(index);
      assert.equal(await card.locator(`.trophy-svg.${entry.medal}`).count(), 1);
      assert.ok(await card.getByText(entry.name).isVisible());
      assert.ok(
        await card
          .locator('small')
          .filter({ hasText: entry.unlockedDescription ?? entry.description })
          .isVisible(),
      );
      assert.ok(((await card.getAttribute('aria-label')) ?? '').includes('獲得済み'));
    }
    await page.screenshot({ path: resolve(artifacts, 'all-earned.png') });
    await page.reload({ waitUntil: 'networkidle' });
    assert.deepEqual(await earnedIds(page), ids);
    assert.equal(await badge.isVisible(), false);
    await page.locator('#duel-tab').click();
    await badge.waitFor({ state: 'visible' });
    await page.locator('#helper-tab').click();
    await badge.waitFor({ state: 'hidden' });
    await page.clock.runFor(30_000);
    assert.deepEqual(
      await page.evaluate(() => window.achievementNotifications),
      [],
      'reload must not replay notifications',
    );
    await openAchievements(page);
    assert.equal(await page.locator('.achievement.earned').count(), ids.length);
    const saved = await storedAchievementRecord(page);
    assert.ok(saved);
    assert.doesNotMatch(saved, /true|false|winStreak/);
    const [payload, checksum] = saved.split('.');
    const json = atob(payload);
    const edited = btoa(JSON.stringify({ ...JSON.parse(json), winStreak: 999 }));
    for (const record of [`${edited}.${checksum}`, json, null]) {
      await storedAchievementRecord(page, record);
      await page.reload({ waitUntil: 'networkidle' });
      assert.deepEqual(await earnedIds(page), []);
      assert.equal((await readAchievements(page)).winStreak, 0);
      await openAchievements(page);
      assert.equal(await page.locator('.achievement.earned').count(), 0);
    }
    assert.deepEqual(errors, []);
    await writeFile(
      resolve(artifacts, 'results.json'),
      JSON.stringify({ earnedIds: ids, notifications, cpuTurns, winningOpenings: [30, 31, cpuTurns - 1] }, null, 2),
    );
  } catch (error) {
    await page?.screenshot({ path: resolve(artifacts, 'failure.png'), fullPage: true }).catch(() => {});
    throw error;
  } finally {
    try {
      await context?.tracing.stop({ path: resolve(artifacts, 'trace.zip') });
    } finally {
      try {
        await browser?.close();
      } finally {
        await server.close();
      }
    }
  }
});

test('overlapping duels preserve medals and serialize win streaks across tabs', { timeout: 240_000 }, async () => {
  const server = await createServer({ root: project, server: { host: '127.0.0.1', port: 0 } });
  let browser: Browser | undefined;
  try {
    await server.listen();
    const address = server.httpServer?.address();
    assert.ok(address && typeof address !== 'string');
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      reducedMotion: 'reduce',
    });
    context.setDefaultTimeout(15_000);
    // A fixed CPU path makes both tabs reach a winning final turn together.
    await context.route('**/src/solver-client.ts', (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: `export const sample = () => ${JSON.stringify(board)};
export const resetSolver = () => {};
export const recommend = ({ opened }) => ({ valid: true, cell: ${JSON.stringify([...empty, ...occupied])}.find(cell => !opened.includes(cell)) });`,
      }),
    );
    const pages = await Promise.all([context.newPage(), context.newPage()]);
    const [first, second] = pages;
    await Promise.all(
      pages.map(async (page) => {
        await page.goto(`http://127.0.0.1:${address.port}`);
        await page.locator('#duel-tab').click();
        await page.locator('#duel-open').waitFor();
      }),
    );
    await openAchievements(second);
    assert.deepEqual(await earnedIds(second), []);
    assert.equal(await storedAchievementRecord(second), undefined);
    await first.locator('#pet-perotei').focus();
    for (let stroke = 0; stroke < 6; stroke++) await first.keyboard.press(stroke % 2 ? 'ArrowLeft' : 'ArrowRight');
    await first.locator('#achievement-ticker[data-achievement-id="2"]').waitFor();
    const petCard = definitions.findIndex(({ id }) => id === 2) + 1;
    await second.locator(`.achievement.earned:nth-child(${petCard})`).waitFor();
    await second.keyboard.press('Escape');
    await play(second, occupied.slice(0, 1));
    assert.deepEqual(await earnedIds(first), [2], 'an ordinary turn in the other duel preserves the medal');
    assert.equal(await second.locator('#achievement-ticker').getAttribute('data-achievement-id'), null);
    await first.bringToFront();
    await play(first, occupied.slice(0, -1));
    await second.bringToFront();
    await play(second, occupied.slice(1, -1), 1);
    // Deliver both final openings together, including to the background tab.
    await Promise.all(pages.map((page) => page.locator('#duel-recover').dispatchEvent('click')));
    await Promise.all(pages.map((page) => page.locator('.result-title').waitFor()));
    for (const page of pages) {
      assert.match((await page.locator('.result-title').textContent()) ?? '', /あなたの勝ち/);
      assert.deepEqual(await earnedIds(page), [1, 2, 3, 6]);
      assert.equal((await readAchievements(page)).winStreak, 2);
    }
    await nextDuel(first);
    await openAchievements(first);
    assert.equal(await first.locator('.achievement.earned').count(), 4);
    await second.reload();
    assert.equal((await readAchievements(second)).winStreak, 2);
    const simultaneousWins = 40;
    await Promise.all(
      pages.map((page) =>
        page.evaluate(async (count) => {
          const moduleUrl = '/src/achievement-storage.ts';
          const { achievementStore } = await import(/* @vite-ignore */ moduleUrl);
          await Promise.all(Array.from({ length: count }, () => achievementStore.record([1, 3], 'win')));
        }, simultaneousWins),
      ),
    );
    for (const page of pages) {
      await page.reload();
      assert.equal((await readAchievements(page)).winStreak, 2 + pages.length * simultaneousWins);
    }
    // Hold two writes offline while the other tab records another win.
    const fallback = await first.evaluate(async () => {
      const moduleUrl = '/src/achievement-storage.ts';
      const { achievementStore } = await import(/* @vite-ignore */ moduleUrl);
      const onUpdate = achievementStore.onUpdate;
      window.achievementNotifications = [];
      achievementStore.onUpdate = (earned: number[], committed: boolean) => {
        window.achievementNotifications.push(...earned);
        onUpdate(earned, committed);
      };
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) {
        const write = put.call(this, value, key);
        write.onsuccess = () => this.transaction.abort();
        return write;
      };
      window.restoreAchievementWrites = () => {
        IDBObjectStore.prototype.put = put;
      };
      const earned = await Promise.all([achievementStore.record([4], 'win'), achievementStore.record([5], 'win')]);
      return { earned, snapshot: await achievementStore.read() };
    });
    assert.deepEqual(fallback.earned, [[4], [5]]);
    assert.equal(fallback.snapshot.winStreak, 4 + pages.length * simultaneousWins);
    assert.ok(await first.locator('#achievement-save-notice').isVisible());
    assert.deepEqual(await earnedIds(second), [1, 2, 3, 6]);
    await second.evaluate(async () => {
      const moduleUrl = '/src/achievement-storage.ts';
      const { achievementStore } = await import(/* @vite-ignore */ moduleUrl);
      await achievementStore.record([], 'win');
    });
    await first.evaluate(() => window.restoreAchievementWrites());
    await openAchievements(first);
    await first.locator('#achievement-save-notice').waitFor({ state: 'hidden' });
    assert.equal(await first.locator('.achievement.earned').count(), 6);
    assert.deepEqual(await first.evaluate(() => window.achievementNotifications), [4, 5]);
    for (const page of pages) {
      await page.reload();
      assert.deepEqual(await earnedIds(page), ids);
      assert.equal((await readAchievements(page)).winStreak, 5 + pages.length * simultaneousWins);
      assert.equal(await page.locator('#achievement-ticker').getAttribute('data-achievement-id'), null);
    }
    await storedAchievementRecord(first, null);
    const streaks = await first.evaluate(async () => {
      const moduleUrl = '/src/achievement-storage.ts';
      const { AchievementStore } = await import(/* @vite-ignore */ moduleUrl);
      const local = new AchievementStore();
      const other = new AchievementStore();
      const notifications: number[] = [];
      local.onUpdate = (earned: number[]) => notifications.push(...earned);
      const offlineWin = async () => {
        const open = indexedDB.open;
        indexedDB.open = () => {
          throw new Error('Storage unavailable for one operation');
        };
        try {
          await local.record([], 'win');
          return local.snapshot[6];
        } finally {
          indexedDB.open = open;
        }
      };
      await local.record([], 'win');
      await other.record([], 'loss');
      const provisional = await offlineWin();
      const afterLoss = await local.read();
      await local.record([], 'draw');
      await other.record([], 'win');
      await offlineWin();
      const afterWin = await local.read();
      await local.read();
      return { provisional, afterLoss, afterWin, notifications };
    });
    assert.equal(streaks.provisional, false);
    assert.equal(streaks.afterLoss[6], false);
    assert.equal(streaks.afterLoss.winStreak, 1);
    assert.equal(streaks.afterWin[6], true);
    assert.equal(streaks.afterWin.winStreak, 2);
    assert.deepEqual(streaks.notifications, [6]);
    await context.close();
  } finally {
    await browser?.close();
    await server.close();
  }
});
