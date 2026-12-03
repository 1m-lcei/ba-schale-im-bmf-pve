import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'vite';
import packageJson from './package.json' with { type: 'json' };
import { loadAchievementDefinitions } from './tools/achievements.ts';
import { creditsFile, frontendNotices, noticeFile } from './tools/browser-notices.mjs';

export default defineConfig(({ command, mode }) => {
  const definitions = loadAchievementDefinitions(command);
  return {
    base: './',
    define: {
      'import.meta.env.VITE_APP_VERSION': JSON.stringify(packageJson.version),
      'import.meta.env.VITE_RUNNER_BACKEND': JSON.stringify(mode === 'dotnet' ? 'dotnet' : 'netwasm'),
    },
    server: { watch: { ignored: ['**/bin/**', '**/obj/**', '**/dependencies/**', '**/artifacts/**', '**/.tmp/**'] } },
    build: { sourcemap: false },
    plugins: [
      {
        name: 'site-license',
        generateBundle() {
          this.emitFile({
            type: 'asset',
            fileName: 'LICENSE.txt',
            source: readFileSync(new URL('./LICENSE', import.meta.url)),
          });
        },
      },
      {
        name: 'load-achievements',
        enforce: 'pre',
        configureServer(server) {
          server.middlewares.use((request, response, next) => {
            const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
            let decoded: string;
            try {
              decoded = decodeURIComponent(pathname).replaceAll('\\', '/').toLowerCase();
            } catch {
              response.writeHead(400).end();
              return;
            }
            if (decoded.endsWith('/private/achievements.json')) {
              response.writeHead(403).end();
              return;
            }
            // A UI-only Vite session can run before either runner has been built.
            const notice = [creditsFile, noticeFile].find((file) => decoded.endsWith(`/runner/${file.toLowerCase()}`));
            if (notice && !existsSync(join(server.config.publicDir, 'runner', notice))) {
              response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(frontendNotices());
              return;
            }
            next();
          });
        },
        transform(_source, id) {
          if (!id.replaceAll('\\', '/').endsWith('/src/achievements.ts')) return;
          if (command === 'serve') return `export const ACHIEVEMENTS = ${JSON.stringify(definitions)};`;
          const payload = Buffer.from(JSON.stringify(definitions), 'utf8').toString('base64');
          return `export const ACHIEVEMENTS = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob('${payload}'), byte => byte.charCodeAt(0))));`;
        },
      },
    ],
  };
});
