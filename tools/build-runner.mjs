import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandOutput, runnerBuildSource, runnerBundleSha256, runnerManifestName } from './runner-provenance.mjs';
import { creditsFile, frontendNotices, noticeFile, writeRunnerNotices } from './browser-notices.mjs';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const backend = process.argv[2] || 'netwasm';
if (!['netwasm', 'dotnet'].includes(backend)) throw Error(`Unknown runner backend: ${backend}`);
const runner = resolve(project, 'dependencies/SchaleImRunner/src/SchaleImRunner/SchaleImRunner.csproj');
if (!existsSync(runner)) {
  throw Error('dependencies/SchaleImRunner のサブモジュールを初期化してください。docs/DEVELOPMENT.md を参照。');
}
let bundle;
let manifest;
if (backend === 'netwasm') {
  await import('./build-netwasm.mjs');
  bundle = resolve(project, 'artifacts/netwasm/publish');
  if (!existsSync(resolve(bundle, 'browser/NetWasmBridge.mjs'))) throw Error('NetWasm bundle was not generated.');
  manifest = JSON.parse(readFileSync(resolve(bundle, '..', runnerManifestName), 'utf8'));
} else {
  const source = runnerBuildSource(project, backend);
  const dotnet = process.env.BROWSERTOOL_DOTNET || 'dotnet';
  const sdkVersion = commandOutput(dotnet, ['--version'], project);
  const publish = resolve(project, 'artifacts/dotnet/publish');
  if (dirname(publish) !== resolve(project, 'artifacts/dotnet')) throw Error('Invalid .NET publish path');
  rmSync(publish, { recursive: true, force: true });
  const build = spawnSync(dotnet, ['publish', resolve(project, 'tools/RunnerBridge'), '-c', 'Release', '-o', publish], {
    cwd: project,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (build.error) throw build.error;
  if (build.status !== 0) process.exit(build.status || 1);
  bundle = resolve(publish, 'wwwroot/_framework');
  if (!existsSync(resolve(bundle, 'dotnet.js')) || !existsSync(resolve(bundle, 'RunnerBridge.wasm')))
    throw Error('Runner WebAssembly bundle was not generated.');
  assert.deepEqual(runnerBuildSource(project, backend), source, '.NET runner sources changed during the build');
  manifest = {
    sdkVersion,
    targetFramework: 'net11.0',
    configuration: 'Release',
    ...source,
  };
  writeRunnerNotices('dotnet', resolve(bundle, '..'));
}
const destination = resolve(project, 'public/runner');
if (dirname(destination) !== resolve(project, 'public')) throw Error('Invalid generated bundle path');
rmSync(destination, { recursive: true, force: true });
mkdirSync(destination, { recursive: true });
cpSync(bundle, backend === 'netwasm' ? destination : resolve(destination, '_framework'), {
  recursive: true,
  filter: (file) => !file.endsWith('.map') && !file.endsWith('.pdb'),
});
if (backend === 'dotnet') {
  cpSync(resolve(bundle, '../opening-books'), resolve(destination, 'opening-books'), { recursive: true });
}
const frontend = frontendNotices();
for (const file of [creditsFile, noticeFile]) {
  const runtimeNotices = readFileSync(resolve(bundle, backend === 'dotnet' ? '..' : '.', file), 'utf8');
  writeFileSync(resolve(destination, file), runtimeNotices + frontend);
}
writeFileSync(resolve(destination, 'runtime.json'), `${JSON.stringify({ backend })}\n`);
writeFileSync(
  resolve(destination, runnerManifestName),
  `${JSON.stringify({ ...manifest, backend, bundleSha256: runnerBundleSha256(destination) }, null, 2)}\n`,
);
