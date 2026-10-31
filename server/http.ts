import type { IncomingMessage, ServerResponse } from 'node:http';

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;

export const hostOf = (value: string) => {
  try {
    return new URL(value.includes('://') ? value : `http://${value}`).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return '';
  }
};

const privateName = (host: string) =>
  !host.includes('.') || /^[\d.]+$/.test(host) || host.includes(':') || host.endsWith('.localhost') || host.endsWith('.ts.net');

const originHost = (origin: string) => {
  try {
    return new URL(origin).host;
  } catch {
    return '';
  }
};

// Any web page can send a form or a plain-text fetch here without asking, and a site whose domain is pointed at this
// machine can read the answers. Browsers name that page in Origin and that domain in Host. tickr's own pages come from
// the address they're served on, so Origin must be that address, and Host a name only this machine or its tailnet uses.
export function isTrustedRequest(req: IncomingMessage) {
  const { origin, host = '' } = req.headers;
  return privateName(hostOf(host)) && (origin === undefined || originHost(origin) === host.toLowerCase());
}

export function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
  return true;
}

export function sendError(res: ServerResponse, e: unknown) {
  const status = e instanceof HttpError ? e.status : 502;
  return sendJson(res, status, { error: e instanceof Error ? e.message : 'Request failed' });
}

export async function readJson(req: IncomingMessage, limit = 1_000_000): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Keep draining an oversized body instead of bailing out, so the client can read the 413.
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size <= limit) {
      chunks.push(chunk as Buffer);
    }
  }
  if (size > limit) {
    throw new HttpError(413, 'Request body too large');
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

export function openEventStream(req: IncomingMessage, res: ServerResponse, onClose: () => void) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
  req.on('close', () => {
    clearInterval(ping);
    onClose();
  });
  return (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
