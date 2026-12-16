import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { isTrustedRequest, sendJson } from './http.ts';

const request = (host: string, origin?: string) => ({ headers: { host, origin } }) as IncomingMessage;

describe('isTrustedRequest', () => {
  it.each([
    ['this machine', '127.0.0.1:8787', undefined],
    ['this machine by name, from its own page', 'localhost:8787', 'http://localhost:8787'],
    ['the tailnet through tailscale serve', 'box.tail1234.ts.net', 'https://box.tail1234.ts.net'],
    ['the tailnet on a port of its own', 'box.tail1234.ts.net:8787', 'https://box.tail1234.ts.net:8787'],
    ['a LAN address', '192.168.1.20:8787', 'http://192.168.1.20:8787'],
    ['a MagicDNS short name', 'box:8787', 'http://box:8787'],
    ['IPv6 loopback', '[::1]:8787', 'http://[::1]:8787'],
  ])('accepts %s', (_, host, origin) => {
    expect(isTrustedRequest(request(host, origin))).toBe(true);
  });

  it.each([
    ['a page on another site', '127.0.0.1:8787', 'https://evil.com'],
    ['a sandboxed page', '127.0.0.1:8787', 'null'],
    ['a domain pointed at this machine', 'evil.com:8787', undefined],
    ['a domain pointed at this machine, from its own page', 'evil.com:8787', 'http://evil.com:8787'],
    ['a page on a public address', '127.0.0.1:8787', 'http://203.0.113.5'],
    ['another tailnet\u2019s page', 'box.tail1234.ts.net', 'https://evil.tail9999.ts.net'],
    ['another app on this machine', '127.0.0.1:8787', 'http://127.0.0.1:8790'],
  ])('refuses %s', (_, host, origin) => {
    expect(isTrustedRequest(request(host, origin))).toBe(false);
  });
});

describe('sendJson', () => {
  const bars = Array.from({ length: 500 }, (_, t) => ({ t, o: 1, h: 2, l: 0, c: 1, v: 10 }));

  async function ask(body: unknown, encoding: string) {
    const server = createServer((_req, res) => void sendJson(res, 200, body));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/`, { headers: { 'Accept-Encoding': encoding } });
      return { packed: res.headers.get('content-encoding'), body: await res.json() };
    } finally {
      server.close();
    }
  }

  it('compresses long answers for clients that take it', async () => {
    expect(await ask(bars, 'gzip, deflate')).toEqual({ packed: 'gzip', body: bars });
    expect(await ask(bars, 'identity')).toEqual({ packed: null, body: bars });
    expect(await ask({ ok: true }, 'gzip')).toEqual({ packed: null, body: { ok: true } });
  });
});
