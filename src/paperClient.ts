import type { OrderInput, PaperAccount } from '../shared/paper';
import { serverStream } from './data/serverStream';

const API = '/api/paper';

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API}${path}`, { ...init, headers: { 'Content-Type': 'application/json' } });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(body.error ?? `The server answered ${res.status}.`);
  }
  return body;
}

// The practice account as the server keeps it. Null until it answers, and for good on a static deploy without one.
export class PaperClient {
  account: PaperAccount | null = null;
  private readonly onChange: (account: PaperAccount | null) => void;

  constructor(onChange: (account: PaperAccount | null) => void) {
    this.onChange = onChange;
  }

  async start() {
    const account = await call<PaperAccount>('').catch(() => null);
    // A static host answers any path with its page.
    if (!Array.isArray(account?.positions)) {
      return;
    }
    this.set(account);
    serverStream.wantPaper();
    serverStream.on('paper', (a: PaperAccount) => this.set(a));
  }

  get available() {
    return this.account !== null;
  }

  place(order: OrderInput, quote: number | undefined) {
    return call('/orders', { method: 'POST', body: JSON.stringify({ order, quote }) });
  }

  move(id: string, price: number) {
    return call(`/orders/${id}`, { method: 'PATCH', body: JSON.stringify({ price }) });
  }

  cancel(id: string) {
    return call(`/orders/${id}`, { method: 'DELETE' });
  }

  close(symbol: string, quote: number | undefined) {
    return call('/close', { method: 'POST', body: JSON.stringify({ symbol, quote }) });
  }

  async restore(account: PaperAccount) {
    this.set(await call<PaperAccount>('/restore', { method: 'POST', body: JSON.stringify(account) }));
  }

  async reset(cash: number) {
    this.set(await call<PaperAccount>('/reset', { method: 'POST', body: JSON.stringify({ cash }) }));
  }

  private set(account: PaperAccount) {
    this.account = account;
    this.onChange(account);
  }
}
