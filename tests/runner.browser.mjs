import assert from 'node:assert/strict';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

if (!process.env.PLAYWRIGHT_BROWSERS_PATH && process.platform === 'win32') {
  process.env.PLAYWRIGHT_BROWSERS_PATH = execFileSync(
    'powershell',
    ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('PLAYWRIGHT_BROWSERS_PATH', 'User')"],
    { encoding: 'utf8' },
  ).trim();
}
assert.ok(process.env.PLAYWRIGHT_BROWSERS_PATH, 'Set PLAYWRIGHT_BROWSERS_PATH to the shared browser cache');
const { chromium } = await import('playwright');

const project = fileURLToPath(new URL('..', import.meta.url));
const dist = resolve(project, 'dist');
const { backend } = JSON.parse(await readFile(resolve(dist, 'runner/runtime.json'), 'utf8'));
assert.ok(['netwasm', 'dotnet'].includes(backend), 'Invalid runner backend');
const runtimePath = backend === 'netwasm' ? 'browser/NetWasmBridge.mjs' : '_framework/dotnet.js';
const workerAsset = (await readdir(resolve(dist, 'assets'))).find((name) => /^solver\.worker-.*\.js$/.test(name));
assert.ok(workerAsset, 'Build the production bundle first');
const output = resolve(project, 'artifacts/browser-tool');
const fixtures = (await readFile(new URL('fixtures/runner-oracle.jsonl', import.meta.url), 'utf8'))
  .trim()
  .split(/\r?\n/)
  .map((line) => JSON.parse(line));
assert.equal(fixtures.length, 551);
const mime = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
};
const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/nested\/tool(?=\/)/, '');
    const file = resolve(dist, `.${path.endsWith('/') ? `${path}index.html` : path}`);
    if (!file.startsWith(`${dist}\\`) && !file.startsWith(`${dist}/`)) throw Error('Outside dist');
    res.setHeader('Content-Type', mime[extname(file)] || 'application/octet-stream');
    res.end(await readFile(file));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const report = { oracleCases: fixtures.length, runs: {} };
try {
  for (const base of ['/', '/nested/tool/']) {
    const page = await browser.newPage();
    const errors = [];
    const loadedBooks = new Set();
    const requested = new Set();
    page.on('request', (request) => requested.add(new URL(request.url()).pathname));
    page.on('response', (response) => {
      const name = new URL(response.url()).pathname.match(/\/(?:\d+_)?(PS\d+-(?:L08|G10)-d4\.book\.json)$/)?.[1];
      if (response.ok() && name) loadedBooks.add(name);
    });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${origin}${base}`);
    await page
      .waitForFunction(
        () => /^[a-i][1-5]$/.test(document.querySelector('.recommend-text')?.textContent || ''),
        undefined,
        { timeout: 120000 },
      )
      .catch(async (error) => {
        console.error(errors, await page.locator('#app').textContent());
        throw error;
      });
    const results = await page.evaluate(
      async ({ fixtures, base, workerAsset, backend, runtimePath }) => {
        const worker = new Worker(`${base}assets/${workerAsset}`, { type: 'module' });
        let id = 0;
        let fatal;
        const pending = new Map();
        const order = [];
        worker.onmessage = ({ data }) => {
          const entry = pending.get(data.id);
          if (!entry) return;
          pending.delete(data.id);
          clearTimeout(entry.timer);
          order.push(data.id);
          data.error ? entry.reject(Error(data.error)) : entry.resolve(data.result);
        };
        worker.onerror = (event) => {
          fatal = Error(event.message || 'Worker failed');
          for (const entry of pending.values()) {
            clearTimeout(entry.timer);
            entry.reject(fatal);
          }
          pending.clear();
        };
        const request = (op, data) =>
          new Promise((resolve, reject) => {
            if (fatal) return reject(fatal);
            const requestId = ++id;
            const timer = setTimeout(() => {
              pending.delete(requestId);
              reject(Error('Worker request timed out'));
            }, 120000);
            pending.set(requestId, { resolve, reject, timer });
            worker.postMessage({
              id: requestId,
              op,
              ...data,
              backend,
              runtimeUrl: new URL(`${base}runner/${runtimePath}`, location.href).href,
            });
          });
        const queued = fixtures.filter((test) => test.op === 'recommend' && test.request.state.opened.length === 0);
        const results = await Promise.all(queued.map((test) => request(test.op, test.request)));
        if (order.some((value, index) => value !== index + 1)) throw Error('Queued requests completed out of order');
        if (results.some((result, index) => JSON.stringify(result) !== JSON.stringify(queued[index].expected)))
          throw Error('Queued requests returned mixed results');
        const timings = [];
        for (const test of fixtures) {
          const start = performance.now();
          const actual = await request(test.op, test.request);
          timings.push({ presetId: test.request.presetId, op: test.op, ms: performance.now() - start });
          if (JSON.stringify(actual) !== JSON.stringify(test.expected)) {
            throw Error(`Runner mismatch: ${JSON.stringify({ test, actual })}`);
          }
        }
        const samples = [];
        for (const presetId of ['PS09', 'PS11', 'PS17', 'PS18', 'PS20']) {
          const start = performance.now();
          const board = await request('sample', { presetId });
          const completion = await request('recommend', {
            presetId,
            state: { opened: board.flatMap((item) => item.cells), items: board },
          });
          if (!completion.valid || completion.cell !== null) throw Error(`Invalid sampled board: ${presetId}`);
          samples.push({ presetId, board, ms: performance.now() - start });
        }
        for (const stateRequest of [
          { presetId: 'PS20', state: { opened: Array.from({ length: 45 }, (_, i) => i), items: [] } },
          { presetId: 'PS09', state: { opened: Array.from({ length: 45 }, (_, i) => i), items: [] } },
        ]) {
          const result = await request('recommend', stateRequest);
          if (result.valid || result.cell !== null) throw Error('Impossible board accepted');
        }
        // A known recovery cell also checks the posterior, even with an opening book loaded.
        const recovery = await request('recommend', {
          presetId: 'PS20',
          state: { opened: [0], items: [{ kind: 0, cells: [0, 1] }] },
        });
        if (!recovery.valid || recovery.cell !== 1) throw Error('Valid recovery failed after an impossible board');
        for (const data of [
          { state: { opened: [], items: [] } },
          { presetId: 'B', state: { opened: [], items: [] } },
          { presetId: 'PS20', state: { opened: [45], items: [] } },
          { presetId: 'PS20', state: { opened: [0, 0], items: [] } },
          { presetId: 'PS20', state: { opened: [0], items: [{ kind: 0, cells: [0, 2] }] } },
        ]) {
          let rejected = false;
          try {
            await request('recommend', data);
          } catch {
            rejected = true;
          }
          if (!rejected) throw Error(`Invalid request accepted: ${JSON.stringify(data)}`);
        }
        for (const test of fixtures.filter((test) => test.request.state.opened.length === 0)) {
          const actual = await request(test.op, test.request);
          if (JSON.stringify(actual) !== JSON.stringify(test.expected)) {
            throw Error(`Runner failed after an inconsistent state: ${JSON.stringify({ test, actual })}`);
          }
        }
        worker.terminate();
        return { timings, samples };
      },
      {
        fixtures:
          base === '/' ? fixtures : fixtures.filter((x) => x.op === 'recommend' && x.request.state.opened.length === 0),
        base,
        workerAsset,
        backend,
        runtimePath,
      },
    );
    for (const { presetId, board } of results.samples) {
      const expected = {
        PS09: [8, 25, [1, 5, 2]],
        PS11: [9, 31, [2, 5, 2]],
        PS17: [12, 32, [6, 4, 2]],
        PS18: [12, 31, [7, 3, 2]],
        PS20: [8, 30, [3, 4, 1]],
      }[presetId];
      assert.equal(board.length, expected[0]);
      assert.equal(new Set(board.flatMap((item) => item.cells)).size, expected[1]);
      assert.deepEqual(
        [0, 1, 2].map((kind) => board.filter((item) => item.kind === kind).length),
        expected[2],
      );
    }
    assert.deepEqual(errors, []);
    assert.ok(
      [...requested].some((path) => path.endsWith(`/runner/${runtimePath}`)),
      `Missing ${backend} runtime`,
    );
    const otherRuntime = backend === 'netwasm' ? '/runner/_framework/' : '/runner/browser/NetWasmBridge';
    assert.ok(![...requested].some((path) => path.includes(otherRuntime)), 'Unexpected fallback runtime requested');
    assert.deepEqual([...loadedBooks].sort(), [
      'PS09-L08-d4.book.json',
      'PS11-L08-d4.book.json',
      'PS17-L08-d4.book.json',
      'PS18-L08-d4.book.json',
      'PS20-G10-d4.book.json',
    ]);
    report.runs[base] = results;
    console.log(
      `${base}: ${results.timings.length} native-runner comparisons, ${results.samples.length} uniform samples passed`,
    );
    await page.close();
  }
  await mkdir(output, { recursive: true });
  await writeFile(resolve(output, 'runner-browser-performance.json'), JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
