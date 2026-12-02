import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('replaces the oracle fixture only after generation succeeds', { timeout: 120_000 }, (t) => {
  const root = mkdtempSync(resolve(tmpdir(), 'runner-oracle-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  const dotnet = (...args) => spawnSync(process.env.BROWSERTOOL_DOTNET || 'dotnet', args, { cwd, encoding: 'utf8' });
  const build = dotnet(
    'build',
    'tools/RunnerOracle',
    '-c',
    'Release',
    '-p:RuntimeIdentifier=',
    '--artifacts-path',
    root,
  );
  assert.equal(build.status, 0, build.error?.message || build.stdout + build.stderr);

  const output = resolve(root, 'bin/RunnerOracle/release');
  const oracle = resolve(output, 'RunnerOracle.dll');
  const book = resolve(output, 'opening-books/PS11-L08-d4.book.json');
  const fixtures = resolve(root, 'fixtures');
  mkdirSync(fixtures);
  const fixture = resolve(fixtures, 'oracle.jsonl');
  writeFileSync(fixture, 'previous fixture\n');
  renameSync(book, `${book}.bak`);
  const failed = dotnet(oracle, fixture);
  assert.notEqual(failed.status, 0);
  assert.match(failed.stdout, /PS09 completed/);
  assert.match(failed.stderr, /PS11-L08-d4\.book\.json/);
  assert.equal(readFileSync(fixture, 'utf8'), 'previous fixture\n');
  assert.deepEqual(readdirSync(fixtures), ['oracle.jsonl']);

  renameSync(`${book}.bak`, book);
  const succeeded = dotnet(oracle, fixture);
  assert.equal(succeeded.status, 0, succeeded.error?.message || succeeded.stdout + succeeded.stderr);
  assert.ok(readFileSync(fixture).equals(readFileSync(resolve(cwd, 'tests/fixtures/runner-oracle.jsonl'))));
  assert.deepEqual(readdirSync(fixtures), ['oracle.jsonl']);
});
