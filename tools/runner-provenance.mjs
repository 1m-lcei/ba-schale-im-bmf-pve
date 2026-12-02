import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

export const runnerManifestName = 'build-manifest.json';
const runnerPath = 'dependencies/SchaleImRunner';

export const commandOutput = (command, args, cwd) =>
  execFileSync(command, args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
export const fileSha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

function runnerSource(project) {
  const git = (...args) => commandOutput('git', ['-C', runnerPath, ...args], project);
  return {
    runnerCommit: git('rev-parse', 'HEAD'),
    runnerDirty: git('status', '--porcelain', '--untracked-files=all') !== '',
    bridgeSha256: fileSha256(resolve(project, 'tools/RunnerBridge/Program.cs')),
  };
}

export function runnerBuildSource(project, backend, source = runnerSource(project)) {
  const files = {
    packages: 'tools/Directory.Packages.props',
    globalJson: 'global.json',
    buildRunner: 'tools/build-runner.mjs',
    ...(backend === 'netwasm'
      ? {
          buildNetWasm: 'tools/build-netwasm.mjs',
          project: 'tools/NetWasmBridge/NetWasmBridge.csproj',
          cudaShim: 'tools/NetWasmBridge/CudaOwner.cs',
        }
      : { project: 'tools/RunnerBridge/RunnerBridge.csproj' }),
  };
  return {
    runnerCommit: source.runnerCommit,
    runnerDirty: source.runnerDirty,
    sourceSha256: {
      bridge: source.bridgeSha256,
      ...Object.fromEntries(Object.entries(files).map(([key, path]) => [key, fileSha256(resolve(project, path))])),
    },
  };
}

export function comparisonSource(project) {
  const source = runnerSource(project);
  const pinnedCommit = commandOutput('git', ['rev-parse', `HEAD:${runnerPath}`], project);
  assert.equal(source.runnerCommit, pinnedCommit, 'Check out the pinned runner commit before comparing');
  assert.equal(source.runnerDirty, false, 'Comparison requires a clean runner checkout');
  return source;
}

export function runnerBundleSha256(root) {
  const paths = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, resolve(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .filter((path) => path !== runnerManifestName)
    .sort();
  const hash = createHash('sha256');
  for (const path of paths) hash.update(`${path}\0${fileSha256(resolve(root, path))}\n`);
  return hash.digest('hex');
}

export function verifyRunnerManifest(root, backend, source) {
  const label = `${backend} distribution (${root})`;
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(resolve(root, runnerManifestName), 'utf8'));
  } catch (error) {
    throw Error(`Missing or invalid build manifest for ${label}. Rebuild the site.`, { cause: error });
  }
  assert.equal(manifest?.backend, backend, `Backend mismatch for ${label}. Rebuild the site.`);
  assert.equal(manifest.runnerCommit, source.runnerCommit, `Runner commit mismatch for ${label}. Rebuild the site.`);
  assert.equal(manifest.runnerDirty, false, `Build used a dirty runner checkout for ${label}. Rebuild the site.`);
  for (const [file, expected] of Object.entries(source.sourceSha256)) {
    assert.equal(manifest.sourceSha256?.[file], expected, `Source mismatch (${file}) for ${label}. Rebuild the site.`);
  }
  assert.equal(
    manifest.bundleSha256,
    runnerBundleSha256(root),
    `Runner files mismatch for ${label}. Rebuild the site.`,
  );
  return manifest;
}
