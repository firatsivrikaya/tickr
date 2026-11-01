import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { isTrustedRequest } from './http.ts';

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
