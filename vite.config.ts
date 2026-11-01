import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { configDefaults } from 'vitest/config';
import { defineConfig, loadEnv, type Connect, type PreviewServer, type ViteDevServer } from 'vite';
import { createApp } from './server/app.ts';
import { appOptions } from './server/config.ts';

const commit = (() => {
  try {
    const args = ['describe', '--always', '--dirty', '--abbrev=7', '--exclude=*'];
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
})();
const { version } = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8')) as { version: string };

export default defineConfig(({ mode }) => {
  // Created lazily: `vite build` and Vitest load this config too, and must not open sockets or touch data.
  const attach = (server: ViteDevServer | PreviewServer) => {
    if (process.env.VITEST) {
      return;
    }
    // Each server holds its data in memory and rewrites whole files, so two on one directory lose each other's changes.
    const app = createApp(appOptions({ TICKR_DATA_DIR: 'data-dev', ...loadEnv(mode, process.cwd(), ['ALPACA_', 'TICKR_']) }));
    const middleware: Connect.NextHandleFunction = (req, res, next) => {
      app.handle(req, res).then((handled) => handled || next(), next);
    };
    server.middlewares.use(middleware);
    server.httpServer?.on('close', app.close);
  };
  return {
    define: { __TICKR_VERSION__: JSON.stringify(commit ? `${version} · ${commit}` : version) },
    test: { exclude: [...configDefaults.exclude, '.claude/**'] },
    // Agent worktrees live inside the project; their files changing must not reload the running app.
    server: { watch: { ignored: ['**/.claude/**'] } },
    plugins: [{ name: 'tickr-api', configureServer: attach, configurePreviewServer: attach }],
  };
});
