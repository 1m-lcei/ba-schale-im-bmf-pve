import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ACHIEVEMENTS as dummy } from '../src/achievements';
import { loadAchievementDefinitions } from '../tools/achievements';

const project = resolve(fileURLToPath(new URL('..', import.meta.url)));
const key = 'BROWSERTOOL_ACHIEVEMENTS_BASE64';
const sample = dummy.map((entry, index) => ({
  ...entry,
  name: `Test name ${index}`,
  description: `Test description ${index}`,
  ...(index === 1 ? { unlockedDescription: 'Test unlocked description' } : {}),
}));
const encode = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64');

function rejected(action: () => unknown): Error {
  let error: unknown;
  try {
    action();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error instanceof Error, 'expected loader rejection');
  return error;
}

async function viteBuild(cwd: string, env: NodeJS.ProcessEnv): Promise<number> {
  const vite = resolve(project, 'node_modules/vite/bin/vite.js');
  return new Promise((resolveExit, reject) => {
    const child = spawn(process.execPath, [vite, 'build'], { cwd, env, stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('exit', (code) => resolveExit(code ?? -1));
  });
}

test('achievement loader validates local and CI inputs without exposing secrets', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'browsertool-achievements-'));
  const privatePath = join(directory, 'achievements.json');
  const missingPath = join(directory, 'missing.json');
  const original = process.env[key];
  assert.ok(resolve(directory).startsWith(`${resolve(tmpdir())}${sep}`));
  try {
    delete process.env[key];
    await writeFile(privatePath, JSON.stringify(sample));
    assert.deepEqual(loadAchievementDefinitions('build', privatePath), sample);
    assert.deepEqual(loadAchievementDefinitions('serve', privatePath), sample);
    assert.deepEqual(loadAchievementDefinitions('serve', missingPath), dummy);
    rejected(() => loadAchievementDefinitions('build', missingPath));
    await writeFile(privatePath, '{');
    rejected(() => loadAchievementDefinitions('serve', privatePath));
    await writeFile(privatePath, JSON.stringify(sample));

    const envOnly = sample.map((entry, index) => ({ ...entry, name: `CI name ${index}` }));
    process.env[key] = encode(envOnly);
    assert.deepEqual(loadAchievementDefinitions('build', privatePath), envOnly);
    assert.deepEqual(loadAchievementDefinitions('build', missingPath), envOnly);

    for (const invalid of [
      '',
      '!!!',
      ` ${encode(envOnly)}`,
      Buffer.from('{', 'utf8').toString('base64'),
      encode(sample.slice(0, 5)),
      encode([{ ...sample[0], id: sample[1].id }, ...sample.slice(1)]),
      encode([{ ...sample[0], id: 'unknown' }, ...sample.slice(1)]),
      ...['1', 0, 1.5, 7].map((id) => encode([{ ...sample[0], id }, ...sample.slice(1)])),
      encode([{ ...sample[0], medal: 'platinum' }, ...sample.slice(1)]),
      ...[null, 1, '', ' '].map((unlockedDescription) =>
        encode([{ ...sample[0], unlockedDescription }, ...sample.slice(1)]),
      ),
    ]) {
      process.env[key] = invalid;
      rejected(() => loadAchievementDefinitions('build', privatePath));
    }

    const canary = 'SENSITIVE_CANARY_DO_NOT_ECHO';
    const invalidSecret = encode([{ ...sample[0], name: canary, medal: 'platinum' }, ...sample.slice(1)]);
    process.env[key] = invalidSecret;
    const message = rejected(() => loadAchievementDefinitions('build', privatePath)).message;
    assert.ok(
      !message.includes(canary) && !message.includes(invalidSecret),
      'validation error must hide secret values',
    );
  } finally {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
    await rm(directory, { recursive: true, force: true });
  }
});

test('production build fails without private data and succeeds with CI env alone', async () => {
  const directory = await mkdtemp(join(project, '.secret-build-test-'));
  assert.ok(resolve(directory).startsWith(`${project}${sep}`));
  try {
    await cp(resolve(project, 'src'), join(directory, 'src'), { recursive: true });
    await mkdir(join(directory, 'tools'));
    await copyFile(resolve(project, 'tools/achievements.ts'), join(directory, 'tools/achievements.ts'));
    await copyFile(resolve(project, 'tools/browser-notices.mjs'), join(directory, 'tools/browser-notices.mjs'));
    await copyFile(resolve(project, 'index.html'), join(directory, 'index.html'));
    await copyFile(resolve(project, 'LICENSE'), join(directory, 'LICENSE'));
    await copyFile(resolve(project, 'package.json'), join(directory, 'package.json'));
    await copyFile(resolve(project, 'vite.config.ts'), join(directory, 'vite.config.ts'));

    const environment = { ...process.env };
    delete environment[key];
    assert.notEqual(await viteBuild(directory, environment), 0, 'missing secret must stop production build');
    environment[key] = encode(sample);
    assert.equal(await viteBuild(directory, environment), 0, 'CI env alone must build without private JSON');
    const dist = join(directory, 'dist');
    const files = await readdir(dist, { recursive: true });
    assert.ok(files.some((file) => /(?:^|[/\\])index-.*\.js$/.test(file)));
    for (const file of files.filter((path) => /\.(?:html|css|m?js|json|svg|map|txt)$/i.test(path))) {
      const content = await readFile(join(dist, file), 'utf8');
      for (const entry of sample)
        for (const plain of [entry.name, entry.description, entry.unlockedDescription])
          if (plain !== undefined) assert.ok(!content.includes(plain), `${file} leaks plaintext achievement metadata`);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
