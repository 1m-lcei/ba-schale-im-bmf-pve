import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer } from 'vite';
import type { Board, PublicState } from '../src/model';
import { Game } from '../src/game';
import { getPreset } from '../src/presets';
import { loadAchievementDefinitions } from '../tools/achievements';
import { readAchievements } from './achievement-storage';
import { renderedText } from './rendered-text';
import { startTestServer } from './test-server';

declare global {
  interface Window {
    recommendCalls: number;
    solverInteraction: {
      requests: { state: PublicState; presetId: string }[];
      holdNext: boolean;
      finish?: (error?: string) => void;
    };
  }
}

const project = resolve(fileURLToPath(new URL('..', import.meta.url)));
const screenshots = resolve(project, 'artifacts/browser-tool');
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
const occupied = board.flatMap((item) => item.cells);
const empty = Array.from({ length: 45 }, (_, cell) => cell).filter((cell) => !occupied.includes(cell));
const ACHIEVEMENTS = loadAchievementDefinitions('build');
const indexById = Object.fromEntries(ACHIEVEMENTS.map(({ id }, index) => [id, index]));
const achievementCard = (page: Page, id: number) =>
  page.locator('#achievements-dialog .achievement').nth(indexById[id]);
const fixtureModule = `import { recommend as compute, resetSolver } from '/src/solver-client.ts?real';
export { resetSolver };
window.recommendCalls = 0;
export async function recommend(state, presetId) { window.recommendCalls++; await new Promise(resolve => setTimeout(resolve, 80)); return compute(state, presetId); }
export async function sample() { return ${JSON.stringify(board)}; }`;

async function fixBoard(page: Page): Promise<void> {
  await page.route('**/src/solver-client.ts*', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname !== '/src/solver-client.ts' || url.searchParams.has('real')) return route.continue();
    return route.fulfill({ status: 200, contentType: 'text/javascript', body: fixtureModule });
  });
}

test('solver retries preserve the board, display error text, and return keyboard focus', {
  timeout: 60_000,
}, async () => {
  const server = await createServer({ root: project, server: { host: '127.0.0.1', port: 0 } });
  let browser: Browser | undefined;
  try {
    await server.listen();
    const address = server.httpServer?.address();
    assert.ok(address && typeof address !== 'string');
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage();
    await page.route('**/src/solver-client.ts*', (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: `
          import { SolverError } from '/src/solver-error.ts';
          const fixture = window.solverInteraction = { requests: [], holdNext: false };
          function work(result) {
            if (!fixture.holdNext) return Promise.resolve(result);
            fixture.holdNext = false;
            return new Promise((resolve, reject) => {
              fixture.finish = error => {
                fixture.finish = undefined;
                if (error) reject(new SolverError('PS20-G10-d4.book.json', error));
                else resolve(result);
              };
            });
          }
          export function recommend(state, presetId) {
            fixture.requests.push({ state, presetId });
            return work({ cell: ${JSON.stringify(occupied)}.find(cell => !state.opened.includes(cell)), valid: true });
          }
          export const sample = () => work(${JSON.stringify(board)});
          export const resetSolver = () => {};
        `,
      }),
    );
    const hold = () =>
      page.evaluate(() => {
        window.solverInteraction.holdNext = true;
      });
    const finish = async (error?: string) => {
      await page.waitForFunction(() => Boolean(window.solverInteraction.finish));
      await page.evaluate((detail) => window.solverInteraction.finish?.(detail), error);
    };
    const assertFocus = (selector: string) =>
      page.waitForFunction((target) => document.activeElement?.matches(target), selector, { timeout: 2000 });
    const press = (selector: string) => page.locator(selector).press('Enter');
    const detail = `読み込み <盤面> & "候補" '再試行' &lt;文字&gt;`;

    await page.goto(`http://127.0.0.1:${address.port}`);
    await page.locator('.recommend-card[aria-busy="false"]').waitFor();
    await hold();
    await page.locator('#preset-select').focus();
    await page.keyboard.press('Tab');
    await assertFocus('#player-board [data-cell="0"]');
    for (const key of ['ArrowLeft', 'ArrowUp']) await page.keyboard.press(key);
    await assertFocus('#player-board [data-cell="0"]');
    for (let i = 0; i < 9; i++) await page.keyboard.press('ArrowRight');
    await assertFocus('#player-board [data-cell="8"]');
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
    await assertFocus('#player-board [data-cell="44"]');
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowUp');
    for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowLeft');
    assert.equal(await page.locator('#player-board [aria-pressed="true"]').count(), 0);
    await page.keyboard.press('Space');
    await assertFocus('#player-board [data-cell="6"][tabindex="0"]');
    await page.keyboard.press('Tab');
    await assertFocus('#cancel-draft');
    await page.keyboard.press('Shift+Tab');
    await assertFocus('#player-board [data-cell="6"]');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await assertFocus('#helper-confirm');
    await page.keyboard.press('Enter');
    await assertFocus('#player-board [data-cell="6"][tabindex="0"]');
    await finish(detail);
    const helperMessage = page.locator('[aria-labelledby="input-title"] .message.error');
    assert.equal(await helperMessage.textContent(), detail);
    assert.equal(await page.locator('#app-status').textContent(), detail);
    assert.deepEqual(await openedCells(page), [6]);
    await hold();
    await press('#retry-advice');
    assert.equal(await page.locator('#retry-advice').isDisabled(), true);
    await assertFocus('#retry-advice');
    await page.keyboard.press('Enter');
    assert.deepEqual(
      await page.evaluate(() => window.solverInteraction.requests),
      [[], [6], [6]].map((opened) => ({ state: { opened, items: [] }, presetId: 'PS20' })),
    );
    await finish();
    await page.locator('#player-board [data-cell="0"].recommended').waitFor();
    assert.deepEqual(await openedCells(page), [6]);
    await press('#undo');
    assert.deepEqual(await openedCells(page), []);
    assert.equal(await page.locator('#undo').isDisabled(), true);

    await hold();
    await press('#duel-tab');
    await finish(detail);
    assert.equal(await page.locator('.main-stack .input-help[data-announcement]').textContent(), detail);
    await hold();
    await press('#retry-game');
    await assertFocus('#duel-progress');
    await finish(detail);
    await assertFocus('#retry-game');
    await page.keyboard.press('Enter');
    await assertFocus('#player-board [data-cell="0"]');
    await page.keyboard.press('Enter');

    await hold();
    await page.keyboard.press('Tab');
    await assertFocus('#duel-open');
    await page.keyboard.press('Enter');
    await assertFocus('#duel-progress');
    await finish(detail);
    await assertFocus('#duel-open');
    assert.equal(await page.locator('.duel-actions + .message').textContent(), detail);
    assert.deepEqual(await openedCells(page), []);
    await page.keyboard.press('Enter');
    await assertFocus('#player-board [data-cell="1"]');
    await press('#duel-recover');
    await assertFocus('#player-board [data-cell="2"]');

    await hold();
    await press('#player-board [data-cell="6"]');
    await press('#duel-open');
    await assertFocus('#duel-progress');
    await page.keyboard.press('Tab');
    await assertFocus('#pet-perotei');
    await finish();
    await page.locator('#player-board [data-cell="6"].empty').waitFor();
    await assertFocus('#pet-perotei');

    for (const cell of occupied.slice(2, -1)) await selectAndOpen(page, cell);
    await assertFocus('#duel-result');
    assert.equal(await page.locator('#duel-result').textContent(), 'ペロ帝の勝ち！');
    await press('#continue');
    await assertFocus('#duel-recover');
    await page.keyboard.press('Enter');
    await assertFocus('#duel-result');
    assert.deepEqual(
      (await openedCells(page)).sort((a, b) => a - b),
      [...occupied, 6].sort((a, b) => a - b),
    );

    await hold();
    await press('#next-game');
    await assertFocus('#duel-progress');
    await finish(detail);
    await assertFocus('#next-game');
    assert.equal(await page.locator('.result-card .message').textContent(), detail);
    await page.keyboard.press('Enter');
    await assertFocus('#player-board [data-cell="0"]');
    assert.deepEqual(await openedCells(page), []);
  } finally {
    await browser?.close();
    await server.close();
  }
});

test('touch drags record helper rectangles and scroll both duel boards', { timeout: 45_000 }, async () => {
  await using server = await startTestServer(project);
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 640 }, isMobile: true, hasTouch: true });
    await page.route('**/src/solver-client.ts*', (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: `export const resetSolver = () => {};
          export const sample = async () => ${JSON.stringify(board)};
          export const recommend = async (state) => ({ cell: ${JSON.stringify(occupied)}.find(cell => !state.opened.includes(cell)), valid: true });`,
      }),
    );
    await page.goto(server.url);
    await page.locator('.recommend-card[aria-busy="false"]').waitFor();
    const touch = await page.context().newCDPSession(page);
    const drag = async (selector: string, from: number, to: number) => {
      const board = page.locator(selector);
      await board.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const start = await board.locator(`[data-cell="${from}"]`).boundingBox();
      const end = await board.locator(`[data-cell="${to}"]`).boundingBox();
      assert.ok(start && end);
      const initialScroll = await page.evaluate(() => scrollY);
      const x = start.x + start.width / 2;
      const y = start.y + start.height / 2;
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let step = 1; step <= 4; step++) {
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: x + ((end.x - start.x) * step) / 4, y: y + ((end.y - start.y) * step) / 4 }],
        });
      }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      return initialScroll;
    };
    await drag('#player-board', 10, 20);
    assert.equal(await page.locator('#player-board .draft').count(), 4);
    await page.locator('#duel-tab').click();
    await page.locator('#duel-open').waitFor();
    const playerScroll = await drag('#player-board', 40, 4);
    await page.waitForFunction((start) => scrollY > start + 20, playerScroll);
    assert.equal(await page.locator('#player-board [aria-pressed="true"]').count(), 0);
    assert.deepEqual(await openedCells(page), []);
    await page.locator('#player-board [data-cell="0"]').tap();
    assert.equal(await page.locator('#player-board [data-cell="0"]').getAttribute('aria-pressed'), 'true');
    await page.locator('#duel-open').tap();
    for (const cell of occupied.slice(1)) await selectAndOpen(page, cell);
    await page.locator('#toggle-cpu').tap();
    const cpuScroll = await drag('.cpu-board', 4, 40);
    await page.waitForFunction((start) => scrollY < start - 20, cpuScroll);
  } finally {
    await browser.close();
  }
});

async function closeAchievements(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await page.locator('#achievements-dialog').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.id === 'menu-summary');
}

async function openedCells(page: Page): Promise<number[]> {
  return page
    .locator('#player-board [data-cell].item-open, #player-board [data-cell].empty')
    .evaluateAll((cells) => cells.map((cell) => Number((cell as HTMLElement).dataset.cell)));
}

async function assertBoardGeometry(page: Page, adjacentDominos = false): Promise<void> {
  const layout = await page.locator('#player-board').evaluate((board) => {
    const rect = (element: Element) => {
      const bounds = element.getBoundingClientRect();
      return { left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom, width: bounds.width };
    };
    return {
      cells: Array.from(board.querySelectorAll('[data-cell]'), rect),
      boundaries: Array.from(board.querySelectorAll('.item-boundary'), rect),
    };
  });
  assert.equal(layout.cells.length, 45);
  const columns = layout.cells.slice(0, 9).map((cell) => cell.left);
  const rows = [0, 9, 18, 27, 36].map((cell) => layout.cells[cell].top);
  for (let cell = 0; cell < 45; cell++) {
    assert.ok(Math.abs(layout.cells[cell].left - columns[cell % 9]) < 2, `cell ${cell} moved from its column`);
    assert.ok(Math.abs(layout.cells[cell].top - rows[Math.floor(cell / 9)]) < 2, `cell ${cell} moved from its row`);
    assert.ok(Math.abs(layout.cells[cell].width - layout.cells[0].width) < 2, `cell ${cell} changed width`);
  }
  if (!adjacentDominos) return;
  assert.equal(layout.boundaries.length, 3);
  for (let item = 0; item < 3; item++) {
    const boundary = layout.boundaries[item];
    const first = layout.cells[item * 2];
    const last = layout.cells[item * 2 + 1];
    assert.ok(
      Math.abs(boundary.left - first.left) < 4 && Math.abs(boundary.right - last.right) < 4,
      `domino ${item} outline must match its own two cells`,
    );
    assert.ok(Math.abs(boundary.top - first.top) < 4 && Math.abs(boundary.bottom - first.bottom) < 4);
  }
}

async function selectAndOpen(page: Page, cell: number): Promise<number> {
  const before = await openedCells(page);
  const known = await page
    .locator('#player-board [data-cell].item-known')
    .evaluateAll((cells) => cells.map((entry) => Number((entry as HTMLElement).dataset.cell)));
  const found = await page
    .locator('.stat-line .stat strong')
    .nth(1)
    .evaluate((stat) => Number(stat.firstChild?.textContent));
  const recover = known.length > 0 && (found === 8 || cell === Math.min(...known));
  if (recover) {
    await page.locator('#duel-recover').click();
  } else {
    assert.ok(found < 8, 'unknown cells cannot be opened after all items are found');
    await page.locator(`#player-board [data-cell="${cell}"]`).click();
    await page.locator('#duel-open').click();
  }
  await page.waitForFunction(
    (expected) =>
      document.querySelector('.stat-line .stat strong')?.firstChild?.textContent?.trim() === String(expected),
    before.length + 1,
  );
  const difference = (await openedCells(page)).filter((opened) => !before.includes(opened));
  assert.equal(difference.length, 1, 'one player cell opens per action');
  if (recover) assert.ok(known.includes(difference[0]), 'recovery opens a publicly known cell');
  else assert.equal(difference[0], cell);
  assert.equal(
    await page.getByText('現在の手数', { exact: true }).locator('+ dd').textContent(),
    String(before.length + 1),
  );
  return difference[0];
}

async function cpuPath(page: Page): Promise<number[]> {
  const game = new Game(board, getPreset('PS20'));
  const path: number[] = [];
  const decide = async (state: PublicState): Promise<number> =>
    page.evaluate(async (state) => {
      const moduleUrl = '/src/solver-client.ts?real';
      const solver = await import(/* @vite-ignore */ moduleUrl);
      const move = await solver.recommend(state, 'PS20');
      if (move.cell === null) throw new Error('Expected a CPU move');
      return move.cell;
    }, state);
  while (game.result === 'playing') {
    const state = game.cpu;
    const cell =
      state.items
        .flatMap((item) => item.cells)
        .filter((cell) => !state.opened.includes(cell))
        .sort((a, b) => a - b)[0] ?? (await decide(state));
    path.push(cell);
    await game.open(cell, decide);
  }
  assert.equal(game.result, 'draw');
  return path;
}

test('fixed-board duel UI settles win, draw and loss, reveals only after result, and persists medals', {
  timeout: 360_000,
}, async () => {
  const petEntry = ACHIEVEMENTS[indexById[2]];
  const unlockedPetDescription = petEntry.unlockedDescription ?? petEntry.description;
  const medalNames = { bronze: '銅', silver: '銀', gold: '金' };
  await mkdir(screenshots, { recursive: true });
  await using server = await startTestServer(project);
  const base = server.url;
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    page.setDefaultTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await fixBoard(page);
    await page.goto(base, { waitUntil: 'networkidle' });
    const path = await cpuPath(page);
    assert.ok(path.length > 31, 'fixture leaves room for win and narrow-win scenarios');
    const modeColors = await page
      .locator('.mode-button')
      .evaluateAll((buttons) => buttons.map((button) => getComputedStyle(button).backgroundColor));
    assert.equal(await page.locator('#pet-perotei').count(), 0, 'helper mode has no pet control');
    const helperCalls = await page.evaluate(() => window.recommendCalls);
    await page.locator('#duel-tab').click();
    await page.locator('#duel-open').waitFor();
    assert.equal(await page.locator('.rival-name').textContent(), 'ペロ帝');
    assert.equal(await page.locator('.rival-line').textContent(), '「対戦よろしくお願いしますペロ」');
    assert.equal(await page.locator('.rival-banner .mascot .crest').isVisible(), true);
    assert.equal(await page.locator('.rival-banner .mascot .eyes i').count(), 2);
    const pet = page.locator('#pet-perotei');
    assert.equal(await pet.getAttribute('aria-label'), 'ペロ帝');
    assert.equal(await pet.getAttribute('title'), null);
    assert.equal(await renderedText(pet), '');
    const idlePetStyle = await pet.evaluate((button) => {
      const style = getComputedStyle(button);
      return [style.backgroundColor, style.cursor];
    });
    const idleOutline = await pet.locator('.mascot-head').evaluate((head) => getComputedStyle(head).transform);
    assert.equal(await pet.isEnabled(), true);
    const petBox = await pet.boundingBox();
    assert.ok(petBox);
    const x = petBox.x + petBox.width / 2;
    const y = petBox.y + petBox.height / 2;
    const earnedPet = async () => (await readAchievements(page))[2];
    await page.mouse.move(x, y);
    assert.deepEqual(
      await pet.evaluate((button) => {
        const style = getComputedStyle(button);
        return [style.backgroundColor, style.cursor];
      }),
      idlePetStyle,
      'hover gives no visual hint',
    );
    assert.equal(idlePetStyle[1], 'default');
    await pet.click();
    assert.notEqual(await earnedPet(), true, 'hover and click do not award the achievement');
    assert.equal(await page.locator('#pet-feedback, .pet-heart, .pet-nuzzle').count(), 0);
    const beforePet = await openedCells(page);
    const roundBeforePet = await page.locator('.stat-line .stat strong').nth(2).textContent();
    const callsBeforePet = await page.evaluate(() => window.recommendCalls);
    await page.mouse.move(x, y);
    await page.mouse.down();
    assert.equal(await pet.evaluate((button) => button.classList.contains('petting')), true);
    await page.mouse.move(x + 30, y);
    await page.mouse.move(x + 33, y);
    await page.mouse.move(x + 30, y);
    assert.notEqual(await earnedPet(), true, 'one-way motion and jitter are insufficient');
    const facePosition = await pet.evaluate((button) => [
      button.style.getPropertyValue('--pet-face-x'),
      button.style.getPropertyValue('--pet-face-y'),
      button.style.getPropertyValue('--pet-face-angle'),
    ]);
    assert.ok(
      facePosition.some((value) => value && parseFloat(value) !== 0),
      'face follows the pointer',
    );
    await page.waitForFunction((idle) => {
      const head = document.querySelector('#pet-perotei .mascot-head');
      return head && getComputedStyle(head).transform !== idle;
    }, idleOutline);
    assert.equal(await pet.locator('.mascot-face .eyes i').count(), 2);
    assert.deepEqual(
      await pet
        .locator('.mascot-face .eyes i')
        .first()
        .evaluate((eye) => {
          const style = getComputedStyle(eye);
          return [style.width, style.height];
        }),
      ['7px', '10px'],
    );
    await page.mouse.up();
    assert.equal(await pet.evaluate((button) => button.classList.contains('petting')), false);
    await page.mouse.move(x, y);
    await page.mouse.down();
    const outsideX = petBox.x + petBox.width + 16;
    const outsideY = petBox.y + petBox.height + 12;
    for (let i = 0; i < 5; i++) await page.mouse.move(i % 2 === 0 ? outsideX : x, outsideY);
    assert.equal(await pet.evaluate((button) => button.classList.contains('petting')), true);
    assert.notEqual(await earnedPet(), true, 'five legs are insufficient');
    await page.mouse.move(x, outsideY);
    await page.locator('#achievement-ticker[data-achievement-id="2"]').waitFor();
    assert.equal(await earnedPet(), true, 'three round trips outside the portrait award the achievement');
    assert.match((await page.locator('#achievement-status').textContent()) ?? '', /実績を解除しました/);
    await page.mouse.up();
    assert.equal(await pet.evaluate((button) => button.classList.contains('petting')), false);
    assert.deepEqual(await openedCells(page), beforePet);
    assert.equal(await page.locator('.stat-line .stat strong').nth(2).textContent(), roundBeforePet);
    assert.equal(await page.evaluate(() => window.recommendCalls), callsBeforePet);
    assert.doesNotMatch(await renderedText(page.locator('.preset-picker')), /マス|戦略/);
    const inventory = page.getByRole('region', { name: '発見した備品' });
    assert.equal(await inventory.locator('.inventory-row').count(), 3);
    assert.equal(await inventory.getByRole('heading').count(), 0);
    assert.doesNotMatch(await page.locator('body').ariaSnapshot(), /PS\d{2}|\bL08\b|\bG10\b|03 \/ OPEN|戦略/);
    assert.equal(
      await page.evaluate(() => window.recommendCalls),
      helperCalls,
      'starting a duel samples its board without requesting helper advice',
    );
    assert.equal(await page.locator('#duel-tab').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#helper-tab').getAttribute('aria-pressed'), 'false');
    assert.deepEqual(
      await page
        .locator('.mode-button')
        .evaluateAll((buttons) => buttons.map((button) => getComputedStyle(button).backgroundColor)),
      modeColors,
      'mode buttons keep their normal colors after switching',
    );
    assert.equal(await page.locator('.cpu-board').count(), 0);
    assert.equal(await page.locator('#toggle-cpu').count(), 0);
    assert.equal(await page.locator('.rival-stats, .rival-mini').count(), 0);
    await page.locator('#player-board [data-cell="0"]').click();
    await page.evaluate(() => {
      const button = document.querySelector<HTMLButtonElement>('#duel-open');
      button?.click();
      button?.click();
    });
    assert.match((await page.locator('#duel-open').textContent()) ?? '', /ペロ帝の番/);
    await page.waitForFunction(
      () => document.querySelector('.stat-line .stat strong')?.firstChild?.textContent === '1',
    );
    assert.deepEqual(await openedCells(page), [0]);
    assert.equal(await page.locator('.rival-line').textContent(), '「……」');
    assert.equal(await page.locator('.stat-line .stat strong').nth(2).textContent(), '1');
    await page.locator('#helper-tab').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#helper-tab').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#duel-tab').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('.recommend-text').isVisible(), true);
    await page.locator('#duel-tab').click();
    assert.deepEqual(await openedCells(page), [0], 'switching modes preserves the ongoing duel');
    assert.equal(await page.locator('.stat-line .stat strong').nth(2).textContent(), '1');
    assert.equal(await page.locator('.cpu-board').count(), 0);
    assert.equal(await page.locator('#player-board [data-cell="1"].item-known').count(), 1);
    assert.equal(await page.locator('#player-board [data-cell="0"].item-open').count(), 1);
    const cellStyles = await page
      .locator('#player-board [data-cell="0"], #player-board [data-cell="1"]')
      .evaluateAll((cells) =>
        cells.map((cell) => ({
          before: getComputedStyle(cell, '::before').content,
          after: getComputedStyle(cell, '::after').content,
          background: getComputedStyle(cell).backgroundColor,
          image: getComputedStyle(cell).backgroundImage,
        })),
      );
    assert.equal(cellStyles.length, 2);
    assert.ok(cellStyles.every((style) => !/[✓○]/.test(style.before + style.after)));
    assert.notEqual(cellStyles[0].background, cellStyles[1].background);
    assert.notEqual(cellStyles[1].image, 'none');
    assert.equal(await page.locator('#player-board .item-boundary.kind-0').count(), 1);
    await assertBoardGeometry(page);
    await page.screenshot({ path: resolve(screenshots, 'duel-active.png'), fullPage: true });

    await page.evaluate(() => {
      const button = document.querySelector<HTMLButtonElement>('#duel-recover');
      button?.click();
      button?.click();
    });
    await page.waitForFunction(
      () => document.querySelector('.stat-line .stat strong')?.firstChild?.textContent === '2',
    );
    assert.deepEqual(await openedCells(page), [0, 1]);
    assert.equal(await page.locator('.stat-line .stat strong').nth(2).textContent(), '2');

    let checkedRecoveryOnly = false;
    for (let i = 2; i < occupied.length; i++) {
      if (i === occupied.length - 1) {
        await page.locator('#achievement-ticker').waitFor({ state: 'hidden' });
        await page.clock.install();
      }
      await selectAndOpen(page, occupied[i]);
      if (i === 4) {
        await assertBoardGeometry(page, true);
        await page.screenshot({ path: resolve(screenshots, 'duel-adjacent-boundaries.png'), fullPage: true });
      }
      if (
        !checkedRecoveryOnly &&
        i > 0 &&
        (await page.locator('#player-board .item-open').count()) > 0 &&
        (await page.locator('.stat-line .stat strong').nth(1).textContent())?.startsWith('8')
      ) {
        checkedRecoveryOnly = true;
        assert.equal(await page.locator('#player-board [data-cell="8"]').isDisabled(), true);
        assert.equal(await page.locator('#duel-open').isDisabled(), true);
        assert.equal(await page.locator('#duel-recover').isEnabled(), true);
        assert.match((await page.locator('#duel-recover').textContent()) ?? '', /判明済みのマスを開ける/);
      }
    }
    assert.equal(checkedRecoveryOnly, true);
    assert.match((await page.locator('.result-title').textContent()) ?? '', /あなたの勝ち/);
    assert.match((await page.locator('#app-status').textContent()) ?? '', /あなたの勝ち！.*あなた 30手で全回収/s);
    assert.equal(await page.locator('.rival-line').textContent(), '「負けたペロ」');
    const ticker = page.locator('#achievement-ticker');
    assert.equal(await ticker.getAttribute('data-achievement-id'), '1');
    assert.equal(await ticker.isVisible(), true);
    assert.equal(await ticker.locator('strong').textContent(), ACHIEVEMENTS[indexById[1]].name);
    await page.screenshot({ path: resolve(screenshots, 'achievement-ticker-desktop.png'), animations: 'disabled' });
    await page.clock.runFor(4500);
    assert.equal(await ticker.getAttribute('data-achievement-id'), '3', 'simultaneous awards are queued');
    await page.clock.runFor(4500);
    assert.equal(await ticker.isVisible(), false);
    assert.match(
      (await page.locator('.result-score').textContent()) ?? '',
      /あなた 30手で全回収 ／ ペロ帝 30手時点で未回収/,
    );
    assert.doesNotMatch(await renderedText(page.locator('.rival-card')), /開封順/);
    assert.equal(await page.locator('.cpu-board').count(), 0);
    await page.screenshot({ path: resolve(screenshots, 'duel-win-hidden.png'), fullPage: true });
    await page.locator('#toggle-cpu').click();
    assert.equal(await page.locator('.cpu-board [data-cell]').count(), 45);
    assert.equal(
      await page
        .locator('.cpu-board-wrap .board-files span')
        .allTextContents()
        .then((files) => files.join('')),
      'abcdefghi',
    );
    assert.deepEqual(await page.locator('.cpu-board-wrap .board-ranks span').allTextContents(), [
      '5',
      '4',
      '3',
      '2',
      '1',
    ]);
    assert.match((await page.locator('.cpu-board [data-cell="0"]').getAttribute('aria-label')) ?? '', /^a5、/);
    assert.equal(await page.locator('.cpu-board [aria-label*="手目"]').count(), 30);
    await page.screenshot({ path: resolve(screenshots, 'duel-win-revealed.png'), fullPage: true });
    await page.locator('#top-menu summary').click();
    await page.locator('#open-achievements').click();
    assert.equal(await page.locator('#achievements-dialog').isVisible(), true);
    await achievementCard(page, 1).waitFor();
    assert.ok(((await achievementCard(page, 1).getAttribute('aria-label')) ?? '').includes('獲得済み'));
    assert.ok(((await achievementCard(page, 3).getAttribute('aria-label')) ?? '').includes('獲得済み'));
    const firstWinEntry = ACHIEVEMENTS.find((entry) => entry.id === 3);
    assert.ok(firstWinEntry);
    assert.ok(await achievementCard(page, 3).getByText(firstWinEntry.name).isVisible());
    assert.ok(((await achievementCard(page, 4).getAttribute('aria-label')) ?? '').includes('未獲得'));
    const oneMove = achievementCard(page, 5);
    const oneMoveEntry = ACHIEVEMENTS[indexById[5]];
    assert.equal(await oneMove.locator('.trophy-svg.bronze, .trophy-svg.silver, .trophy-svg.gold').count(), 0);
    assert.equal(await oneMove.getAttribute('aria-label'), `${oneMoveEntry.description}、未獲得`);
    assert.equal(await renderedText(oneMove), oneMoveEntry.description);
    const grayFill = await oneMove.locator('.trophy-svg').evaluate((trophy) => getComputedStyle(trophy).fill);
    assert.equal((await readAchievements(page)).winStreak, 1);
    await closeAchievements(page);

    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await ticker.isVisible(), false, 'saved achievements do not replay on reload');
    await page.locator('#top-menu summary').click();
    await page.locator('#open-achievements').click();
    assert.ok(((await achievementCard(page, 3).getAttribute('aria-label')) ?? '').includes('獲得済み'));
    assert.ok(((await achievementCard(page, 2).getAttribute('aria-label')) ?? '').includes('獲得済み'));
    assert.ok(await achievementCard(page, 2).getByText(unlockedPetDescription).isVisible());
    await closeAchievements(page);
    await page.locator('#duel-tab').click();
    await page.locator('#duel-open').waitFor();
    for (const [round, cell] of path.entries()) {
      assert.equal(await page.locator('.result-title').count(), 0, `draw settled before round ${round + 1}`);
      assert.equal(await selectAndOpen(page, cell), cell, `mirrored move differed in round ${round + 1}`);
    }
    assert.match((await page.locator('.result-title').textContent()) ?? '', /引き分け/);
    assert.match((await page.locator('#app-status').textContent()) ?? '', /引き分け！/);
    assert.equal(await page.locator('.rival-line').textContent(), '「引分けペロ」');
    await page.locator('#toggle-cpu').click();
    assert.equal(await page.locator('.cpu-board [aria-label*="手目"]').count(), path.length);
    assert.equal((await readAchievements(page)).winStreak, 0);
    assert.equal((await readAchievements(page))[5], false);
    await page.locator('#top-menu summary').click();
    await page.locator('#open-achievements').click();
    assert.equal(await achievementCard(page, 5).evaluate((card) => card.classList.contains('earned')), false);
    await closeAchievements(page);

    await page.locator('#next-game').click();
    await page.locator('#duel-open').waitFor();
    assert.equal(await page.locator('.rival-line').textContent(), '「対戦よろしくお願いしますペロ」');
    assert.equal((await readAchievements(page))[2], true);
    const oneMovePath = [...empty.slice(0, path.length - occupied.length - 1), ...occupied];
    assert.equal(oneMovePath.length, path.length - 1);
    for (const cell of oneMovePath) await selectAndOpen(page, cell);
    assert.match((await page.locator('.result-title').textContent()) ?? '', /あなたの勝ち/);
    assert.match(
      (await page.locator('.result-score').textContent()) ?? '',
      new RegExp(`あなた ${path.length - 1}手で全回収 ／ ペロ帝 ${path.length - 1}手時点で未回収`),
    );
    await page.locator('#toggle-cpu').click();
    assert.equal(await page.locator('.cpu-board .item-open').count(), 29, 'CPU recovered 29 of 30 item cells');
    assert.equal(await page.locator('.cpu-board [aria-label*="手目"]').count(), path.length - 1);
    await page.locator('#top-menu summary').click();
    await page.locator('#open-achievements').click();
    const earnedOneMove = achievementCard(page, 5);
    assert.equal(await earnedOneMove.evaluate((card) => card.classList.contains('earned')), true);
    assert.equal(
      await earnedOneMove.evaluate((card, medal) => card.classList.contains(medal), oneMoveEntry.medal),
      true,
    );
    assert.equal(await earnedOneMove.locator(`.trophy-svg.${oneMoveEntry.medal}`).count(), 1);
    assert.ok(
      (await earnedOneMove.getAttribute('aria-label'))?.endsWith(
        `${medalNames[oneMoveEntry.medal]}トロフィー、獲得済み`,
      ),
    );
    assert.equal(
      await earnedOneMove.textContent(),
      `${oneMoveEntry.name}${medalNames[oneMoveEntry.medal]}・${oneMoveEntry.unlockedDescription ?? oneMoveEntry.description}`,
    );
    assert.ok(((await earnedOneMove.getAttribute('aria-label')) ?? '').includes(oneMoveEntry.name));
    assert.notEqual(
      await earnedOneMove.locator('.trophy-svg').evaluate((trophy) => getComputedStyle(trophy).fill),
      grayFill,
    );
    assert.equal((await readAchievements(page))[5], true);
    await page.screenshot({ path: resolve(screenshots, 'duel-one-move-win-earned.png') });
    await closeAchievements(page);

    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('#top-menu summary').click();
    await page.locator('#open-achievements').click();
    assert.equal(await achievementCard(page, 5).evaluate((card) => card.classList.contains('earned')), true);
    await closeAchievements(page);
    await page.locator('#duel-tab').click();
    await page.locator('#duel-open').waitFor();
    const poorPath = [...empty, ...occupied];
    while ((await page.locator('.result-title').count()) === 0) {
      const current = await openedCells(page);
      const next = poorPath.find((cell) => !current.includes(cell));
      assert.ok(next !== undefined);
      await selectAndOpen(page, next);
    }
    assert.match((await page.locator('.result-title').textContent()) ?? '', /ペロ帝の勝ち/);
    assert.match((await page.locator('#app-status').textContent()) ?? '', /ペロ帝の勝ち！/);
    assert.equal(await page.locator('.rival-line').textContent(), '「勝ったペロ」');
    const cpuScore = /ペロ帝 (\d+)手/.exec((await page.locator('.result-score').textContent()) ?? '')?.[1];
    assert.ok(cpuScore);
    await page.locator('#toggle-cpu').click();
    assert.equal(await page.locator('.cpu-board [aria-label*="手目"]').count(), Number(cpuScore));
    await page.locator('#continue').click();
    while ((await openedCells(page)).length < poorPath.length) {
      const current = await openedCells(page);
      const next = poorPath.find((cell) => !current.includes(cell));
      assert.ok(next !== undefined);
      await selectAndOpen(page, next);
    }
    assert.equal(await page.locator('.result-kicker').textContent(), `対戦結果 · ${cpuScore}手で決着`);
    assert.equal(await page.locator('.cpu-board [aria-label*="手目"]').count(), Number(cpuScore));
    assert.match((await page.locator('.result-title').textContent()) ?? '', /ペロ帝の勝ち/);
    assert.match((await page.locator('.result-score').textContent()) ?? '', /あなた 45手で全回収/);
    assert.equal(await page.locator('.rival-line').textContent(), '「勝ったペロ」');
    assert.equal(errors.length, 0);
    await context.close();

    const keyboardContext = await browser.newContext({ reducedMotion: 'reduce' });
    const keyboardPage = await keyboardContext.newPage();
    await fixBoard(keyboardPage);
    await keyboardPage.goto(base, { waitUntil: 'networkidle' });
    await keyboardPage.clock.install();
    await keyboardPage.locator('#duel-tab').click();
    await keyboardPage.locator('#duel-open').waitFor();
    const keyboardPet = keyboardPage.locator('#pet-perotei');
    const keyboardEarned = async () => (await readAchievements(keyboardPage))[2];
    await keyboardPage.locator('#top-menu summary').click();
    await keyboardPage.locator('#open-achievements').click();
    const petCard = achievementCard(keyboardPage, 2);
    assert.equal(await petCard.locator('small').textContent(), petEntry.description);
    assert.equal(await petCard.getAttribute('aria-label'), `${petEntry.description}、未獲得`);
    await closeAchievements(keyboardPage);
    await keyboardPet.focus();
    for (let i = 0; i < 5; i++) await keyboardPage.keyboard.press(i % 2 ? 'ArrowLeft' : 'ArrowRight');
    assert.notEqual(await keyboardEarned(), true, 'five keyboard strokes are insufficient');
    await keyboardPage.keyboard.press('ArrowLeft');
    await keyboardPage.locator('#achievement-ticker[data-achievement-id="2"]').waitFor();
    assert.equal(await keyboardEarned(), true, 'alternating arrow keys award the achievement');
    const keyboardTicker = keyboardPage.locator('#achievement-ticker');
    assert.equal(await keyboardTicker.isVisible(), true);
    assert.equal(await keyboardTicker.getAttribute('data-achievement-id'), '2');
    assert.equal(await keyboardTicker.evaluate((element) => element.getAnimations().length), 0);
    assert.equal(await keyboardPet.evaluate((button) => button === document.activeElement), true);
    await keyboardPage.clock.runFor(4500);
    assert.equal(await keyboardTicker.isVisible(), false);
    for (let i = 0; i < 6; i++) await keyboardPage.keyboard.press(i % 2 ? 'ArrowLeft' : 'ArrowRight');
    assert.equal(await keyboardTicker.isVisible(), false, 'repeated petting does not replay the notification');
    await keyboardPage.locator('#top-menu summary').click();
    await keyboardPage.locator('#open-achievements').click();
    assert.equal(
      await petCard.locator('small').textContent(),
      `${medalNames[petEntry.medal]}・${unlockedPetDescription}`,
    );
    assert.ok(((await petCard.getAttribute('aria-label')) ?? '').includes(unlockedPetDescription));
    await keyboardPage.screenshot({ path: resolve(screenshots, 'achievements-unlocked-description.png') });
    await keyboardContext.close();

    const activationContext = await browser.newContext();
    const activationPage = await activationContext.newPage();
    await fixBoard(activationPage);
    await activationPage.goto(base, { waitUntil: 'networkidle' });
    await activationPage.locator('#duel-tab').click();
    await activationPage.locator('#duel-open').waitFor();
    const activationPet = activationPage.locator('#pet-perotei');
    const activationEarned = async () => (await readAchievements(activationPage))[2];
    await activationPet.focus();
    for (let i = 0; i < 5; i++) await activationPage.keyboard.press(i % 2 ? 'Space' : 'Enter');
    assert.notEqual(await activationEarned(), true, 'five keyboard activations are insufficient');
    await activationPage.keyboard.press('Space');
    await activationPage.locator('#achievement-ticker[data-achievement-id="2"]').waitFor();
    assert.equal(await activationEarned(), true, 'six keyboard activations award the achievement');
    await activationContext.close();

    const mobileContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      reducedMotion: 'reduce',
    });
    const mobile = await mobileContext.newPage();
    mobile.setDefaultTimeout(120_000);
    mobile.on('pageerror', (error) => errors.push(error.message));
    await fixBoard(mobile);
    await mobile.goto(base, { waitUntil: 'networkidle' });
    await mobile.locator('#top-menu summary').click();
    await mobile.locator('#open-achievements').click();
    assert.equal(await mobile.locator('#achievements-dialog').isVisible(), true);
    await achievementCard(mobile, 2).waitFor();
    await mobile.screenshot({ path: resolve(screenshots, 'mobile-trophies.png') });
    await mobile.touchscreen.tap(8, 8);
    await mobile.locator('#achievements-dialog').waitFor({ state: 'hidden' });
    await mobile.locator('#duel-tab').click();
    await mobile.locator('#duel-open').waitFor();
    const mobilePet = mobile.locator('#pet-perotei');
    await mobilePet.scrollIntoViewIfNeeded();
    const mobilePetBox = await mobilePet.boundingBox();
    assert.ok(mobilePetBox);
    const touchX = mobilePetBox.x + mobilePetBox.width / 2;
    const touchY = mobilePetBox.y + mobilePetBox.height / 2;
    const outsideTouchX = mobilePetBox.x + mobilePetBox.width + 16;
    await mobile.touchscreen.tap(touchX, touchY);
    assert.notEqual((await readAchievements(mobile))[2], true, 'a touch tap does not award the achievement');
    const touch = await mobile.context().newCDPSession(mobile);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: touchX, y: touchY }] });
    for (let i = 0; i < 6; i++) {
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: i % 2 === 0 ? outsideTouchX : touchX, y: touchY }],
      });
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await touch.detach();
    await mobile.locator('#achievement-ticker[data-achievement-id="2"]').waitFor();
    assert.equal((await readAchievements(mobile))[2], true);
    assert.deepEqual(await openedCells(mobile), []);
    const mobileTicker = mobile.locator('#achievement-ticker');
    assert.equal(await mobileTicker.isVisible(), true);
    const tickerBox = await mobileTicker.boundingBox();
    assert.ok(tickerBox && tickerBox.x >= 0 && tickerBox.x + tickerBox.width <= 390);
    await mobile.screenshot({ path: resolve(screenshots, 'achievement-ticker-mobile.png') });
    await mobile.locator('#player-board [data-cell="0"]').click();
    await mobile.locator('#duel-open').click();
    await mobile.waitForFunction(
      () => document.querySelector('.stat-line .stat strong')?.firstChild?.textContent === '1',
    );
    await assertBoardGeometry(mobile);
    assert.equal(await mobile.locator('#player-board [data-cell="1"].item-known').count(), 1);
    await mobile.locator('#duel-recover').scrollIntoViewIfNeeded();
    await mobile.screenshot({ path: resolve(screenshots, 'mobile-duel-known.png') });
    assert.equal(errors.length, 0);
    await mobileContext.close();
  } finally {
    await browser?.close();
  }
});
