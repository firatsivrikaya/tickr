import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKeysApi, gatewayOf, isLocalRequest, trustGateway, updateEnvFile } from './keysApi.ts';

const request = (remoteAddress: string, host: string, origin?: string) =>
  ({ socket: { remoteAddress }, headers: { host, ...(origin ? { origin } : {}) } }) as unknown as IncomingMessage;

describe('isLocalRequest', () => {
  it('accepts requests from this machine', () => {
    expect(isLocalRequest(request('127.0.0.1', 'localhost:5173', 'http://localhost:5173'))).toBe(true);
    expect(isLocalRequest(request('::1', '[::1]:8787'))).toBe(true);
    expect(isLocalRequest(request('::ffff:127.0.0.1', '127.0.0.1:8787'))).toBe(true);
  });

  it('rejects other machines, proxied hosts and foreign origins', () => {
    expect(isLocalRequest(request('192.168.1.20', 'localhost:5173'))).toBe(false);
    expect(isLocalRequest(request('127.0.0.1', 'charts.example.com'))).toBe(false);
    expect(isLocalRequest(request('127.0.0.1', 'localhost:5173', 'https://evil.example'))).toBe(false);
  });
});

const ROUTES = [
  'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT',
  'eth0\t00000000\t010013AC\t0003\t0\t0\t0\t00000000\t0\t0\t0',
  'eth0\t000013AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0',
].join('\n');

describe('a container gateway', () => {
  it('is read from the default route', () => {
    expect(gatewayOf(ROUTES)).toBe('172.19.0.1');
    expect(gatewayOf('')).toBeNull();
    expect(gatewayOf(ROUTES.split('\n').filter((line) => !line.includes('0003')).join('\n'))).toBeNull();
  });

  it('counts as this machine only once trusted, and only under a local host name', () => {
    expect(isLocalRequest(request('172.19.0.1', 'localhost:8787'))).toBe(false);
    expect(trustGateway(ROUTES)).toBe('172.19.0.1');
    expect(isLocalRequest(request('172.19.0.1', 'localhost:8787'))).toBe(true);
    expect(isLocalRequest(request('::ffff:172.19.0.1', '127.0.0.1:8787', 'http://127.0.0.1:8787'))).toBe(true);
    expect(isLocalRequest(request('172.19.0.1', 'tickr.example.com'))).toBe(false);
    expect(isLocalRequest(request('172.19.0.7', 'localhost:8787'))).toBe(false);
  });
});

describe('updateEnvFile', () => {
  it('replaces, appends and removes keys while keeping other lines', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'tickr-env-')), '.env.local');
    await writeFile(path, '# note\nALPACA_KEY_ID=old\nOTHER=1\nALPACA_TRADING_URL=x\n');
    await updateEnvFile(path, { ALPACA_KEY_ID: 'NEW', ALPACA_SECRET_KEY: 'S', ALPACA_TRADING_URL: null });
    expect(await readFile(path, 'utf8')).toBe('# note\nALPACA_KEY_ID=NEW\nOTHER=1\nALPACA_SECRET_KEY=S\n');
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it('creates the file when it does not exist', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'tickr-env-')), '.env.local');
    await updateEnvFile(path, { ALPACA_KEY_ID: 'K', GONE: null });
    expect(await readFile(path, 'utf8')).toBe('ALPACA_KEY_ID=K\n');
  });
});

describe('changing saved keys', () => {
  const OLD = 'ALPACA_KEY_ID=OLDKEY01\nALPACA_SECRET_KEY=OLDSECRET\nOTHER=1\n';
  const send = async (method: string, body?: unknown) => {
    const path = join(await mkdtemp(join(tmpdir(), 'tickr-env-')), '.env.local');
    await writeFile(path, OLD);
    const apply = vi.fn();
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
      method,
      url: '/api/us/keys',
      socket: { remoteAddress: '127.0.0.1' },
      headers: { host: 'localhost:8787', 'content-type': 'application/json' },
    }) as unknown as IncomingMessage;
    let status = 0;
    let text = '';
    const res = {
      setHeader: () => res,
      writeHead: (code: number) => {
        status = code;
        return res;
      },
      end: (data?: unknown) => {
        text = String(data ?? '');
        return res;
      },
    };
    await createKeysApi(path, () => null, apply)(req, res as unknown as ServerResponse);
    return { status, text, apply, file: await readFile(path, 'utf8') };
  };
  const NEW = { keyId: 'NEWKEY01', secret: 'NEWSECRET' };

  afterEach(() => vi.unstubAllGlobals());

  it('replaces them once Alpaca accepts the new ones', async () => {
    vi.stubGlobal('fetch', async () => new Response('{}'));
    const { status, apply, file } = await send('POST', NEW);
    expect(status).toBe(200);
    expect(apply).toHaveBeenCalledOnce();
    expect(file).toContain('ALPACA_KEY_ID=NEWKEY01\nALPACA_SECRET_KEY=NEWSECRET\nOTHER=1\n');
  });

  it('keeps the old ones when Alpaca refuses the new ones', async () => {
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 401 }));
    const { status, text, apply, file } = await send('POST', NEW);
    expect(status).toBe(400);
    expect(text).toContain('rejected these keys');
    expect(apply).not.toHaveBeenCalled();
    expect(file).toBe(OLD);
  });

  it('keeps the old ones, and does not blame the new ones, when Alpaca cannot be reached', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    const { status, text, file } = await send('POST', NEW);
    expect(status).toBe(502);
    expect(text).toContain('Could not reach Alpaca');
    expect(file).toBe(OLD);
  });

  it('leaves them blank when removed, so a .env file cannot bring its own back', async () => {
    const { status, apply, file } = await send('DELETE');
    expect(status).toBe(200);
    expect(apply).toHaveBeenCalledWith(null);
    expect(file).toBe('ALPACA_KEY_ID=\nALPACA_SECRET_KEY=\nOTHER=1\n');
  });
});
