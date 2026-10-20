import { afterEach, describe, expect, it, vi } from 'vitest';
import { BinanceFeed } from './binance';
import { feedErrorKind } from './types';

const respond = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

async function kindOf(fetchMock: typeof fetch) {
  vi.stubGlobal('fetch', fetchMock);
  return new BinanceFeed().fetchCandles('BINANCE:NOPE', '1h').then(
    () => null,
    (err: unknown) => ({ kind: feedErrorKind(err), message: (err as Error).message }),
  );
}

describe('feed errors', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reports an unknown symbol as not found, with the exchange message instead of raw JSON', async () => {
    expect(await kindOf(respond(400, { code: -1121, msg: 'Invalid symbol.' }))).toEqual({
      kind: 'not-found',
      message: 'Binance: Invalid symbol.',
    });
  });

  it('treats server errors as temporary', async () => {
    expect((await kindOf(respond(503, null)))?.kind).toBe('unavailable');
  });

  it('treats a failed fetch as a network problem', async () => {
    const offline = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect((await kindOf(offline))?.kind).toBe('network');
  });

  // Last: a rate limit pauses the exchange for the rest of the minute.
  it('treats a rate limit as busy', async () => {
    expect((await kindOf(respond(429, { msg: 'Too many requests' })))?.kind).toBe('busy');
  });
});
