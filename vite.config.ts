import { configDefaults } from 'vitest/config';
import { defineConfig, loadEnv, type Connect, type PreviewServer, type ViteDevServer } from 'vite';
import { createApp } from './server/app.ts';
import { appOptions } from './server/config.ts';

export default defineConfig(({ mode }) => {
  // Created lazily: `vite build` and Vitest load this config too, and must not open sockets or touch data.
  const attach = (server: ViteDevServer | PreviewServer) => {
    if (process.env.VITEST) {
      return;
    }
    const app = createApp(appOptions(loadEnv(mode, process.cwd(), ['ALPACA_', 'TICKR_'])));
    const middleware: Connect.NextHandleFunction = (req, res, next) => {
      app.handle(req, res).then((handled) => handled || next(), next);
    };
    server.middlewares.use(middleware);
    server.httpServer?.on('close', app.close);
  };
  return {
    test: { exclude: [...configDefaults.exclude, '.claude/**'], setupFiles: ['src/indicators/testSetup.ts'] },
    // Agent worktrees live inside the project; their files changing must not reload the running app.
    server: { watch: { ignored: ['**/.claude/**'] } },
    plugins: [{ name: 'tickr-api', configureServer: attach, configurePreviewServer: attach }],
  };
});
