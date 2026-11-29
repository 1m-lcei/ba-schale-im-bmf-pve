import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { renderedText } from './rendered-text';

const project = resolve(fileURLToPath(new URL('..', import.meta.url)));
const base = 'http://127.0.0.1:5196';
const screenshots = resolve(project, 'artifacts/browser-tool');
const storageKey = 'ba-schale-im-bmf-pve-settings';
type Theme = 'system' | 'light' | 'dark';

async function waitForServer(server: ChildProcess, url = base): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw Error(`Vite exited with ${server.exitCode}`);
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Vite is starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error('Vite did not become ready');
}

async function openApp(browser: Browser, width = 1440, blocked?: 'read' | 'write', legacyDialog = false) {
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 844 : 1000 },
    isMobile: width < 600,
    hasTouch: width < 600,
    colorScheme: 'light',
  });
  if (legacyDialog) {
    await context.addInitScript(() => {
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'closedBy');
      Reflect.deleteProperty(HTMLButtonElement.prototype, 'commandForElement');
      document.addEventListener('command', (event) => event.preventDefault(), true);
    });
  }
  if (blocked) {
    await context.addInitScript((operation) => {
      if (operation === 'read') {
        Object.defineProperty(window, 'localStorage', {
          get() {
            throw new DOMException('Storage is blocked', 'SecurityError');
          },
        });
      } else {
        Storage.prototype.setItem = () => {
          throw new DOMException('Storage is full', 'QuotaExceededError');
        };
      }
    }, blocked);
  }
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // Appearance checks do not need the expensive solver; game regression uses the real worker separately.
  await page.route('**/src/solver-client.ts*', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `export const recommend = async (state, presetId) => {
        document.documentElement.dataset.firstRecommendationPreset ??= presetId;
        return {
          cell: Array.from({length: 45}, (_, i) => i).find(i => !state.opened.includes(i)) ?? null, valid: true
        };
      };
      export const resetSolver = () => {};
      export const sample = async () => [
        { kind: 0, cells: [0, 1] }, { kind: 0, cells: [2, 3] }, { kind: 0, cells: [4, 5] },
        { kind: 1, cells: [9, 10, 18, 19] }, { kind: 1, cells: [11, 12, 20, 21] },
        { kind: 1, cells: [13, 14, 22, 23] }, { kind: 1, cells: [15, 16, 24, 25] },
        { kind: 2, cells: [27, 28, 29, 30, 36, 37, 38, 39] }
      ];`,
    }),
  );
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.locator('.recommend-card[aria-busy="false"]').waitFor();
  return { page, errors, close: () => context.close() };
}

async function openMenu(page: Page): Promise<void> {
  if (!(await page.locator('#top-menu').evaluate((menu) => menu.hasAttribute('open'))))
    await page.locator('#menu-summary').click();
}

async function selectTheme(page: Page, theme: Theme): Promise<void> {
  await openMenu(page);
  await page.locator(`input[name="theme"][value="${theme}"]`).check();
  assert.equal(await page.locator('input[name="theme"]:checked').inputValue(), theme);
  await page.keyboard.press('Escape');
}

async function selectPreset(page: Page, presetId: string): Promise<void> {
  await page.locator('#preset-select').click();
  await page.locator(`#preset-dialog [data-preset="${presetId}"]`).click();
  assert.equal(await page.locator('#preset-select').getAttribute('data-current-preset'), presetId);
}

async function assertSavedSettings(page: Page, theme: Theme, presetId: string): Promise<void> {
  const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? 'null'), storageKey);
  assert.deepEqual(stored, { version: 1, theme, presetId });
}

async function assertSettingsPersistence(page: Page): Promise<void> {
  const preset = page.locator('#preset-select');
  const themeChoice = page.locator('input[name="theme"]:checked');
  for (const [stored, expectedTheme, expectedPreset] of [
    [{ version: 2, theme: 'light', presetId: 'PS18' }, 'system', 'PS20'],
    [{ version: 1, theme: 'unexpected', presetId: 'PS18' }, 'system', 'PS18'],
    [{ version: 1, theme: 'light', presetId: 'unexpected' }, 'light', 'PS20'],
  ] as const) {
    await page.evaluate(({ key, value }) => localStorage.setItem(key, JSON.stringify(value)), {
      key: storageKey,
      value: stored,
    });
    await page.reload();
    await page.locator('.recommend-card[aria-busy="false"]').waitFor();
    assert.equal(await themeChoice.inputValue(), expectedTheme);
    assert.equal(await preset.getAttribute('data-current-preset'), expectedPreset);
  }

  await selectPreset(page, 'PS18');
  await assertSavedSettings(page, 'light', 'PS18');
  await selectTheme(page, 'dark');
  await assertSavedSettings(page, 'dark', 'PS18');
  await page.reload();
  await page.locator('.recommend-card[aria-busy="false"]').waitFor();
  await assertTheme(page, 'dark');
  assert.equal(await themeChoice.inputValue(), 'dark');
  assert.equal(await preset.getAttribute('data-current-preset'), 'PS18');
  assert.equal(await page.locator('html').getAttribute('data-first-recommendation-preset'), 'PS18');

  const cell = page.locator('#player-board [data-cell="0"]');
  await cell.click();
  await page.locator('#helper-confirm').click();
  await page.locator('#player-board [data-cell="0"].empty').waitFor();
  const otherTab = await page.context().newPage();
  try {
    await otherTab.goto(`${base}/perotei.svg`);
    await otherTab.evaluate((key) => {
      localStorage.setItem(key, JSON.stringify({ version: 1, theme: 'light', presetId: 'PS09' }));
    }, storageKey);
    await assertTheme(page, 'light');
    assert.equal(await themeChoice.inputValue(), 'light');
    assert.equal(await preset.getAttribute('data-current-preset'), 'PS18');
    assert.ok(await page.locator('#player-board [data-cell="0"].empty').isVisible());
    await selectTheme(page, 'dark');
    await assertSavedSettings(page, 'dark', 'PS09');
    await page.emulateMedia({ colorScheme: 'light' });
    await otherTab.evaluate((key) => localStorage.removeItem(key), storageKey);
    await assertTheme(page, 'light');
    assert.equal(await themeChoice.inputValue(), 'system');
  } finally {
    await otherTab.close();
  }
  await page.reload();
  await page.locator('.recommend-card[aria-busy="false"]').waitFor();
  assert.equal(await preset.getAttribute('data-current-preset'), 'PS20');
  await page.emulateMedia({ colorScheme: 'dark' });
  await assertTheme(page, 'dark');
}

async function assertTheme(page: Page, theme: Exclude<Theme, 'system'>): Promise<void> {
  await page.waitForFunction((expected) => document.documentElement.dataset.theme === expected, theme);
  assert.equal(await page.locator('html').evaluate((root) => getComputedStyle(root).colorScheme), theme);
  assert.equal(
    await page.locator('meta[name="theme-color"]').getAttribute('content'),
    theme === 'light' ? '#f5f7fb' : '#131c2b',
  );
  await assertRenderedUse(page, `#theme-toggle .${theme === 'dark' ? 'sun' : 'moon'} use`);
}

async function assertRenderedUse(page: Page, selector: string): Promise<void> {
  await page.waitForFunction((target) => {
    const use = document.querySelector<SVGGraphicsElement>(target);
    if (!use) return false;
    const box = use.getBBox();
    return box.width > 0 && box.height > 0;
  }, selector);
}

async function assertExternalIcons(page: Page, pathPrefix = '/'): Promise<void> {
  assert.equal(
    await page.locator('#theme-toggle svg :not(use), #about-dialog svg :not(use), .dialog-close svg :not(use)').count(),
    0,
    'added SVG elements only reference external artwork; no inline paths or circles',
  );
  for (const [selector, file, fragment] of [
    ['#theme-toggle .sun', 'icons.svg', 'sun'],
    ['#theme-toggle .moon', 'icons.svg', 'moon'],
    ['#about-dialog .about-mark', 'perotei.svg', 'app-icon'],
    ['#about-dialog .about-links a:first-child .link-icon', 'icons.svg', 'home'],
    ['#about-dialog .about-links a:last-child .link-icon', 'icons.svg', 'x'],
    ['#preset-close svg', 'icons.svg', 'close'],
    ['#achievements-close svg', 'icons.svg', 'close'],
    ['#about-close svg', 'icons.svg', 'close'],
  ]) {
    const href = await page.locator(`${selector} use`).getAttribute('href');
    assert.ok(href);
    const url = new URL(href, page.url());
    assert.equal(url.pathname, `${pathPrefix}${file}`);
    assert.equal(url.hash, `#${fragment}`);
    const response = await page.request.get(url.href);
    assert.equal(response.status(), 200);
    assert.match(response.headers()['content-type'], /image\/svg\+xml/);
    if (await page.locator(selector).isVisible()) await assertRenderedUse(page, `${selector} use`);
  }
}

async function assertAboutContent(page: Page): Promise<void> {
  assert.equal(await renderedText(page.locator('#about-title')), 'ペロ決算 次の一手＆CPU対戦');
  assert.equal(await page.locator('#about-dialog p').filter({ hasText: 'ペロ決算 次の一手＆CPU対戦' }).count(), 0);
  const links = await page.locator('#about-dialog .about-links a').evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      const icon = element.querySelector('svg')?.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        centerY: rect.y + rect.height / 2,
        iconCenterY: icon ? icon.y + icon.height / 2 : null,
        display: getComputedStyle(element).display,
        background: getComputedStyle(element).backgroundColor,
      };
    }),
  );
  assert.equal(links.length, 2);
  assert.ok(Math.abs(links[0].centerY - links[1].centerY) < 1, 'related links share one inline row');
  assert.ok(links[0].right < links[1].left, 'links have horizontal spacing');
  const dialog = await page.locator('#about-dialog').boundingBox();
  assert.ok(dialog);
  assert.ok(Math.abs((links[0].left + links[1].right) / 2 - (dialog.x + dialog.width / 2)) < 2, 'links are centered');
  for (const link of links) {
    assert.match(link.display, /^(?:inline-)?flex$/, 'flex items may blockify inline-flex in computed style');
    assert.equal(link.background, 'rgba(0, 0, 0, 0)', 'links are inline text, not filled tiles');
    assert.ok(link.iconCenterY !== null && Math.abs(link.iconCenterY - link.centerY) < 1);
  }
  for (const selector of [
    '.about-mark',
    '.about-links a:first-child .link-icon',
    '.about-links a:last-child .link-icon',
  ])
    await assertRenderedUse(page, `#about-dialog ${selector} use`);
}

async function assertFits(page: Page, selector: string): Promise<void> {
  const bounds = await page.locator(selector).boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= (page.viewportSize()?.width ?? 0) + 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}

function luminance(color: string): number {
  assert.match(color, /^rgb\(/, `expected an opaque color: ${color}`);
  const [r, g, b] = (color.match(/[\d.]+/g) ?? []).map((value) => {
    const channel = Number(value) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

async function assertContrast(page: Page, selector: string, surfaceSelector = selector): Promise<void> {
  const colors = await page
    .locator(selector)
    .first()
    .evaluate((element, backgroundSelector) => {
      const background = document.querySelector(backgroundSelector);
      if (!background) throw Error(`Missing contrast surface: ${backgroundSelector}`);
      return { text: getComputedStyle(element).color, surface: getComputedStyle(background).backgroundColor };
    }, surfaceSelector);
  const text = luminance(colors.text);
  const surface = luminance(colors.surface);
  const theme = await page.locator('html').getAttribute('data-theme');
  if (theme === 'dark') assert.ok(surface < 0.15, `${selector} uses a dark surface (${colors.surface})`);
  const ratio = (Math.max(text, surface) + 0.05) / (Math.min(text, surface) + 0.05);
  assert.ok(ratio >= 4.5, `${selector} text contrast is ${ratio.toFixed(2)}:1 in the ${theme} theme`);
}

async function assertAbout(page: Page, width: number): Promise<void> {
  const history = await page.evaluate(() => ({ length: window.history.length, url: location.href }));
  for (const dismissal of ['Escape', 'outside', 'button'] as const) {
    await page.locator('#menu-summary').focus();
    await page.keyboard.press('Enter');
    await page.locator('#open-about').focus();
    await page.keyboard.press('Enter');
    const dialog = page.locator('#about-dialog');
    await dialog.waitFor();
    assert.equal(await dialog.evaluate((element) => element.matches('dialog:modal')), true);
    assert.equal(await dialog.getAttribute('aria-labelledby'), 'about-title');
    assert.equal(await dialog.getAttribute('closedby'), 'any');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'about-title');
    assert.equal(await dialog.getByRole('button', { name: '閉じる' }).count(), 1);
    assert.equal(await dialog.locator('a[href="https://1m-lcei.github.io/"]').count(), 1);
    assert.equal(await dialog.locator('a[href="https://x.com/1m_lcei"]').count(), 1);
    assert.equal(await dialog.locator('a[href*="github.com"]').count(), 0, 'no guessed repository link');
    assert.ok(await dialog.getByText('ペロ決算', { exact: true }).isVisible());
    assert.ok(await dialog.getByText(/非公式/).isVisible());
    assert.ok(await dialog.getByText(/ファン/).isVisible());
    assert.ok(await dialog.locator('img, svg').count(), 'About includes the tool icon');
    await assertAboutContent(page);
    await assertFits(page, '#about-dialog');
    const imageNoticesButton = dialog.getByRole('button', { name: '権利表記（画像）' });
    await imageNoticesButton.press('Enter');
    const imageNotices = page.getByRole('dialog', { name: '権利表記（画像）' });
    await imageNotices.getByText('Happy 100th Day! Celebration Digital Merch (NEXON)', { exact: true }).waitFor();
    await assertFits(page, '#image-notices-dialog');
    await page.keyboard.press('Escape');
    await imageNotices.waitFor({ state: 'hidden' });
    const noticesLink = dialog.getByRole('link', { name: '権利表記' });
    await noticesLink.focus();
    await page.keyboard.press('Enter');
    const notices = page.getByRole('dialog', { name: '権利表記' });
    await notices.waitFor();
    await page.waitForFunction(() => document.querySelector('#notices-text')?.textContent?.includes('MIT License'));
    assert.doesNotMatch(
      (await notices.locator('#notices-text').textContent()) ?? '',
      /SchaleImRunner|Microsoft\.NETCore|Microsoft\.Extensions/,
    );
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'notices-title');
    await assertFits(page, '#notices-dialog');
    if (dismissal === 'button') await notices.getByRole('button', { name: '閉じる' }).click();
    else await page.keyboard.press('Escape');
    await notices.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'open-notices');
    assert.equal(await dialog.isVisible(), true);
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press(i % 2 ? 'Shift+Tab' : 'Tab');
      assert.equal(
        await dialog.evaluate(
          (element) => document.activeElement === document.body || element.contains(document.activeElement),
        ),
        true,
        'keyboard focus never enters the inert page (native dialog may yield focus to browser chrome)',
      );
    }
    const bounds = await dialog.boundingBox();
    assert.ok(bounds);
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + 8);
    assert.equal(await dialog.isVisible(), true, 'inside padding does not dismiss');
    await assertContrast(page, '#about-dialog');
    await assertContrast(page, '#about-dialog .about-links a', '#about-dialog');
    if (dismissal === 'outside') {
      await page.screenshot({ path: resolve(screenshots, `about-dark-${width}.png`) });
      if (width < 600) await page.touchscreen.tap(2, 2);
      else await page.mouse.click(2, 2);
    } else if (dismissal === 'button') {
      await page.locator('#about-close').focus();
      await page.keyboard.press('Enter');
    } else await page.keyboard.press(dismissal);
    await dialog.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.id === 'menu-summary');
    assert.equal(await page.locator('#top-menu').evaluate((menu) => menu.hasAttribute('open')), false);
    assert.deepEqual(await page.evaluate(() => ({ length: window.history.length, url: location.href })), history);
  }
}

test('About and appearance remain accessible on desktop and narrow touch screens', { timeout: 180_000 }, async () => {
  await mkdir(screenshots, { recursive: true });
  const server = spawn(
    process.execPath,
    [resolve(project, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', '5196', '--strictPort'],
    { cwd: project, stdio: 'ignore', windowsHide: true },
  );
  let browser: Browser | undefined;
  try {
    await waitForServer(server);
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    for (const width of [1440, 768, 390, 320]) {
      const app = await openApp(browser, width);
      const { page } = app;
      try {
        await assertTheme(page, 'light');
        await assertSavedSettings(page, 'system', 'PS20');
        await assertContrast(page, '.brand strong', 'html');
        await assertContrast(page, '.preset-strategy small', 'html');
        await assertExternalIcons(page);
        assert.equal(await page.locator('input[name="theme"]:checked').inputValue(), 'system');
        assert.equal(await page.locator('input[name="theme"]').count(), 3);
        await assertFits(page, '.topbar');
        await assertFits(page, '#theme-toggle');
        if (width === 1440 || width === 390)
          await page.screenshot({ path: resolve(screenshots, `helper-light-${width}.png`), fullPage: true });
        await openMenu(page);
        await assertFits(page, '#top-menu .menu-panel');
        await page.locator('input[name="theme"]:checked').focus();
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.activeElement?.id === 'menu-summary');
        assert.equal(await page.locator('#top-menu').evaluate((menu) => menu.hasAttribute('open')), false);

        await page.emulateMedia({ colorScheme: 'dark' });
        await assertTheme(page, 'dark');
        await page.locator('#theme-toggle').click();
        await assertTheme(page, 'light');
        await assertSavedSettings(page, 'light', 'PS20');
        await page.reload({ waitUntil: 'networkidle' });
        await assertTheme(page, 'light');
        await page.emulateMedia({ colorScheme: 'light' });
        await page.emulateMedia({ colorScheme: 'dark' });
        await assertTheme(page, 'light');
        await page.locator('#theme-toggle').click();
        await assertTheme(page, 'dark');
        assert.equal(await page.locator('input[name="theme"]:checked').inputValue(), 'system');
        await page.reload({ waitUntil: 'networkidle' });
        assert.equal(await page.locator('input[name="theme"]:checked').inputValue(), 'system');
        await page.emulateMedia({ colorScheme: 'light' });
        await assertTheme(page, 'light');
        await selectTheme(page, 'dark');
        await assertTheme(page, 'dark');
        await page.reload({ waitUntil: 'networkidle' });
        await assertTheme(page, 'dark');
        assert.equal(await page.locator('input[name="theme"]:checked').inputValue(), 'dark');
        await selectTheme(page, 'light');
        await assertTheme(page, 'light');
        await selectTheme(page, 'system');
        await page.emulateMedia({ colorScheme: 'dark' });
        await assertTheme(page, 'dark');
        await page.evaluate((key) => localStorage.setItem(key, 'unexpected'), storageKey);
        await page.reload({ waitUntil: 'networkidle' });
        await assertTheme(page, 'dark');
        assert.equal(await page.locator('input[name="theme"]:checked').inputValue(), 'system');
        assert.equal(await page.locator('#preset-select').getAttribute('data-current-preset'), 'PS20');
        if (width === 1440) await assertSettingsPersistence(page);
        await assertAbout(page, width);
        await assertContrast(page, 'html');
        await assertContrast(page, '.card');

        await page.locator('#player-board [data-cell="0"]').click();
        await page.screenshot({ path: resolve(screenshots, `helper-dark-${width}.png`), fullPage: true });
        await page.locator('#helper-confirm').click();
        await page.locator('#player-board [data-cell="0"].empty').waitFor();
        await page.locator('#preset-select').click();
        await assertFits(page, '#preset-dialog');
        await assertContrast(page, '#preset-dialog');
        await page.screenshot({ path: resolve(screenshots, `preset-dark-${width}.png`) });
        await page.keyboard.press('Escape');
        await openMenu(page);
        await page.locator('#open-achievements').click();
        await assertFits(page, '#achievements-dialog');
        await assertContrast(page, '#achievements-dialog');
        await assertContrast(page, '.achievement');
        await page.screenshot({ path: resolve(screenshots, `achievements-dark-${width}.png`) });
        await page.keyboard.press('Escape');
        await page.locator('#duel-tab').click();
        await page.locator('#duel-open').waitFor();
        await assertFits(page, '#player-board');
        await assertFits(page, '.rival-line');
        await assertContrast(page, '.rival-line', '.rival-card');
        await page.screenshot({ path: resolve(screenshots, `duel-dark-${width}.png`), fullPage: true });
        assert.deepEqual(app.errors, []);
      } finally {
        await app.close();
      }
    }

    for (const motion of ['normal', 'reduced', 'no-starting-style'] as const) {
      const app = await openApp(browser);
      const { page } = app;
      try {
        await page.emulateMedia({ reducedMotion: motion === 'reduced' ? 'reduce' : 'no-preference' });
        if (motion === 'no-starting-style') {
          await page.evaluate(() => {
            const removeStartingStyles = (sheet: CSSStyleSheet | CSSGroupingRule) => {
              for (let i = sheet.cssRules.length - 1; i >= 0; i--) {
                const rule = sheet.cssRules[i];
                if (rule.cssText.startsWith('@starting-style')) sheet.deleteRule(i);
                else if (rule instanceof CSSGroupingRule) removeStartingStyles(rule);
              }
            };
            for (const sheet of document.styleSheets) removeStartingStyles(sheet);
          });
        }
        const transitions = await page.evaluateHandle(() => {
          const observed: string[] = [];
          document.querySelector('#achievement-ticker')?.addEventListener('transitionrun', (event) => {
            observed.push((event as TransitionEvent).propertyName);
          });
          return observed;
        });
        await page.locator('#duel-tab').click();
        await page.locator('#duel-open').waitFor();
        await page.locator('#pet-perotei').focus();
        for (let i = 0; i < 6; i++) await page.keyboard.press(i % 2 ? 'ArrowRight' : 'ArrowLeft');
        const ticker = page.locator('#achievement-ticker');
        await ticker.waitFor();
        if (motion === 'normal') {
          await page.waitForFunction(
            (events) => events.includes('opacity') && events.includes('translate'),
            transitions,
          );
        } else {
          assert.equal(
            await ticker.evaluate((element) => element.getAnimations().length),
            0,
            `${motion} shows the notice without motion`,
          );
        }
        await page.waitForFunction(
          () => getComputedStyle(document.querySelector('#achievement-ticker') as Element).opacity === '1',
        );
        assert.ok(await ticker.getByText('実績を解除しました', { exact: true }).isVisible());
        assert.match((await page.locator('#achievement-status').textContent()) ?? '', /実績を解除しました/);
      } finally {
        await app.close();
      }
    }

    const previewBase = 'http://127.0.0.1:5197/tool/';
    const preview = spawn(
      process.execPath,
      [
        resolve(project, 'node_modules/vite/bin/vite.js'),
        'preview',
        '--host',
        '127.0.0.1',
        '--port',
        '5197',
        '--strictPort',
        '--base',
        '/tool/',
      ],
      { cwd: project, stdio: 'ignore', windowsHide: true },
    );
    try {
      await waitForServer(preview, previewBase);
      // Isolate static production markup and icons from unrelated solver startup.
      const page = await browser.newPage({
        javaScriptEnabled: false,
        colorScheme: 'dark',
        viewport: { width: 390, height: 844 },
      });
      try {
        await page.goto(previewBase, { waitUntil: 'networkidle' });
        await page.locator('#menu-summary').click();
        await page.locator('#open-about').click();
        await page.locator('#about-dialog').waitFor();
        await assertAboutContent(page);
        await assertExternalIcons(page, '/tool/');
        await assertFits(page, '#about-dialog');
        await page.screenshot({ path: resolve(screenshots, 'about-dark-subpath-390.png') });
        await page.getByRole('link', { name: '権利表記' }).click();
        await page.waitForURL(`${previewBase}runner/CREDITS.txt`);
        const credits = (await page.locator('body').textContent()) ?? '';
        assert.doesNotMatch(credits, /SchaleImRunner|Microsoft\.NETCore|Microsoft\.Extensions/);
        const response = await page.request.get(`${previewBase}runner/THIRD-PARTY-NOTICES.txt`);
        assert.equal(response.ok(), true);
        const text = await response.text();
        const { backend } = await (await page.request.get(`${previewBase}runner/runtime.json`)).json();
        for (const notice of [
          'Permission is hereby granted',
          'Utf8StringInterpolation/1.3.2',
          'Copyright (c) 2020 Cysharp, Inc.',
          'Copyright (c) 2023 Cysharp, Inc.',
          ...(backend === 'netwasm'
            ? ['NetWasm.Runtime.Pack/0.15.2', 'NetWasmGC NOTICE', 'LLVM compiler-rt notice']
            : ['ICU browser globalization data', 'Emscripten']),
        ]) {
          assert.ok(credits.includes(notice), notice);
          assert.ok(text.includes(notice), notice);
        }
        assert.ok(text.includes('Microsoft.Extensions.'));
        assert.ok(
          text.includes(
            backend === 'netwasm' ? 'Microsoft.NETCore.App.Ref/' : 'Microsoft.NETCore.App.Runtime.Mono.browser-wasm/',
          ),
        );
      } finally {
        await page.close();
      }
    } finally {
      preview.kill();
      if (preview.exitCode === null)
        await Promise.race([once(preview, 'exit'), new Promise((resolve) => setTimeout(resolve, 3000))]);
    }

    const fallback = await openApp(browser, 390, undefined, true);
    try {
      assert.equal(await fallback.page.evaluate(() => 'closedBy' in HTMLDialogElement.prototype), false);
      assert.equal(await fallback.page.evaluate(() => 'commandForElement' in HTMLButtonElement.prototype), false);
      for (const [trigger, id, returnFocus] of [
        ['preset-select', 'preset-dialog', 'preset-select'],
        ['open-achievements', 'achievements-dialog', 'menu-summary'],
        ['open-about', 'about-dialog', 'menu-summary'],
      ]) {
        for (const dismissal of ['outside', 'button']) {
          if (trigger !== 'preset-select') await openMenu(fallback.page);
          await fallback.page.locator(`#${trigger}`).click();
          const dialog = fallback.page.locator(`#${id}`);
          await dialog.waitFor();
          assert.equal(await dialog.evaluate((element) => element.matches(':modal')), true);
          assert.equal(
            await dialog.locator('[autofocus]').evaluate((element) => element === document.activeElement),
            true,
          );
          // Disable native light dismissal too, proving the fallback handler closes the dialog.
          await dialog.evaluate((element) => element.setAttribute('closedby', 'closerequest'));
          const bounds = await dialog.boundingBox();
          assert.ok(bounds);
          await fallback.page.touchscreen.tap(bounds.x + bounds.width / 2, bounds.y + 8);
          assert.equal(await dialog.isVisible(), true);
          if (dismissal === 'outside') await fallback.page.touchscreen.tap(2, 2);
          else await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
          await dialog.waitFor({ state: 'hidden' });
          await fallback.page.waitForFunction((id) => document.activeElement?.id === id, returnFocus);
        }
      }
      assert.deepEqual(fallback.errors, []);
    } finally {
      await fallback.close();
    }

    for (const operation of ['read', 'write'] as const) {
      const app = await openApp(browser, 390, operation);
      try {
        await assertTheme(app.page, 'light');
        await app.page.locator('#theme-toggle').click();
        await assertTheme(app.page, 'dark');
        await selectTheme(app.page, 'system');
        await assertTheme(app.page, 'light');
        await selectPreset(app.page, 'PS18');
        await app.page.locator('#player-board [data-cell="0"]').click();
        await app.page.locator('#helper-confirm').click();
        await app.page.locator('#player-board [data-cell="0"].empty').waitFor();
        await openMenu(app.page);
        await app.page.locator('#open-about').click();
        await app.page.locator('#about-dialog').waitFor();
        await app.page.keyboard.press('Escape');
        await app.page.waitForFunction(() => document.activeElement?.id === 'menu-summary');
        assert.deepEqual(app.errors, [], `${operation} storage errors must not interrupt the app`);
      } finally {
        await app.close();
      }
    }
  } finally {
    await browser?.close();
    server.kill();
    if (server.exitCode === null)
      await Promise.race([once(server, 'exit'), new Promise((resolve) => setTimeout(resolve, 3000))]);
  }
});

test('keyboard input, persistent announcements and forced colors preserve usable states', {
  timeout: 90_000,
}, async () => {
  await mkdir(screenshots, { recursive: true });
  const server = spawn(
    process.execPath,
    [resolve(project, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', '5196', '--strictPort'],
    { cwd: project, stdio: 'ignore', windowsHide: true },
  );
  let browser: Browser | undefined;
  try {
    await waitForServer(server);
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const { page } = await openApp(browser);
    await page.setViewportSize({ width: 320, height: 844 });
    const status = await page.locator('#app-status').elementHandle();
    assert.ok(status);
    assert.match((await status.textContent()) ?? '', /ペロ帝\na5 を開けるペロ/);
    assert.equal(await page.locator('#helper-tab').getAttribute('aria-pressed'), 'true');
    const legend = page.locator('.legend span');
    assert.deepEqual(await legend.allTextContents(), ['おすすめ', '記録済み備品', '空マス']);
    const progress = page.getByRole('progressbar', { name: '備品の発見状況' });
    assert.deepEqual(
      await progress.evaluate((element) => {
        const bar = element as HTMLProgressElement;
        return [bar.value, bar.max, bar.position];
      }),
      [0, 8, 0],
    );
    assert.equal(await page.locator('dl.stat-line dt').count(), 2);
    assert.equal(await page.locator('dl.stat-line dd').count(), 2);

    await page.locator('#player-board [data-cell="10"]').focus();
    await page.keyboard.press('Enter');
    await page.locator('#manual-shape').focus();
    await page.keyboard.press('Enter');
    await page.locator('[data-kind="0"]').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('[data-kind="0"]').evaluate((button) => button === document.activeElement), true);
    await page.keyboard.press('Tab');
    assert.equal(await page.locator('[data-kind="1"]').evaluate((button) => button === document.activeElement), true);
    assert.match((await status.textContent()) ?? '', /確定前の選択\n1×2備品2マス/);
    await page.locator('#helper-confirm').focus();
    await page.keyboard.press('Enter');
    await page.locator('.recommend-card[aria-busy="false"]').waitFor();
    assert.equal(
      await page.locator('#player-board [data-cell="10"]').evaluate((cell) => cell === document.activeElement),
      true,
    );
    assert.match((await status.textContent()) ?? '', /a5/);
    assert.doesNotMatch((await status.textContent()) ?? '', /確定前/);
    assert.deepEqual(
      await progress.evaluate((element) => {
        const bar = element as HTMLProgressElement;
        return [bar.value, bar.max, bar.position];
      }),
      [1, 8, 0.125],
    );

    await page.locator('#player-board [data-cell="11"]').focus();
    await page.keyboard.press('Enter');
    await page.locator('#cancel-draft').focus();
    await page.keyboard.press('Enter');
    assert.equal(
      await page.locator('#player-board [data-cell="11"]').evaluate((cell) => cell === document.activeElement),
      true,
    );
    assert.equal(await status.evaluate((node) => node.isConnected), true, 'input keeps the original live region');

    await page.locator('#preset-select').click();
    await assertRenderedUse(page, '#preset-close use');
    await page.locator('#preset-close').click();
    await page.waitForFunction(() => document.activeElement?.id === 'preset-select');
    await openMenu(page);
    await page.locator('#open-achievements').click();
    await assertRenderedUse(page, '#achievements-close use');
    await page.keyboard.press('Tab');
    assert.equal(
      await page.locator('#achievements-close').evaluate((button) => button === document.activeElement),
      true,
    );
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.id === 'menu-summary');

    await page.locator('#duel-tab').click();
    await page.locator('#duel-open').waitFor();
    assert.equal(await page.locator('#duel-tab').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#helper-tab').getAttribute('aria-pressed'), 'false');
    assert.deepEqual(await legend.allTextContents(), ['位置が判明・未開封', '開封済み備品', '空マス']);
    const underline = page.locator('.mode-underline');
    await page.waitForFunction(() => {
      const tab = document.querySelector('#duel-tab')?.getBoundingClientRect();
      const line = document.querySelector('.mode-underline')?.getBoundingClientRect();
      return tab && line && Math.abs(line.left + line.width / 2 - (tab.left + tab.width / 2)) < 1;
    });
    assert.equal(await underline.evaluate((line) => getComputedStyle(line).borderBottomWidth), '2px');
    await page.locator('#player-board [data-cell="0"]').click();
    await page.locator('#duel-open').click();
    await page.locator('#player-board [data-cell="0"].item-open').waitFor();
    await page.locator('#player-board [data-cell="2"]').click();
    await page.mouse.move(0, 0);
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ forcedColors: 'active', colorScheme });
      assert.equal(
        await page
          .locator('.mode-button')
          .first()
          .evaluate((button) => getComputedStyle(button).boxShadow),
        'none',
      );
      const states = await page.locator('#player-board .cell').evaluateAll((cells) =>
        cells.slice(0, 4).map((cell) => {
          const style = getComputedStyle(cell);
          return {
            border: [style.borderStyle, style.borderWidth],
            outline: style.outlineStyle,
            background: style.backgroundColor,
            image: style.backgroundImage,
          };
        }),
      );
      assert.notDeepEqual(
        states[0].border,
        states[1].border,
        'opened and known cells differ without color or gradients',
      );
      assert.equal(states[0].background, states[1].background, 'the browser actually forces both backgrounds');
      assert.equal(states[1].image, 'none', 'the browser removes the known-cell gradient');
      assert.notDeepEqual(states[0].border, states[3].border, 'opened and unknown cells differ');
      assert.notDeepEqual(states[1].border, states[3].border, 'known and unknown cells differ');
      assert.notEqual(states[2].outline, 'none', 'selection survives removal of box shadows');
      await assertFits(page, '#player-board');
      await page.screenshot({ path: resolve(screenshots, `duel-forced-${colorScheme}-320.png`), fullPage: true });
    }
    await page.locator('#helper-tab').click();
    await page.locator('#player-board [data-cell="0"]').click();
    await page.locator('#manual-shape').click();
    await page.locator('[data-kind="1"]').click();
    assert.equal(await page.locator('#helper-confirm').isDisabled(), true);
    assert.match((await status.textContent()) ?? '', /記録済みのマスと重なっています/);
    assert.equal(
      await page
        .locator('.cell.draft-invalid')
        .first()
        .evaluate((cell) => getComputedStyle(cell).outlineStyle),
      'dashed',
    );
    assert.equal(await status.evaluate((node) => node.isConnected), true, 'mode changes also keep the live region');
    assert.equal(
      await page.locator('#app [aria-live], #app [role="status"]').count(),
      0,
      'redrawn content does not create duplicate live regions',
    );

    await page.emulateMedia({ forcedColors: 'none', colorScheme: 'light' });
    await page.route('**/src/solver-client.ts*', (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: `export const recommend = async state => ({valid: state.opened.length === 0, cell: state.opened.length ? null : 0});
      export const resetSolver = () => {}; export const sample = async () => [];`,
      }),
    );
    await page.reload({ waitUntil: 'networkidle' });
    const errorStatus = await page.locator('#app-status').elementHandle();
    assert.ok(errorStatus);
    await page.locator('#player-board [data-cell="0"]').click();
    await page.locator('#helper-confirm').click();
    await page.locator('.message.error').waitFor();
    assert.match((await errorStatus.textContent()) ?? '', /この観測に合う配置がありません/);
    assert.equal(await errorStatus.evaluate((node) => node.isConnected), true);
    for (const theme of ['light', 'dark'] as const) {
      await selectTheme(page, theme);
      const colors = await page.locator('.message.error').evaluate((element) => {
        const style = getComputedStyle(element);
        return [style.color, style.backgroundColor];
      });
      const [text, background] = colors.map(luminance);
      assert.ok(
        (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05) >= 4.5,
        `${theme} error contrast meets 4.5:1`,
      );
    }
  } finally {
    await browser?.close();
    server.kill();
    if (server.exitCode === null)
      await Promise.race([once(server, 'exit'), new Promise((resolve) => setTimeout(resolve, 3000))]);
  }
});
