// Made-up SEC EDGAR: companies whose filings are worked out from their number.
import { createHash } from 'node:crypto';
const roll = (...p) => createHash('md5').update(p.join('|')).digest().readUInt32LE(0) / 2 ** 32, DAY = 86400000, ymd = (t) => new Date(t).toISOString().slice(0, 10);
const FLOWS = ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'NetIncomeLoss', 'ProfitLoss', 'GrossProfit', 'OperatingIncomeLoss', 'NetCashProvidedByUsedInOperatingActivities', 'PaymentsToAcquirePropertyPlantAndEquipment', 'CostOfRevenue', 'DepreciationDepletionAndAmortization', 'Depreciation', 'SellingAndMarketingExpense', 'GeneralAndAdministrativeExpense', 'SellingGeneralAndAdministrativeExpense'];
const STOCKS = ['Assets', 'AssetsCurrent', 'LiabilitiesCurrent', 'Liabilities', 'StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest', 'RetainedEarningsAccumulatedDeficit', 'CashAndCashEquivalentsAtCarryingValue', 'LongTermDebt', 'LongTermDebtNoncurrent', 'AccountsReceivableNetCurrent', 'PropertyPlantAndEquipmentNet'];
export const companies = { AAPL: 320193, MSFT: 789019, KO: 21344, F: 37996, AA: 1675149, 'BRK-B': 1067983, NVDA: 1045810, AAL: 6201 };
function facts(cik) {
  const gaap = {}, off = Math.floor(roll(cik) * 12) * 30, quarters = [];
  for (let y = 2017; y <= 2026; y++) for (let q = 0; q < 4; q++) { const start = Date.UTC(y, 0, 1) + (off + q * 91) * DAY; if (start + 130 * DAY < Date.UTC(2026, 11, 1)) quarters.push([y, q, start, start + (q === 3 ? 91 : 90) * DAY]); }
  const add = (name, unit, f) => ((gaap[name] ??= { units: {} }).units[unit] ??= []).push(f);
  const flow = (name, unit, scale) => {
    if (roll(cik, name) < 0.2) return; const last = roll(cik, name, 'ends') < 0.15 ? 2020 : 2030, val = (y, q) => Number(((roll(cik, name, y, q) - 0.1) * scale).toPrecision(5));
    for (const [y, q, start, end] of quarters) { if (y > last) continue; const first = quarters.find((x) => x[0] === y)[2], filed = ymd(end + 35 * DAY), accn = `${cik}-${y}-${q}`, form = q === 3 ? '10-K' : '10-Q'; let sum = 0; for (let i = 0; i <= q; i++) sum += val(y, i);
      if (q < 3 || roll(cik, y, name) < 0.3) add(name, unit, { start: ymd(start), end: ymd(end), val: val(y, q), filed, accn, form, fp: `Q${q + 1}` }); if (q) add(name, unit, { start: ymd(first), end: ymd(end), val: Number(sum.toPrecision(8)), filed, accn, form });
      if (y > 2017 && roll(cik, name, y, q, 're') < 0.2) add(name, unit, { start: ymd(start - 365 * DAY), end: ymd(end - 365 * DAY), val: val(y - 1, q) * 1.1, filed, accn, form });
      if (roll(cik, 'rolling') < 0.3 && y > 2018 && q < 3) add(name, unit, { start: ymd(end - 364 * DAY), end: ymd(end), val: sum * 2, filed, accn, form: '10-Q' }); }
  };
  FLOWS.forEach((n) => flow(n, 'USD', 1e9)); ['EarningsPerShareDiluted', 'EarningsPerShareBasic', 'CommonStockDividendsPerShareDeclared'].forEach((n) => flow(n, 'USD/shares', 5)); ['WeightedAverageNumberOfDilutedSharesOutstanding', 'WeightedAverageNumberOfSharesOutstandingBasic'].forEach((n) => flow(n, 'shares', 1e9));
  for (const n of STOCKS) if (roll(cik, n) > 0.12) for (const [y, q, , end] of quarters) add(n, 'USD', { end: ymd(end), val: Math.round(roll(cik, n, y, q) * 1e10), filed: ymd(end + 35 * DAY), accn: `${cik}-${y}-${q}`, form: q === 3 ? '10-K' : '10-Q' });
  const dei = roll(cik, 'cover') < 0.3 ? {} : { EntityCommonStockSharesOutstanding: { units: { shares: quarters.flatMap(([y, q, , end]) => [1, 2].filter((c) => c === 1 || cik % 2).map((c) => ({ end: ymd(end + 20 * DAY), val: Math.round(roll(cik, 's', y, q, c) * 1e9), filed: ymd(end + 35 * DAY), accn: `${cik}-${y}-${q}` }))) } } };
  return { cik, facts: { 'us-gaap': gaap, dei } };
}
function submissions(cik) {
  const n = 60, r = { form: [], filingDate: [], accessionNumber: [], primaryDocument: [], items: [], acceptanceDateTime: [] };
  for (let i = 0; i < n; i++) { const t = Date.UTC(2026, 10, 20) - i * 13 * DAY, k = roll(cik, i); r.form.push(['8-K', '8-K', '10-Q', '4', '10-K', 'DEF 14A'][Math.floor(k * 6)]); r.items.push(k < 0.2 ? '2.02,9.01' : k < 0.33 ? '5.02' : ''); r.filingDate.push(ymd(t)); r.accessionNumber.push(`0000${cik}-26-${i}`); r.primaryDocument.push(`d${i}.htm`); r.acceptanceDateTime.push(new Date(t + k * DAY).toISOString()); }
  return { cik: String(cik), name: cik % 3 ? `Company ${cik} ü` : undefined, sic: cik === 1067983 ? '6331' : '3571', sicDescription: 'Computers', category: 'Large', fiscalYearEnd: '0926', filings: { recent: r } };
}
export function sec(host, path, q) {
  if (path === '/files/company_tickers.json') return [200, Object.fromEntries(Object.entries(companies).map(([ticker, cik_str], i) => [i, { cik_str, ticker, title: ticker }]))];
  let m = /CIK(\d+)\.json$/.exec(path); const cik = m && Number(m[1]);
  if (path.startsWith('/submissions/')) return [200, submissions(cik)];
  if (path.startsWith('/api/xbrl/companyfacts/')) return cik === 6201 ? [404, {}] : [200, facts(cik)];
  if (path === '/files/company_tickers_mf.json') return [200, { fields: ['cik', 'seriesId', 'classId', 'symbol'], data: [[1, 'S000000001', 'C1', 'SPY'], [2, 'S000000002', 'C2', 'QQQ'], [3, 'S000000003', 'C3', 'GLD']] }];
  if (path === '/cgi-bin/browse-edgar') return q.get('CIK').endsWith('3') ? ['200', '<feed></feed>'] : [200, `<feed><entry><content><filing-href>https://www.sec.gov/Archives/edgar/data/1/2/0001-26-${q.get('CIK')}-index.htm</filing-href></content></entry></feed>`];
  if (path.endsWith('primary_doc.xml')) {
    const names = ['Procter &amp; Gamble Co/The', 'Alphabet Inc.', 'Alphabet Inc.', 'Berkshire Hathaway Inc', 'ASML Holding N.V.', 'Société Générale SA', 'TJX Cos Inc/The', 'Cash Fund', 'Meta Platforms Inc Class A', 'Unknown &#8212; Co', 'Ford Motor Co', 'Apple Inc', 'Twin Co'];
    return [200, `<?xml version="1.0"?><edgarSubmission><genInfo><seriesName>Test &amp; Fund</seriesName><repPdDate>2026-08-31</repPdDate></genInfo><fundInfo><netAssets>10000.5</netAssets></fundInfo>${names.map((n, i) => `<invstOrSec>\n<name>${n}</name><title>x</title><balance>${10 + i}</balance><units>NS</units><valUSD>${(900 * roll(n, i)).toFixed(2)}</valUSD><assetCat>${i === 7 ? 'STIV' : 'EC'}</assetCat></invstOrSec>`).join('')}</edgarSubmission>`];
  }
  m = /frames\/.*\/CY(\d+)(?:Q(\d))?\.json$/.exec(path);
  if (m) { const y = Number(m[1]), n = m[2] && Number(m[2]); if (y === 2026 && n === 4) return [404, {}]; const start = Date.UTC(y, n ? (n - 1) * 3 : 0, 1), end = n ? Date.UTC(y, n * 3, 0) : Date.UTC(y, 12, 0);
    return [200, { data: ['PROCTER & GAMBLE Co', 'Alphabet Inc.', 'BERKSHIRE HATHAWAY INC', 'ASML HOLDING NV', 'SOCIÉTÉ GÉNÉRALE', 'TJX COMPANIES INC /DE/', 'Meta Platforms, Inc.', 'FORD MOTOR CO', 'APPLE INC.', 'Twin Inc', 'Twin Corp'].flatMap((entityName, i) => (n === 4 && i % 3 === 0) || (y === 2025 && !n && i === 8) ? [] : [{ cik: i + 1, entityName, start: ymd(start), end: ymd(end), val: i === 2 ? 9000 : Number(((n ? 1 : 4.4) * roll(entityName, y, n)).toFixed(2)) }]) }]; }
  return [404, {}];
}
