import { chmodSync, rmSync } from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import { join } from 'node:path';

// The Model Context Protocol, https://modelcontextprotocol.io/specification/2026-07-28. Its stdio framing, one JSON-RPC
// message a line, runs over a Unix socket that only this user's own programs can open: unlike an HTTP endpoint, no web
// page, other machine or proxy in front of tickr can reach it. `server/mcp.ts` joins a client's stdio to it.

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  run(args: Record<string, unknown>, signal: AbortSignal): Promise<unknown> | unknown;
}

// A mistake the client's model can read and put right, such as an unknown symbol.
export class ToolError extends Error {}

class RpcError extends Error {
  readonly code: number;
  readonly data: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

interface Session {
  // Versions up to 2025-11-25 open with `initialize`; later ones name their version on every request.
  initialized: boolean;
  running: Map<string | number, AbortController>;
}

type Message = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: Record<string, unknown> };

const MODERN = '2026-07-28';
const LEGACY = ['2025-11-25', '2025-06-18'];
const META = 'io.modelcontextprotocol/';
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const UNSUPPORTED_VERSION = -32022;
const MAX_LINE = 1_000_000;
const MAX_CLIENTS = 16;
const CALLS_A_MINUTE = 60;
const LIST_TTL_MS = 3_600_000;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export const socketPath = (dataDir: string) => join(dataDir, 'mcp.sock');

export class McpServer {
  private readonly tools: McpTool[];
  private readonly info: { name: string; title: string; version: string };
  private readonly instructions: string;
  private calls: number[] = [];

  constructor(version: string, instructions: string, tools: McpTool[]) {
    this.info = { name: 'tickr', title: 'tickr', version };
    this.instructions = instructions;
    this.tools = tools;
  }

  open(): Session {
    return { initialized: false, running: new Map() };
  }

  async receive(session: Session, line: string): Promise<object | null> {
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      return this.failure(null, new RpcError(PARSE_ERROR, 'Invalid JSON'));
    }
    const { id, method } = isObject(message) ? message : ({} as Message);
    const params = isObject(message?.params) ? message.params : {};
    if (message?.jsonrpc !== '2.0' || typeof method !== 'string' || (id !== undefined && typeof id !== 'string' && !Number.isInteger(id))) {
      return this.failure(null, new RpcError(INVALID_REQUEST, 'Expected one JSON-RPC 2.0 request or notification'));
    }
    if (id === undefined) {
      if (method === 'notifications/cancelled') {
        session.running.get(params.requestId as string | number)?.abort();
      }
      return null;
    }
    const request = id as string | number;
    const stop = new AbortController();
    session.running.set(request, stop);
    const answer = await this.answer(session, method, params, stop.signal).then(
      (result) => ({ jsonrpc: '2.0', id: request, result }),
      (e: unknown) => this.failure(request, e),
    );
    session.running.delete(request);
    return stop.signal.aborted ? null : answer;
  }

  private failure(id: string | number | null, e: unknown) {
    const known = e instanceof RpcError;
    if (!known) {
      console.error('MCP request failed:', e);
    }
    const error = known ? { code: e.code, message: e.message, ...(e.data ? { data: e.data } : {}) } : { code: -32603, message: 'Internal error' };
    return { jsonrpc: '2.0', ...(id === null ? {} : { id }), error };
  }

  private async answer(session: Session, method: string, params: Record<string, unknown>, signal: AbortSignal) {
    if (method === 'initialize') {
      session.initialized = true;
      const asked = params.protocolVersion;
      return {
        protocolVersion: LEGACY.includes(asked as string) ? asked : LEGACY[0],
        capabilities: { tools: {} },
        serverInfo: this.info,
        instructions: this.instructions,
      };
    }
    const modern = this.usesModern(session, params);
    const result = await this.dispatch(method, params, signal, modern);
    return modern ? { resultType: 'complete', ...result, _meta: { [`${META}serverInfo`]: this.info } } : result;
  }

  private usesModern(session: Session, params: Record<string, unknown>) {
    const meta = isObject(params._meta) ? params._meta : {};
    const version = meta[`${META}protocolVersion`];
    if (version === undefined && session.initialized) {
      return false;
    }
    if (typeof version !== 'string') {
      throw new RpcError(INVALID_PARAMS, `_meta needs ${META}protocolVersion. This server supports ${[MODERN, ...LEGACY].join(', ')}.`);
    }
    if (version !== MODERN) {
      throw new RpcError(UNSUPPORTED_VERSION, 'Unsupported protocol version', { supported: [MODERN, ...LEGACY], requested: version });
    }
    if (!isObject(meta[`${META}clientCapabilities`])) {
      throw new RpcError(INVALID_PARAMS, `_meta needs ${META}clientCapabilities.`);
    }
    return true;
  }

  private async dispatch(method: string, params: Record<string, unknown>, signal: AbortSignal, modern: boolean): Promise<object> {
    const cached = modern ? { ttlMs: LIST_TTL_MS, cacheScope: 'private' } : {};
    if (method === 'server/discover' && modern) {
      return { supportedVersions: [MODERN, ...LEGACY], capabilities: { tools: {} }, instructions: this.instructions, ...cached };
    }
    if (method === 'ping' && !modern) {
      return {};
    }
    if (method === 'tools/list') {
      const annotations = { readOnlyHint: true, openWorldHint: false };
      return { tools: this.tools.map(({ run: _, ...tool }) => ({ ...tool, annotations })), ...cached };
    }
    if (method === 'tools/call') {
      return this.call(params, signal);
    }
    throw new RpcError(METHOD_NOT_FOUND, `Method not found: ${method}`);
  }

  private async call(params: Record<string, unknown>, signal: AbortSignal) {
    const tool = this.tools.find((t) => t.name === params.name);
    if (!tool) {
      throw new RpcError(INVALID_PARAMS, `Unknown tool: ${String(params.name)}`);
    }
    const args = params.arguments ?? {};
    if (!isObject(args)) {
      throw new RpcError(INVALID_PARAMS, 'arguments must be an object');
    }
    try {
      this.countCall();
      const unknown = Object.keys(args).find((key) => !Object.hasOwn(tool.inputSchema.properties, key));
      if (unknown) {
        throw new ToolError(`Unknown argument: ${unknown}`);
      }
      return { content: [{ type: 'text', text: JSON.stringify(await tool.run(args, signal)) }], isError: false };
    } catch (e) {
      if (!(e instanceof ToolError)) {
        throw e;
      }
      return { content: [{ type: 'text', text: e.message }], isError: true };
    }
  }

  private countCall() {
    const now = Date.now();
    this.calls = this.calls.filter((t) => t > now - 60_000);
    if (this.calls.length >= CALLS_A_MINUTE) {
      throw new ToolError(`tickr answers ${CALLS_A_MINUTE} tool calls a minute. Wait a moment and ask again.`);
    }
    this.calls.push(now);
  }
}

function serve(mcp: McpServer, socket: Socket) {
  const session = mcp.open();
  let rest = '';
  let open = 0;
  let ended = false;
  const finish = () => {
    if (ended && open === 0) {
      socket.end();
    }
  };
  socket.setEncoding('utf8');
  socket.on('error', () => socket.destroy());
  socket.on('data', (chunk: string) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop()!;
    if (rest.length > MAX_LINE) {
      socket.destroy();
      return;
    }
    for (const line of lines) {
      if (!line.trim()) {
        continue;
      }
      open++;
      void mcp.receive(session, line).then((answer) => {
        if (answer && socket.writable) {
          socket.write(`${JSON.stringify(answer)}\n`);
        }
        open--;
        finish();
      });
    }
  });
  socket.on('end', () => {
    ended = true;
    finish();
  });
  socket.on('close', () => session.running.forEach((stop) => stop.abort()));
}

const answers = (path: string) =>
  new Promise<boolean>((resolve) => {
    const probe = connect(path, () => {
      probe.destroy();
      resolve(true);
    }).on('error', () => resolve(false));
  });

// Windows has no such socket in Node, only named pipes, which other users of the machine can open.
export async function listenForMcp(mcp: McpServer, path: string) {
  if (process.platform === 'win32') {
    return () => {};
  }
  if (await answers(path)) {
    console.error(`Another tickr already answers AI clients on ${path}`);
    return () => {};
  }
  rmSync(path, { force: true });
  const clients = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    clients.add(socket);
    socket.on('close', () => clients.delete(socket));
    serve(mcp, socket);
  });
  server.maxConnections = MAX_CLIENTS;
  await new Promise<void>((resolve) => {
    server.on('error', (err) => {
      console.error(`AI clients can't connect: ${err.message}`);
      resolve();
    });
    const umask = process.umask(0o177);
    server.listen(path, () => {
      chmodSync(path, 0o600);
      resolve();
    });
    process.umask(umask);
  });
  return () => {
    server.close();
    clients.forEach((socket) => socket.destroy());
  };
}
