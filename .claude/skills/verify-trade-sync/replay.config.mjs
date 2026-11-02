import { dirname, resolve } from 'node:path';

const here = dirname(new URL(import.meta.url).pathname);

export default {
  root: here,
  resolve: { alias: { '@repo': process.env.TICKR_REPO ?? resolve(here, '../../..') } },
  test: { include: ['replay.vtest.ts'], environment: 'node' },
};
