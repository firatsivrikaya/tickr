import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SettingsCopy } from '../shared/settings.ts';
import type { Candle, CandleRequest } from '../src/data/types.ts';
import { KEYS } from '../src/keys.ts';
import { listenForMcp, McpServer, socketPath } from './mcpProtocol.ts';
import { MCP_INSTRUCTIONS, mcpTools, type McpSources } from './mcpTools.ts';

const HOUR = 3_600_000;
const bar = (i: number): Candle => ({ time: i * HOUR, open: i, high: i + 1, low: i - 1, close: i, volume: 10 });
const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };

const entries = {
  [KEYS.settings]: JSON.stringify({ watchlists: [{ id: 'w', name: 'Tech', symbols: ['NASDAQ:AAPL'] }, { broken: true }], theme: 'dark' }),
  [KEYS.layouts]: JSON.stringify([
    { id: 'l', name: 'Main', updated: 0, panes: [{ symbol: 'NASDAQ:AAPL', interval: '1h', indicators: [{ uid: 'u', id: 'sma', params: { length: 3 } }] }] },
  ]),
  [KEYS.scripts]: JSON.stringify([
    { id: 'mine', name: 'Twice', source: '//@version=6\nindicator("Twice")\nplot(close * 2, "Twice")', updated: 0 },
    { id: 'weekly', name: 'Other', source: '//@version=6\nindicator("Other")\nplot(request.security("BINANCE:ETHUSDT", "", close), "ETH")', updated: 0 },
  ]),
};

let requests: { symbol: string; opts?: CandleRequest }[];
let mcp: McpServer;

beforeEach(() => {
  requests = [];
  const sources: McpSources = {
    settings: (): SettingsCopy => ({ version: 1, entries }),
    alerts: () => ({
      alerts: [{ id: 'a', symbol: 'NASDAQ:AAPL', condition: 'crossUp', price: 200, repeat: false, active: true, created: 0 }],
      log: [
        { alertId: 'a', symbol: 'NASDAQ:AAPL', text: 'AAPL crossing up 200', price: 200, time: 5 },
        { alertId: 'portfolio', symbol: 'NASDAQ:AAPL', text: 'You lost $900 today', price: 1, time: 6 },
      ],
    }),
    listAlerts: () => [],
    bars: () => ({
      fetchCandles: (symbol, _interval, opts) => {
        requests.push({ symbol, opts });
        if (symbol === 'NASDAQ:NOPE') {
          return Promise.reject(new Error('Unknown symbol'));
        }
        return Promise.resolve(Array.from({ length: Math.min(opts?.limit ?? 100, 50) }, (_, i) => bar(i + (symbol === 'BINANCE:ETHUSDT' ? 1000 : 0))).map((c, i) => ({ ...c, time: i * HOUR })));
      },
      subscribeCandles: () => () => {},
    }),
    filings: () => Promise.resolve([]),
  };
  mcp = new McpServer('1.2.3', MCP_INSTRUCTIONS, mcpTools(sources));
});

interface Answer {
  id?: number;
  result?: Record<string, unknown> & { content?: { text: string }[]; isError?: boolean; tools?: { name: string; annotations: object }[] };
  error?: { code: number; data?: unknown };
}
const ask = async (method: string, params: object = {}, session = mcp.open()) =>
  (await mcp.receive(session, JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { _meta: meta, ...params } }))) as Answer;
const call = async (name: string, args: object = {}) => {
  const { result } = await ask('tools/call', { name, arguments: args });
  return result!.isError ? result!.content![0].text : JSON.parse(result!.content![0].text);
};

describe('the MCP protocol', () => {
  it('answers a current client, which names its version on each request', async () => {
    const { result } = await ask('server/discover');
    expect(result).toMatchObject({ resultType: 'complete', supportedVersions: ['2026-07-28', '2025-11-25', '2025-06-18'], capabilities: { tools: {} } });
    expect(result!._meta).toMatchObject({ 'io.modelcontextprotocol/serverInfo': { name: 'tickr', version: '1.2.3' } });
    expect(result!.ttlMs).toBeGreaterThan(0);
  });

  it('refuses a version it does not know, naming the ones it does, and a request without one', async () => {
    const old = await ask('tools/list', { _meta: { ...meta, 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } });
    expect(old.error).toMatchObject({ code: -32022, data: { requested: '1900-01-01' } });
    expect((await ask('tools/list', { _meta: {} })).error!.code).toBe(-32602);
  });

  it('answers an earlier client, which opens with a handshake', async () => {
    const session = mcp.open();
    const hello = await ask('initialize', { _meta: undefined, protocolVersion: '2025-06-18' }, session);
    expect(hello.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'tickr' } });
    expect(await mcp.receive(session, '{"jsonrpc":"2.0","method":"notifications/initialized"}')).toBeNull();
    const { result } = await ask('tools/list', { _meta: undefined }, session);
    expect(result).not.toHaveProperty('resultType');
    expect(result!.tools!.length).toBeGreaterThan(0);
  });

  it('answers malformed and unknown requests with errors', async () => {
    const error = async (line: string) => ((await mcp.receive(mcp.open(), line)) as Answer).error!.code;
    expect(await error('{')).toBe(-32700);
    expect(await error('[]')).toBe(-32600);
    expect(await error('null')).toBe(-32600);
    expect((await ask('resources/list')).error!.code).toBe(-32601);
    expect((await ask('tools/call', { name: 'delete_alert' })).error!.code).toBe(-32602);
  });

  it('offers only tools that read', async () => {
    const { result } = await ask('tools/list');
    expect(result!.tools!.map((t) => t.name)).toEqual(['list_watchlists', 'list_charts', 'list_alerts', 'list_indicators', 'get_bars']);
    expect(result!.tools!.every((t) => (t.annotations as { readOnlyHint: boolean }).readOnlyHint)).toBe(true);
  });

  it('stops answering past its limit of calls a minute', async () => {
    for (let i = 0; i < 60; i++) {
      await call('list_watchlists');
    }
    expect(await call('list_watchlists')).toContain('60 tool calls a minute');
  });
});

describe('the MCP tools', () => {
  it('reads watchlists, saved charts and alerts, and leaves the portfolio out', async () => {
    expect(await call('list_watchlists')).toEqual({ watchlists: [{ name: 'Tech', symbols: ['NASDAQ:AAPL'] }] });
    const { layouts } = await call('list_charts');
    expect(layouts[0].charts[0]).toMatchObject({ symbol: 'NASDAQ:AAPL', interval: '1h', indicators: [{ id: 'sma', params: { length: 3 } }] });
    const alerts = await call('list_alerts');
    expect(alerts.alerts[0]).toMatchObject({ symbol: 'NASDAQ:AAPL', condition: 'price crossing up 200.00', active: true });
    expect(alerts.firings).toHaveLength(1);
    expect(JSON.stringify(alerts)).not.toContain('lost');
  });

  it('gives candles with indicator values on the same rows, as background work', async () => {
    const out = await call('get_bars', { symbol: 'NASDAQ:AAPL', interval: '1h', bars: 2, indicators: [{ id: 'sma', params: { length: 3 } }, { id: 'script:mine' }] });
    expect(out.columns).toEqual(['openTime', 'open', 'high', 'low', 'close', 'volume', 'SMA 3', expect.stringContaining('Twice')]);
    expect(out.rows[1]).toEqual(['1970-01-03T01:00:00.000Z', 49, 50, 48, 49, 10, 48, 98]);
    expect(requests[0].opts).toMatchObject({ background: true, regularHours: true });
  });

  it('loads the other series a script reads', async () => {
    const out = await call('get_bars', { symbol: 'BINANCE:BTCUSDT', interval: '1h', bars: 1, indicators: [{ id: 'script:weekly' }] });
    expect(requests.map((r) => r.symbol)).toEqual(['BINANCE:BTCUSDT', 'BINANCE:ETHUSDT']);
    expect(out.rows[0].at(-1)).toBeGreaterThan(1000);
  });

  it('explains a bad argument so it can be put right', async () => {
    const base = { symbol: 'NASDAQ:AAPL', interval: '1h' };
    expect(await call('get_bars', { ...base, symbol: 'AAPL' })).toContain('NASDAQ:AAPL');
    expect(await call('get_bars', { ...base, interval: 'soon' })).toContain('interval');
    expect(await call('get_bars', { ...base, bars: 5000 })).toContain('500');
    expect(await call('get_bars', { ...base, indicators: [{ id: 'sma', params: { size: 1 } }] })).toContain('length');
    expect(await call('get_bars', { ...base, indicators: [{ id: 'nope' }] })).toContain('list_indicators');
    expect(await call('get_bars', { ...base, symbol: 'NASDAQ:NOPE' })).toContain('Unknown symbol');
    expect(await call('get_bars', { ...base, limit: 5 })).toContain('Unknown argument: limit');
  });
});

describe('the MCP socket', () => {
  let dir: string;
  let close: () => void;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tickr-mcp-'));
  });

  afterEach(() => {
    close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("is open to this user only, replaces one a crash left, and answers what was asked before the client hung up", async () => {
    const path = socketPath(dir);
    writeFileSync(path, '');
    close = await listenForMcp(mcp, path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const text = await new Promise<string>((resolve, reject) => {
      let out = '';
      const socket = connect(path);
      socket.on('data', (d) => (out += d)).on('close', () => resolve(out)).on('error', reject);
      const request = (id: number) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'get_bars', arguments: { symbol: 'NASDAQ:AAPL', interval: '1h' }, _meta: meta } });
      const both = `${request(1)}\n${request(2)}\n`;
      socket.write(both.slice(0, 90));
      setTimeout(() => socket.end(both.slice(90)), 20);
    });
    expect(text.trim().split('\n').map((line) => (JSON.parse(line) as Answer).id)).toEqual([1, 2]);
  });

  it('leaves the socket to a tickr already answering on it', async () => {
    close = await listenForMcp(mcp, socketPath(dir));
    const second = await listenForMcp(mcp, socketPath(dir));
    second();
    await new Promise<void>((resolve, reject) => connect(socketPath(dir), () => resolve()).on('error', reject));
  });
});
