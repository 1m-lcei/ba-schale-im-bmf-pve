import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  fileSha256,
  runnerBuildSource,
  runnerBundleSha256,
  runnerManifestName,
  verifyRunnerManifest,
} from '../tools/runner-provenance.mjs';

test('rejects a missing, stale or mismatched .NET runner distribution', (t) => {
  const root = mkdtempSync(resolve(tmpdir(), 'runner-provenance-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const framework = resolve(root, '_framework');
  const wasm = resolve(framework, 'RunnerBridge.wasm');
  mkdirSync(framework);
  writeFileSync(wasm, 'original assembly');
  const source = {
    runnerCommit: 'current-runner',
    sourceSha256: { bridge: 'current-bridge', project: 'current-project' },
  };
  const manifest = {
    backend: 'dotnet',
    runnerDirty: false,
    runnerCommit: source.runnerCommit,
    sourceSha256: source.sourceSha256,
    bundleSha256: runnerBundleSha256(root),
  };
  const writeManifest = (override = {}) =>
    writeFileSync(resolve(root, runnerManifestName), JSON.stringify({ ...manifest, ...override }));
  const verify = () => verifyRunnerManifest(root, 'dotnet', source);

  assert.throws(verify, /Missing or invalid build manifest/);
  writeManifest({ runnerCommit: 'different-runner' });
  assert.throws(verify, /Runner commit mismatch/);
  writeManifest({ runnerDirty: true });
  assert.throws(verify, /dirty runner checkout/);
  writeManifest({ sourceSha256: { ...source.sourceSha256, bridge: 'different-bridge' } });
  assert.throws(verify, /Source mismatch \(bridge\)/);
  writeManifest({ sourceSha256: { ...source.sourceSha256, project: 'different-project' } });
  assert.throws(verify, /Source mismatch \(project\)/);
  writeManifest({ backend: 'netwasm' });
  assert.throws(verify, /Backend mismatch/);
  writeManifest();
  assert.deepEqual(verify(), manifest);
  writeFileSync(wasm, 'different assembly');
  assert.throws(verify, /Runner files mismatch/);
});

test('requires current SDK and publish scripts for both runner distributions', (t) => {
  const root = mkdtempSync(resolve(tmpdir(), 'runner-provenance-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(resolve(root, 'runner.wasm'), 'original assembly');
  const bundleSha256 = runnerBundleSha256(root);
  const project = fileURLToPath(new URL('..', import.meta.url));
  const runner = { runnerCommit: 'current-runner', runnerDirty: false, bridgeSha256: 'current-bridge' };
  const commonInputs = { globalJson: 'global.json', buildRunner: 'tools/build-runner.mjs' };

  for (const [backend, inputs] of [
    ['dotnet', commonInputs],
    ['netwasm', { ...commonInputs, buildNetWasm: 'tools/build-netwasm.mjs' }],
  ]) {
    const source = runnerBuildSource(project, backend, runner);
    const manifest = { ...source, backend, bundleSha256 };
    const writeManifest = (sourceSha256) =>
      writeFileSync(resolve(root, runnerManifestName), JSON.stringify({ ...manifest, sourceSha256 }));

    for (const [name, path] of Object.entries(inputs)) {
      assert.equal(source.sourceSha256[name], fileSha256(resolve(project, path)));
      const stale = { ...source.sourceSha256 };
      delete stale[name];
      writeManifest(stale);
      const rebuild = new RegExp(`Source mismatch \\(${name}\\).*Rebuild the site`);
      assert.throws(() => verifyRunnerManifest(root, backend, source), rebuild);
      writeManifest({ ...stale, [name]: 'previous input hash' });
      assert.throws(() => verifyRunnerManifest(root, backend, source), rebuild);
    }

    writeManifest(source.sourceSha256);
    assert.deepEqual(verifyRunnerManifest(root, backend, source), manifest);
  }
});
