import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const noticeFile = 'THIRD-PARTY-NOTICES.txt';
export const creditsFile = 'CREDITS.txt';
const root = fileURLToPath(new URL('../', import.meta.url));
const read = (path) =>
  readFileSync(path, 'utf8')
    .replace(/^\uFEFF/, '')
    .replaceAll('\r\n', '\n')
    .trim();
const section = (name, text) => `===== ${name} =====\n\n${text}\n\n`;
const vendored = (name) => read(join(root, 'tools/notices', name));

// The dev client also embeds Nano ID and Oxc helpers. Production embeds Vite's modulepreload helper.
export function frontendNotices() {
  const vite = createRequire(import.meta.url).resolve('vite/package.json');
  const rolldown = createRequire(vite).resolve('rolldown/package.json');
  return [
    section('Vite', read(join(dirname(vite), 'LICENSE.md')).split('\n# Licenses of bundled dependencies')[0]),
    section('Rolldown', read(join(dirname(rolldown), 'LICENSE'))),
    section('Vite dev client: Nano ID', vendored('NanoID-5.1.16.txt')),
    section('Vite dev client: Oxc runtime', vendored('oxc-runtime-0.158.0.txt')),
  ].join('');
}

export function writeRunnerNotices(backend, destination) {
  const project = join(root, 'tools', backend === 'netwasm' ? 'NetWasmBridge' : 'RunnerBridge');
  const assets = JSON.parse(read(join(project, 'obj/project.assets.json')));
  const packages = Object.entries(assets.libraries);
  const credits = new Map();
  const microsoft = new Map();
  function add(label, contents, texts = credits) {
    if (!texts.has(contents)) texts.set(contents, []);
    texts.get(contents).push(label);
  }
  function fromPackage(id, texts = credits) {
    const [key, library] = packages.find(([key]) => key.startsWith(`${id}/`)) ?? [];
    if (!library) throw Error(`Missing restored package: ${id}`);
    const folder = Object.keys(assets.packageFolders)
      .map((path) => join(path, library.path))
      .find(existsSync);
    if (!folder) throw Error(`Missing restored package directory: ${key}`);
    return (file) => add(`${key} — ${file}`, read(join(folder, file)), texts);
  }

  if (backend === 'netwasm') {
    const runtime = fromPackage('NetWasm.Runtime.Pack');
    runtime('LICENSE.txt');
    const version = packages.find(([key]) => key.startsWith('NetWasm.Runtime.Pack/'))[0].split('/')[1];
    add(
      'NetWasm CoreLib upstream notices',
      'Copyright (c) 2007-2025, Intel Corp. All rights reserved.\n' +
        'Copyright (C) 2008-2020 Advanced Micro Devices, Inc. All rights reserved.\n\n' +
        vendored(`NetWasm-CoreLib-${version}.txt`),
    );
    add('WASI Specification 0.2.11', vendored('WASI-0.2.11.txt'));
    const framework = fromPackage('NetWasm.App.Ref', microsoft);
    framework('licenses/Microsoft.NETCore.App.Ref/LICENSE.TXT');
    framework('licenses/Microsoft.NETCore.App.Ref/THIRD-PARTY-NOTICES.TXT');
  } else {
    const output = execFileSync(
      process.env.BROWSERTOOL_DOTNET || 'dotnet',
      [
        'msbuild',
        'RunnerBridge.csproj',
        '-t:ResolveFrameworkReferences',
        '-getItem:ResolvedRuntimePack',
        '-getProperty:EmscriptenSdkToolsPath',
      ],
      { cwd: project, encoding: 'utf8', windowsHide: true },
    );
    const { Items, Properties } = JSON.parse(output);
    const runtime = Items.ResolvedRuntimePack.find(
      (pack) => pack.Identity === 'Microsoft.NETCore.App.Runtime.Mono.browser-wasm',
    );
    if (!runtime) throw Error('Cannot locate the published browser runtime license');
    for (const file of ['LICENSE.TXT', 'THIRD-PARTY-NOTICES.TXT']) {
      add(
        `${runtime.Identity}/${runtime.NuGetPackageVersion} — ${file}`,
        read(join(runtime.PackageDirectory, file)),
        microsoft,
      );
    }
    const emscripten = join(Properties.EmscriptenSdkToolsPath, 'emscripten');
    add('Emscripten', read(join(emscripten, 'LICENSE')));
    add('Emscripten musl libc', read(join(emscripten, 'system/lib/libc/musl/COPYRIGHT')));
    add('ICU browser globalization data', vendored('ICU-72.txt'));
  }

  for (const [key, library] of packages) {
    const [id, version] = key.split('/');
    if (['ZLogger', 'Utf8StringInterpolation', 'ConsoleAppFramework'].includes(id)) {
      add(key, vendored(`${id}-${version}.txt`));
    } else if (/^(Microsoft\.(Extensions\.|Bcl\.)|System\.)/.test(id)) {
      add(key, '© Microsoft Corporation. All rights reserved. Licensed under the MIT License.', microsoft);
      const include = fromPackage(id, microsoft);
      for (const file of library.files.filter((file) => /^(LICENSE|THIRD-PARTY-NOTICES)\.TXT$/i.test(file)))
        include(file);
    }
  }
  const render = (texts) => [...texts].map(([contents, labels]) => section(labels.join('\n'), contents)).join('');
  const displayed = render(credits);
  writeFileSync(join(destination, creditsFile), displayed);
  writeFileSync(join(destination, noticeFile), displayed + render(microsoft));
}
