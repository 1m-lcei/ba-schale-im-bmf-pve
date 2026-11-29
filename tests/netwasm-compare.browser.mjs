import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync, brotliCompressSync } from 'node:zlib';
import os from 'node:os';
import {
  commandOutput,
  comparisonSource,
  runnerBuildSource,
  verifyRunnerManifest,
} from '../tools/runner-provenance.mjs';

const project = fileURLToPath(new URL('..', import.meta.url));
const dist = resolve(project, 'dist');
const dotnetDist = resolve(project, process.env.NETWASM_DOTNET_DIST || 'artifacts/netwasm/dotnet-site');
const net = resolve(dist, 'runner');
const output = resolve(project, 'artifacts/netwasm/comparison-default.json');
const iterations = Number(process.env.NETWASM_ITERATIONS || 6);
const smoke = process.env.NETWASM_SMOKE === '1';
assert.ok(Number.isInteger(iterations) && iterations > 0, 'NETWASM_ITERATIONS must be a positive integer');
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && process.platform === 'win32') {
  process.env.PLAYWRIGHT_BROWSERS_PATH = execFileSync(
    'powershell',
    ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('PLAYWRIGHT_BROWSERS_PATH', 'User')"],
    { encoding: 'utf8' },
  ).trim();
}
assert.ok(process.env.PLAYWRIGHT_BROWSERS_PATH, 'Set PLAYWRIGHT_BROWSERS_PATH to the shared browser cache');
const { chromium } = await import('playwright');
const fixtures = (await readFile(new URL('fixtures/runner-oracle.jsonl', import.meta.url), 'utf8'))
  .trim()
  .split(/\r?\n/)
  .map(JSON.parse);
assert.equal(fixtures.length, 551);
const selectedFixtures = smoke
  ? [...fixtures.slice(0, 2), ...fixtures.filter((test) => test.request.presetId === 'PS18').slice(0, 2)]
  : fixtures;
const openingFixture = fixtures.find(
  (test) => test.op === 'recommend' && test.request.presetId === 'PS09' && test.request.state.opened.length === 0,
);
assert.ok(openingFixture, 'Missing initial PS09 fixture');
const report = {
  metadata: {
    date: new Date().toISOString(),
    checkoutCommit: null,
    runnerCommit: null,
    bridgeSha256: null,
    platform: os.platform(),
    release: os.release(),
    arch: os.arch(),
    cpus: os.cpus()[0]?.model,
    runtime: process.version,
    bun: globalThis.Bun?.version || null,
    iterations,
    smoke,
    dotnetRuntime: 'net11.0 browser-wasm',
    dotnetRuntimeVersion: null,
    dotnetBuildManifest: null,
    netwasmBuildManifest: null,
    playwright: JSON.parse(await readFile(resolve(project, 'node_modules/playwright/package.json'), 'utf8')).version,
    oracleSha256: createHash('sha256').update(JSON.stringify(fixtures)).digest('hex'),
    browserCache: process.env.PLAYWRIGHT_BROWSERS_PATH,
  },
  methodology:
    'Fresh browser context and worker per backend per iteration, alternating order. Local HTTP only, cache disabled by fresh context and no-store. Startup is worker construction through rejection of an invalid preset (runtime initialization plus validation); first recommendation follows. The initial PS09 board is used for the separate first-recommendation measurement before the first oracle pass. First-pass oracle timings and repeated oracle timings are separate; application caches may be warm, especially on repetition. Timings include worker messaging. The first recommendation for each preset includes loading its opening book. Server sends uncompressed files. Deploy sizes sum each file compressed separately; publish inventory is an upper bound, including files potentially unused by the browser.',
  runs: [],
  sizes: {},
  errors: [],
};
const save = async () => {
  await mkdir(resolve(project, 'artifacts/netwasm'), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2));
};
async function inventory(root, paths, extra = []) {
  const files = [];
  async function visit(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = resolve(dir, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) files.push(path);
    }
  }
  if (paths) files.push(...paths);
  else await visit(root);
  files.push(...extra);
  const entries = [];
  for (const path of [...new Set(files)].sort()) {
    const data = await readFile(path);
    entries.push({
      path: relative(project, path).replaceAll('\\', '/'),
      raw: data.length,
      gzip: gzipSync(data).length,
      brotli: brotliCompressSync(data).length,
      sha256: createHash('sha256').update(data).digest('hex'),
    });
  }
  return {
    files: entries,
    totals: entries.reduce(
      (sum, e) => ({ raw: sum.raw + e.raw, gzip: sum.gzip + e.gzip, brotli: sum.brotli + e.brotli }),
      { raw: 0, gzip: 0, brotli: 0 },
    ),
  };
}
let activeRequests = null;
const mime = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.html': 'text/html',
};
const server = createServer(async (req, res) => {
  try {
    let path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/nested\/tool(?=\/)/, '');
    if (path === '/' || path === '/dotnet/') {
      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Cache-Control', 'no-store');
      return res.end('<!doctype html><title>Comparison</title>');
    }
    let root = dist;
    if (path.startsWith('/dotnet/')) {
      root = dotnetDist;
      path = path.slice('/dotnet'.length);
    }
    const file = resolve(root, `.${path}`);
    if (!file.startsWith(root + sep)) throw Error('Outside served root');
    const data = await readFile(file);
    if (activeRequests)
      activeRequests.push({ path: relative(project, file).replaceAll('\\', '/'), bytes: data.length });
    res.setHeader('Content-Type', mime[extname(file)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
});
let browser;
try {
  report.metadata.checkoutCommit = commandOutput('git', ['rev-parse', 'HEAD'], project);
  const source = comparisonSource(project);
  report.metadata.runnerCommit = source.runnerCommit;
  report.metadata.bridgeSha256 = source.bridgeSha256;
  report.metadata.netwasmBuildManifest = verifyRunnerManifest(
    net,
    'netwasm',
    runnerBuildSource(project, 'netwasm', source),
  );
  report.metadata.dotnetBuildManifest = verifyRunnerManifest(
    resolve(dotnetDist, 'runner'),
    'dotnet',
    runnerBuildSource(project, 'dotnet', source),
  );
  const runtimeNative = await readFile(resolve(dotnetDist, 'runner/_framework/dotnet.native.js'), 'utf8');
  report.metadata.dotnetRuntimeVersion =
    runtimeNative.match(/Microsoft\.NETCore\.App\.Runtime\.Mono\.browser-wasm[\\/](\d+\.\d+\.\d+)/)?.[1] || null;
  const workerAssets = {};
  for (const [name, root] of [
    ['dotnet', dotnetDist],
    ['netwasm', dist],
  ]) {
    const metadata = JSON.parse(await readFile(resolve(root, 'runner/runtime.json'), 'utf8'));
    assert.equal(metadata.backend, name, `Wrong backend in ${root}`);
    workerAssets[name] = (await readdir(resolve(root, 'assets'))).find((entry) =>
      /^solver\.worker-.*\.js$/.test(entry),
    );
    assert.ok(workerAssets[name], `Build ${name} production bundle first`);
    try {
      report.sizes[name] = await inventory(resolve(root, 'runner'), undefined, [
        resolve(root, 'assets', workerAssets[name]),
      ]);
    } catch (error) {
      report.errors.push({ phase: 'sizes', backend: name, error: String(error) });
    }
  }
  const bookNames = ['PS09-L08', 'PS11-L08', 'PS17-L08', 'PS18-L08', 'PS20-G10'];
  try {
    report.sizes.netwasmBooks = await inventory(
      project,
      bookNames.map((name) => resolve(net, 'opening-books', `${name}-d4.book.json`)),
    );
  } catch (error) {
    report.errors.push({ phase: 'sizes', backend: 'netwasmBooks', error: String(error) });
  }
  const manifest = report.metadata.netwasmBuildManifest;
  const wasm = report.sizes.netwasm?.files.find((file) => file.path.endsWith('/NetWasmBridge.wasm'));
  if (!wasm || wasm.sha256 !== manifest.wasmSha256) throw Error('NetWasm artifact does not match build manifest');
  if (Object.keys(manifest.bookSha256 || {}).length !== bookNames.length)
    throw Error(`NetWasm manifest must contain ${bookNames.length} books`);
  for (const [name, hash] of Object.entries(manifest.bookSha256)) {
    const book = report.sizes.netwasmBooks?.files.find((file) => file.path.endsWith(`/${name}`));
    if (!book || book.sha256 !== hash) throw Error(`NetWasm book does not match build manifest: ${name}`);
    const dotnetBook = report.sizes.dotnet?.files.find((file) => file.path.endsWith(`/opening-books/${name}`));
    if (!dotnetBook || dotnetBook.sha256 !== hash) throw Error(`Backend books differ: ${name}`);
  }
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  report.metadata.browserVersion = browser.version();
  for (let iteration = 0; iteration < iterations; iteration++) {
    for (const backend of iteration % 2 ? ['netwasm', 'dotnet'] : ['dotnet', 'netwasm']) {
      const run = { iteration, backend, requests: [], status: 'startupFailed', error: null };
      report.runs.push(run);
      const context = await browser.newContext();
      activeRequests = run.requests;
      try {
        const page = await context.newPage();
        await page.route('**/*', (route) =>
          new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
        );
        const base = `${iteration % 2 ? '/nested/tool' : ''}/${backend === 'dotnet' ? 'dotnet/' : ''}`;
        run.base = base;
        await page.goto(origin + base);
        run.result = await page.evaluate(
          async ({ backend, base, workerAsset, fixtures, openingFixture }) => {
            const started = performance.now();
            let worker;
            let request;
            const withTimeout = (promise) =>
              new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(Error('Worker request timed out')), 120000);
                promise.then(
                  (value) => {
                    clearTimeout(timer);
                    resolve(value);
                  },
                  (error) => {
                    clearTimeout(timer);
                    reject(error);
                  },
                );
              });
            const partial = { status: 'startupFailed' };
            try {
              worker = new Worker(`${base}assets/${workerAsset}`, { type: 'module' });
              let id = 0;
              request = (op, data) =>
                withTimeout(
                  new Promise((resolve, reject) => {
                    worker.onmessage = ({ data }) => (data.error ? reject(Error(data.error)) : resolve(data.result));
                    worker.onerror = (event) => reject(Error(event.message));
                    const runtimePath = backend === 'netwasm' ? 'browser/NetWasmBridge.mjs' : '_framework/dotnet.js';
                    worker.postMessage({
                      id: ++id,
                      op,
                      ...data,
                      backend,
                      runtimeUrl: new URL(`${base}runner/${runtimePath}`, location.href).href,
                    });
                  }),
                );
              let rejection;
              try {
                await request('recommend', { presetId: 'B', state: { opened: [], items: [] } });
              } catch (error) {
                rejection = error instanceof Error ? error.message : String(error);
              }
              if (rejection !== 'Unsupported preset.')
                throw Error(`Startup probe did not reject as expected: ${rejection || 'accepted'}`);
              partial.status = 'validationFailed';
              const startupMs = performance.now() - started;
              partial.startupMs = startupMs;
              const firstStart = performance.now();
              const first = await request(openingFixture.op, openingFixture.request);
              const firstRecommendationMs = performance.now() - firstStart;
              partial.firstRecommendationMs = firstRecommendationMs;
              if (JSON.stringify(first) !== JSON.stringify(openingFixture.expected))
                throw Error('First recommendation differs from oracle');
              const firstPassTimings = [];
              partial.firstPassTimings = firstPassTimings;
              for (const [index, test] of fixtures.entries()) {
                const start = performance.now();
                const actual = await request(test.op, test.request);
                const ms = performance.now() - start;
                if (JSON.stringify(actual) !== JSON.stringify(test.expected))
                  throw Error(`Oracle mismatch at ${index}: ${JSON.stringify({ expected: test.expected, actual })}`);
                firstPassTimings.push({ index, presetId: test.request.presetId, op: test.op, ms });
              }
              const timings = [];
              partial.timings = timings;
              for (const [index, test] of fixtures.entries()) {
                const start = performance.now();
                const actual = await request(test.op, test.request);
                const ms = performance.now() - start;
                if (JSON.stringify(actual) !== JSON.stringify(test.expected))
                  throw Error(`Oracle mismatch at ${index}: ${JSON.stringify({ expected: test.expected, actual })}`);
                timings.push({ index, presetId: test.request.presetId, op: test.op, ms });
              }
              const shapes = {
                PS09: [
                  [2, 3, 1],
                  [1, 3, 5],
                  [1, 2, 2],
                ],
                PS11: [
                  [2, 3, 2],
                  [1, 3, 5],
                  [1, 2, 2],
                ],
                PS17: [
                  [1, 2, 6],
                  [1, 3, 4],
                  [1, 4, 2],
                ],
                PS18: [
                  [1, 2, 7],
                  [1, 3, 3],
                  [1, 4, 2],
                ],
                PS20: [
                  [1, 2, 3],
                  [2, 2, 4],
                  [2, 4, 1],
                ],
              };
              for (const [presetId, kinds] of Object.entries(shapes)) {
                for (let sample = 0; sample < 10; sample++) {
                  const board = await request('sample', { presetId });
                  if (!Array.isArray(board) || board.length !== kinds.reduce((sum, kind) => sum + kind[2], 0))
                    throw Error(`Invalid sample count: ${presetId}`);
                  const occupied = new Set();
                  for (const item of board) {
                    const kind = kinds[item.kind];
                    if (
                      !Number.isInteger(item.kind) ||
                      !kind ||
                      !Array.isArray(item.cells) ||
                      item.cells.some(
                        (cell) => !Number.isInteger(cell) || cell < 0 || cell >= 45 || occupied.has(cell),
                      ) ||
                      new Set(item.cells).size !== item.cells.length
                    )
                      throw Error(`Invalid sample cells: ${presetId}`);
                    const rows = item.cells.map((cell) => Math.floor(cell / 9));
                    const cols = item.cells.map((cell) => cell % 9);
                    const height = Math.max(...rows) - Math.min(...rows) + 1;
                    const width = Math.max(...cols) - Math.min(...cols) + 1;
                    if (
                      item.cells.length !== height * width ||
                      !((height === kind[0] && width === kind[1]) || (height === kind[1] && width === kind[0]))
                    )
                      throw Error(`Invalid sample shape: ${presetId}`);
                    for (const cell of item.cells) occupied.add(cell);
                  }
                  if (kinds.some((kind, index) => board.filter((item) => item.kind === index).length !== kind[2]))
                    throw Error(`Invalid sample kinds: ${presetId}`);
                  const complete = await request('recommend', {
                    presetId,
                    state: { opened: board.flatMap((item) => item.cells), items: board },
                  });
                  if (!complete.valid || complete.cell !== null) throw Error(`Invalid sample completion: ${presetId}`);
                }
              }
              for (const presetId of ['PS20', 'PS09']) {
                const actual = await request('recommend', {
                  presetId,
                  state: { opened: Array.from({ length: 45 }, (_, i) => i), items: [] },
                });
                if (actual.valid || actual.cell !== null) throw Error(`Impossible state accepted: ${presetId}`);
              }
              for (const data of [
                { state: { opened: [], items: [] } },
                { presetId: 'B', state: { opened: [], items: [] } },
                { presetId: 'PS20', state: { opened: [45], items: [] } },
                { presetId: 'PS20', state: { opened: [0, 0], items: [] } },
                { presetId: 'PS20', state: { opened: [0], items: [{ kind: 0, cells: [0, 2] }] } },
              ]) {
                let invalid = false;
                try {
                  await request('recommend', data);
                } catch {
                  invalid = true;
                }
                if (!invalid) throw Error(`Invalid request accepted: ${JSON.stringify(data)}`);
              }
              for (const test of fixtures.filter((item) => item.request.state.opened.length === 0)) {
                const actual = await request(test.op, test.request);
                if (JSON.stringify(actual) !== JSON.stringify(test.expected))
                  throw Error('Recovery differs from oracle');
              }
              return {
                status: 'passed',
                startupMs,
                firstRecommendationMs,
                firstPassTimings,
                timings,
                oracleCases: fixtures.length,
                samplePresets: Object.keys(shapes).length,
                samplesPerPreset: 10,
                impossibleCases: 2,
                invalidCases: 5,
                recoveryPassed: true,
              };
            } catch (error) {
              return { ...partial, error: String(error) };
            } finally {
              worker?.terminate();
            }
          },
          { backend, base, workerAsset: workerAssets[backend], fixtures: selectedFixtures, openingFixture },
        );
        run.status = run.result.status;
        if (run.result.error) throw Error(run.result.error);
        const expectedRuntime =
          backend === 'netwasm' ? '/runner/browser/NetWasmBridge.mjs' : '/runner/_framework/dotnet.js';
        const otherRuntime = backend === 'netwasm' ? '/runner/_framework/' : '/runner/browser/NetWasmBridge';
        if (!run.requests.some((item) => item.path.includes(expectedRuntime)))
          throw Error(`Missing ${backend} runtime`);
        if (run.requests.some((item) => item.path.includes(otherRuntime))) throw Error('Unexpected fallback runtime');
      } catch (error) {
        run.error = String(error);
        report.errors.push({ phase: run.status, iteration, backend, error: String(error) });
      } finally {
        activeRequests = null;
        await context.close();
        await save();
      }
      console.log(`${backend} iteration ${iteration + 1}: ${run.error || 'passed'}`);
    }
  }
  for (const backend of ['dotnet', 'netwasm']) {
    const requests = report.runs.filter((run) => run.backend === backend).flatMap((run) => run.requests);
    try {
      report.sizes[`${backend}Requested`] = await inventory(project, [
        ...new Set(requests.map((item) => resolve(project, item.path))),
      ]);
    } catch (error) {
      report.errors.push({ phase: 'requested-sizes', backend, error: String(error) });
    }
  }
  const summarize = (values) => {
    const sorted = values.toSorted((a, b) => a - b);
    return {
      count: sorted.length,
      median: sorted.length
        ? (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2
        : null,
      p95: sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null,
      total: sorted.length ? sorted.reduce((a, b) => a + b, 0) : null,
    };
  };
  report.summary = {};
  for (const backend of ['dotnet', 'netwasm']) {
    const runs = report.runs.filter((run) => run.backend === backend && run.result && !run.error);
    const timings = runs.flatMap((run) => run.result.timings);
    const firstPassTimings = runs.flatMap((run) => run.result.firstPassTimings);
    const summarizeByPreset = (items) =>
      Object.fromEntries(
        [...new Set(items.map((item) => item.presetId))].map((preset) => [
          preset,
          summarize(items.filter((item) => item.presetId === preset).map((item) => item.ms)),
        ]),
      );
    report.summary[backend] = {
      completedSuites: runs.length,
      startupFailures: report.runs.filter((run) => run.backend === backend && run.status === 'startupFailed').length,
      validationFailures: report.runs.filter((run) => run.backend === backend && run.status === 'validationFailed')
        .length,
      firstPassSuiteTotalMs: summarize(
        runs.map((run) => run.result.firstPassTimings.reduce((sum, item) => sum + item.ms, 0)),
      ),
      repeatedSuiteTotalMs: summarize(runs.map((run) => run.result.timings.reduce((sum, item) => sum + item.ms, 0))),
      firstPassMs: summarize(firstPassTimings.map((item) => item.ms)),
      firstPassByPreset: summarizeByPreset(firstPassTimings),
      startupMs: summarize(runs.map((run) => run.result.startupMs)),
      firstRecommendationMs: summarize(runs.map((run) => run.result.firstRecommendationMs)),
      allFixtureMs: summarize(timings.map((item) => item.ms)),
      byPreset: Object.fromEntries(
        [...new Set(timings.map((item) => item.presetId))].map((preset) => [
          preset,
          summarize(timings.filter((item) => item.presetId === preset).map((item) => item.ms)),
        ]),
      ),
    };
  }
} catch (error) {
  const phase = browser ? 'harness' : 'preflight';
  report.errors.push({ phase, error: String(error) });
  console.error(String(error));
} finally {
  if (browser) await browser.close();
  if (server.listening) await new Promise((done) => server.close(done));
  await save();
}
if (report.errors.length) process.exitCode = 1;
