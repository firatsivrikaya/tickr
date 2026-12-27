// What the people who run a company buy and sell of it, from the Form 4 each of them files within two days.

import { join } from 'node:path';
import type { Insiders, InsiderTrade } from '../shared/insiders.ts';
import { parseSymbol } from '../src/data/symbols.ts';
import type { Split } from '../src/data/types.ts';
import { PromiseCache } from './cache.ts';
import { secAgent } from './fundamentals.ts';
import { tag } from './funds.ts';
import { HttpError, sendError, sendJson, type Handler } from './http.ts';
import { JsonFile } from './jsonFile.ts';

export interface OwnFiling {
  id: string;
  filed: string;
  url: string;
  isCorrection: boolean;
}

interface Job {
  read: Map<string, InsiderTrade[]>;
  filings: OwnFiling[];
  running: Promise<void> | null;
  failedAt: number;
}

export interface InsiderSources {
  company(symbol: string): Promise<number | null>;
  splits(symbol: string): Promise<Split[]>;
}

const DAY = 86_400_000;
const LIST_TTL_MS = 30 * 60_000;
const MAX_COMPANIES = 50;
// SEC allows 10 requests a second in all.
const SPACING_MS = 140;
const LANES = 4;
const WAIT_MS = 1200;
const RETRY_MS = 60_000;

const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

const isTrue = (text: string) => text === '1' || text === 'true';
const blocks = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'g'))].map((m) => m[1]);
const valueOf = (xml: string, name: string) => tag(blocks(xml, name)[0] ?? '', 'value');

const named = (name: string) => (name === name.toUpperCase() ? name.toLowerCase().replace(/(^|[\s.'-])\p{L}/gu, (c) => c.toUpperCase()) : name);

function roleOf(owner: string) {
  const title = tag(owner, 'officerTitle');
  if (isTrue(tag(owner, 'isOfficer')) && title) {
    return title;
  }
  return isTrue(tag(owner, 'isDirector')) ? 'Director' : isTrue(tag(owner, 'isTenPercentOwner')) ? 'Owns over 10%' : tag(owner, 'otherText') || 'Insider';
}

/** Buys and sells on the open market only: shares given as pay, withheld for tax or given away say little. */
export function readForm4(xml: string, company: number, filing: OwnFiling): InsiderTrade[] {
  if (Number(tag(xml, 'issuerCik')) !== company) {
    return [];
  }
  const owners = blocks(xml, 'reportingOwner');
  const first = owners[0] ?? '';
  const others = owners.length > 1 ? ` and ${owners.length - 1} more` : '';
  const isPlanned = isTrue(tag(xml, 'aff10b5One'));
  const days = new Map<string, InsiderTrade>();
  for (const t of blocks(xml, 'nonDerivativeTransaction')) {
    const code = tag(t, 'transactionCode');
    const [date, shares, price] = [valueOf(t, 'transactionDate').slice(0, 10), Number(valueOf(t, 'transactionShares')), Number(valueOf(t, 'transactionPricePerShare'))];
    if ((code !== 'P' && code !== 'S') || !date || !(shares > 0) || !(price > 0) || /preferred|notes?\b|bond/i.test(valueOf(t, 'securityTitle'))) {
      continue;
    }
    const own = days.get(date + code) ?? {
      date,
      filed: filing.filed,
      owner: Number(tag(first, 'rptOwnerCik')),
      name: named(tag(first, 'rptOwnerName')) + others,
      role: roleOf(first),
      isBuy: code === 'P',
      shares: 0,
      price: 0,
      isPlanned,
      url: filing.url,
    };
    own.price = (own.price * own.shares + price * shares) / (own.shares + shares);
    own.shares += shares;
    days.set(date + code, own);
  }
  return [...days.values()];
}

const sameTrade = (a: InsiderTrade, b: InsiderTrade) => a.owner === b.owner && a.date === b.date && a.isBuy === b.isBuy;

/** Every trade once, the newest first, in today's shares. */
export function tradesOf(filings: OwnFiling[], read: ReadonlyMap<string, InsiderTrade[]>, since: string, splits: Split[]): InsiderTrade[] {
  let out: InsiderTrade[] = [];
  for (const filing of [...filings].sort((a, b) => a.filed.localeCompare(b.filed) || a.id.localeCompare(b.id))) {
    const own = (read.get(filing.id) ?? []).filter((t) => t.date >= since);
    if (filing.isCorrection) {
      out = out.filter((t) => !own.some((o) => sameTrade(o, t)));
    }
    out.push(...own);
  }
  return out
    .map((t) => {
      const ratio = splits.filter((s) => s.date > t.date).reduce((all, s) => all * s.ratio, 1);
      return ratio === 1 ? t : { ...t, shares: t.shares * ratio, price: t.price / ratio };
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.filed.localeCompare(a.filed) || b.shares * b.price - a.shares * a.price);
}

export class InsiderService {
  private readonly dataDir: string;
  private readonly agent: string;
  private readonly sources: InsiderSources;
  private readonly send: typeof fetch;
  private readonly lists = new PromiseCache<OwnFiling[]>(MAX_COMPANIES);
  private readonly jobs = new Map<number, Job>();
  private nextAt = 0;

  constructor(dataDir: string, contact: string | undefined, sources: InsiderSources, send: typeof fetch = fetch) {
    this.dataDir = dataDir;
    this.agent = secAgent(contact);
    this.sources = sources;
    this.send = send;
  }

  private async fetch(url: string) {
    const at = Math.max(Date.now(), this.nextAt);
    this.nextAt = at + SPACING_MS;
    await new Promise((resolve) => setTimeout(resolve, at - Date.now()));
    const res = await this.send(url, { headers: { 'User-Agent': this.agent }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) {
      throw new HttpError(502, `SEC EDGAR answered ${res.status}.`);
    }
    return res;
  }

  private list(company: number) {
    return this.lists.get(String(company), LIST_TTL_MS, async () => {
      const id = String(company).padStart(10, '0');
      const body = (await (await this.fetch(`https://data.sec.gov/submissions/CIK${id}.json`)).json()) as {
        filings?: { recent?: { form: string[]; accessionNumber: string[]; filingDate: string[]; primaryDocument: string[] } };
      };
      const all = body.filings?.recent;
      const since = isoDay(Date.now() - 365 * DAY);
      return (all?.form ?? []).flatMap((form, i): OwnFiling[] => {
        const [id, filed, document] = [all!.accessionNumber[i], all!.filingDate[i], all!.primaryDocument[i]];
        if ((form !== '4' && form !== '4/A') || filed < since || !document.endsWith('.xml')) {
          return [];
        }
        const url = `https://www.sec.gov/Archives/edgar/data/${company}/${id.replace(/-/g, '')}/${document}`;
        return [{ id, filed, url, isCorrection: form === '4/A' }];
      });
    });
  }

  private jobOf(company: number) {
    let job = this.jobs.get(company);
    if (!job) {
      const saved = this.file(company).read({});
      job = { read: new Map(Object.entries(saved)), filings: [], running: null, failedAt: 0 };
    }
    this.jobs.delete(company);
    this.jobs.set(company, job);
    if (this.jobs.size > MAX_COMPANIES) {
      this.jobs.delete(this.jobs.keys().next().value!);
    }
    return job;
  }

  private file(company: number) {
    return new JsonFile<Record<string, InsiderTrade[]>>(join(this.dataDir, 'insiders', `${company}.json`));
  }

  private async readAll(company: number, job: Job) {
    const wanted = job.filings.filter((f) => !job.read.has(f.id));
    const lane = async () => {
      for (let f = wanted.shift(); f; f = wanted.shift()) {
        // The document listed is SEC's own page of it; the file itself is beside that.
        const xml = await (await this.fetch(f.url.replace(/\/xsl[^/]*\//, '/'))).text();
        job.read.set(f.id, readForm4(xml, company, f));
      }
    };
    try {
      await Promise.all(Array.from({ length: LANES }, lane));
    } catch {
      wanted.length = 0;
      job.failedAt = Date.now();
    }
    const listed = new Set(job.filings.map((f) => f.id));
    job.read.forEach((_, id) => listed.has(id) || job.read.delete(id));
    await this.file(company).write(Object.fromEntries(job.read));
  }

  /** What is known by now: a company's first year takes a while to read. */
  async get(symbol: string): Promise<Insiders | null> {
    const company = await this.sources.company(symbol);
    if (company === null) {
      return null;
    }
    const [filings, splits] = await Promise.all([this.list(company), this.sources.splits(symbol).catch(() => [])]);
    const job = this.jobOf(company);
    job.filings = filings;
    const left = () => filings.filter((f) => !job.read.has(f.id)).length;
    const failed = () => Date.now() - job.failedAt < RETRY_MS;
    if (left() && !job.running && !failed()) {
      job.running = this.readAll(company, job).finally(() => {
        job.running = null;
      });
    }
    if (job.running) {
      await Promise.race([job.running, new Promise((resolve) => setTimeout(resolve, WAIT_MS))]);
    }
    const since = isoDay(Date.now() - 365 * DAY);
    return { trades: tradesOf(filings, job.read, since, splits), since, left: left(), failed: left() > 0 && failed() };
  }
}

export function createInsidersApi(service: InsiderService): Handler {
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/insiders') {
      return false;
    }
    try {
      if (req.method !== 'GET') {
        throw new HttpError(405, 'Method not allowed');
      }
      const symbol = url.searchParams.get('symbol') ?? '';
      if (parseSymbol(symbol).market !== 'us') {
        throw new HttpError(400, 'Insider trades are for US stocks.');
      }
      const found = await service.get(symbol);
      return found ? sendJson(res, 200, found) : (res.writeHead(204).end(), true);
    } catch (e) {
      return sendError(res, e);
    }
  };
}
