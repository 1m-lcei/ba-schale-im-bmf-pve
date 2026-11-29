import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandOutput, fileSha256, runnerBuildSource, runnerManifestName } from './runner-provenance.mjs';
import { writeRunnerNotices } from './browser-notices.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const project = resolve(root, 'tools/NetWasmBridge');
const output = resolve(root, 'artifacts/netwasm');
const publish = resolve(output, 'publish');
const manifest = resolve(output, runnerManifestName);
if (dirname(publish) !== output) throw Error('Invalid NetWasm publish path');
mkdirSync(output, { recursive: true });
rmSync(publish, { recursive: true, force: true });
rmSync(manifest, { force: true });
const dotnet = process.env.BROWSERTOOL_DOTNET || 'dotnet';
const source = runnerBuildSource(root, 'netwasm');
const { Properties } = JSON.parse(
  commandOutput(
    dotnet,
    ['msbuild', '-getProperty:NETCoreSdkVersion,NetWasmSdkPackageVersion,TargetFramework'],
    project,
  ),
);
const result = spawnSync(
  dotnet,
  [
    'publish',
    '-c',
    'Release',
    '-p:Optimize=false',
    '-p:NetWasmOptimization=O1',
    '-p:UseSizeOptimizedLinq=true',
    '-o',
    publish,
  ],
  { cwd: project, encoding: 'utf8', windowsHide: true },
);
writeFileSync(resolve(output, 'build.log'), (result.stdout || '') + (result.stderr || ''));
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
const books = ['PS09-L08', 'PS11-L08', 'PS17-L08', 'PS18-L08', 'PS20-G10'].map((name) => `${name}-d4.book.json`);
const bookOutput = resolve(publish, 'opening-books');
writeRunnerNotices('netwasm', publish);
mkdirSync(bookOutput, { recursive: true });
for (const name of books) {
  copyFileSync(resolve(root, 'dependencies/SchaleImRunner/data/opening-books/depth4', name), resolve(bookOutput, name));
}
assert.deepEqual(runnerBuildSource(root, 'netwasm'), source, 'NetWasm runner sources changed during the build');
writeFileSync(
  manifest,
  `${JSON.stringify(
    {
      sdkVersion: Properties.NETCoreSdkVersion,
      netWasmSdkVersion: Properties.NetWasmSdkPackageVersion,
      targetFramework: Properties.TargetFramework,
      javaScriptHost: 'page',
      configuration: 'Release',
      optimize: false,
      netWasmOptimization: 'O1',
      useSizeOptimizedLinq: true,
      diagnostics: false,
      ...source,
      wasmSha256: fileSha256(resolve(publish, 'browser/NetWasmBridge.wasm')),
      bookSha256: Object.fromEntries(books.map((name) => [name, fileSha256(resolve(bookOutput, name))])),
    },
    null,
    2,
  )}\n`,
);
