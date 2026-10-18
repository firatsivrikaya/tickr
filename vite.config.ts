import { configDefaults } from 'vitest/config';
import { defineConfig, loadEnv, type Connect } from 'vite';
import { createStocksApi } from './server/api.ts';
import { stockConfig } from './server/config.ts';

export default defineConfig(({ mode }) => {
  const handle = createStocksApi(stockConfig(loadEnv(mode, process.cwd(), 'ALPACA_')));
  const middleware: Connect.NextHandleFunction = (req, res, next) => {
    handle(req, res).then((handled) => handled || next(), next);
  };
  return {
    test: { exclude: [...configDefaults.exclude, '.claude/**'] },
    plugins: [
      {
        name: 'tickr-stocks-api',
        configureServer: (server) => void server.middlewares.use(middleware),
        configurePreviewServer: (server) => void server.middlewares.use(middleware),
      },
    ],
  };
});
