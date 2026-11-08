import type { PortfolioAlert } from '../shared/portfolioAlert';

const API = '/api/portfolio-alert';

// The rule lives on tickr's server, which judges it against its trades and prices; without it (a static deploy)
// there is none.
export class PortfolioAlertClient {
  rule: PortfolioAlert | null = null;
  available = false;
  private readonly onChange: () => void;

  constructor(onChange: () => void) {
    this.onChange = onChange;
  }

  async start() {
    try {
      const res = await fetch(API, { cache: 'no-store' });
      if (!res.ok) {
        return;
      }
      this.rule = (await res.json()) as PortfolioAlert | null;
      this.available = true;
      this.onChange();
    } catch {}
  }

  async set(next: PortfolioAlert | null) {
    const before = this.rule;
    this.rule = next;
    this.onChange();
    try {
      const res = next
        ? await fetch(API, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(next) })
        : await fetch(API, { method: 'DELETE' });
      if (!res.ok) {
        throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `The server answered ${res.status}`);
      }
      this.rule = (await res.json()) as PortfolioAlert | null;
      this.onChange();
    } catch (e) {
      this.rule = before;
      this.onChange();
      throw e;
    }
  }
}
