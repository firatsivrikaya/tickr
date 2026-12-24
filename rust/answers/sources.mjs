// Writes server/tests/sources.json: what today's server reads out of other people's files.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseFred } from '../../server/indices.ts';
import { parseVixHistory } from '../../server/cboe.ts';
import { parseRates, seriesBars } from '../../server/ecb.ts';
import { cotSeries, normalTitle } from '../../server/cot.ts';
import { parseHistory, parseOfficial } from '../../server/bist.ts';
import { parseBulletin } from '../../server/bistBulletin.ts';
import { parseCurves } from '../../server/treasury.ts';
import { OunceDaily } from '../../server/ounce.ts';
import { extract } from '../../server/fundamentals.ts';
import { companyKey, lastFourQuarters, parseReport, summarize } from '../../server/funds.ts';
import { usStocksTrade } from '../../src/data/marketSessions.ts';

const rows = [];
const add = (kind, input, answer) => rows.push([kind, input, answer]);
let seed = 7;
const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
const DAY = 86_400_000;
const day = (t) => new Date(t).toISOString().slice(0, 10);

const fred = 'DATE,X\n2024-01-01,1.5\n2024-01-02,.\n2024-01-03,1.25\n2024-01-04,\nnonsense\n2024-01-05,2\n2024-07-04,3\n';
add('fred', [fred, 'DGS10'], parseFred(fred));
add('fred', [fred, 'SP500'], parseFred(fred, usStocksTrade));
const vix = 'DATE,OPEN,HIGH,LOW,CLOSE\r\n01/02/1990,17.24,17.24,17.24,17.24\r\n01/03/1990,18.19,19,18,18.5\r\n01/04/1990,0,1,1,1\r\nbad\r\n';
add('vix', vix, parseVixHistory(vix));
const ecb = 'Date,USD,JPY,GBP,CAD,SEK,CHF,KRW,\n2024-01-03,1.0919,155.8,0.8636,1.4567,11.1988,0.9306,1431.1,\n2024-01-02,1.0956,155.91,0.86645,1.4553,11.13,0.9305,1431.92,\n2024-01-04,N/A,155.8,0.8636,1.4567,11.1988,0.9306,1431.1,\n2024-01-05,1.09,157,0.86,1.45,11.2,0.93,N/A,\n';
for (const s of ['DXY', 'USDKRW']) add('ecb', [ecb, s], seriesBars(parseRates(ecb), s));
for (const r of ['COT', 'COT2', 'COT3', 'COT4'])
  for (const o of ['F', 'FO', 'G'])
    for (const m of ['OI', 'TT', 'NCP_L', 'NCP_SPREAD', 'CP_S', 'TRP_L', 'MMP_L', 'MMP_SPREAD_OLD', 'LMP_S', 'LMP_S_OLD', 'TNC_L', 'TT_OTHER', 'OI_OLD', 'OI_L', 'CON_GROSS_LE_4_L', 'CON_NET_LT_8_S_OTHER', 'CON_NET_LE_8_SPREAD', 'CON_X_LE_4_L', 'CON_NET_LE_5_L', 'NCP', 'XX_L', 'ORP_L', 'TOR_SPREAD', 'TT_L'])
      add('cot', `${r}_13874A_${o}_${m}`, cotSeries(`${r}_13874A_${o}_${m}`));
add('cot', 'COT_13874_F_OI', cotSeries('COT_13874_F_OI'));
void normalTitle;
const bist = { value: [{ HGDG_TARIH: '02-01-2024', END_DEGER: 7500.5, DD_DEGER: 29.5 }, { HGDG_TARIH: '03-01-2024', END_DEGER: 7600, DD_DEGER: null }, { HGDG_TARIH: 'x', END_DEGER: 1 }, { HGDG_TARIH: '04-01-2024', END_DEGER: 0 }] };
add('bistHistory', bist, [...parseHistory(bist)].map(([t, d]) => [t, d.c, d.r ?? null]));
for (const line of ['a;XU100;n;x;y;24/12/2026;14000.5;13900;13800;14100;1', 'a;XU100;n;x;y;24/12/2026;14000.5;0;13800;14100;1', 'a;XU030;n;x;y;24/12/2026;1;1;1;1']) add('bistOfficial', `h;h\r\n${line}\r\n`, parseOfficial(`h;h\r\n${line}\r\n`));
const head = 'TRADE DATE;INSTRUMENT SERIES CODE;X;OPENING PRICE;HIGHEST PRICE;LOWEST PRICE;CLOSING PRICE;TOTAL TRADED VOLUME';
for (const line of ['2024-01-02;ZPX30.F;a;10;12;9;11;500', '2024-01-02;ZPX30.F;a;0;0;0;11;', '2024-01-02;ZPX30.F;a;10;12;9;0;5', '2024-01-02;OTHER.F;a;1;1;1;1;1', '2024-01-02;ZPX30.F;a;10;10.5;10.2;11;7']) {
  const csv = `TARIH;X\r\n${head}\r\n${line}\r\n`;
  add('bulletin', csv, parseBulletin(csv, 'ZPX30.F'));
}
const curves = 'Date,"1 Mo","1.5 Month","2 Mo","3 Mo","6 Mo","1 Yr","10 Yr"\n12/24/2026,4.1,4.2,,4.3,N/A,4,3.9\n12/23/2026,4,,,,,,\n12/22/2026,,,,,,,\n1/2/2026,1,1,1,1,1,1,1\n';
add('curves', curves, parseCurves(curves));
const shares = Array.from({ length: 5 }, (_, i) => ({ t: Date.UTC(2020, 5, 1 + i, 4), o: 170 + i, h: 173.3 + i, l: 169.1, c: 171.77 + i, v: 5 }));
for (const s of ['GOLD', 'SILVER']) add('ounce', [s, shares], await new OunceDaily(() => Promise.resolve(shares)).bars(s));

const fact = (start, end, val, extra) => ({ ...(start === null ? {} : { start: day(start) }), end: day(end), val, ...extra });
function company(k) {
  const gaap = {};
  const put = (name, unit, f) => ((gaap[name] ??= { units: {} }).units[unit] ??= []).push(f);
  const flow = (name, base, unit = 'USD') => {
    if (random() < 0.12) return;
    for (let y = 2019; y < 2026; y++) {
      const from = Date.UTC(y, 0, 1), q = [0, 1, 2, 3].map(() => Math.round(base * (0.7 + random()) * 100) / 100);
      const ends = [Date.UTC(y, 2, 31), Date.UTC(y, 5, 30), Date.UTC(y, 8, 30), Date.UTC(y, 11, 31)];
      let sum = 0;
      for (let i = 0; i < 4; i++) {
        sum += q[i];
        if (y === 2025 && i > k) break;
        const form = i === 3 ? '10-K' : '10-Q', filed = day(ends[i] + (30 + 5 * i) * DAY), accn = `${y}-${i}`;
        if (i < 3) put(name, unit, fact(i ? ends[i - 1] + DAY : from, ends[i], q[i], { form, filed, accn }));
        if (i) put(name, unit, fact(from, ends[i], sum, { form, filed, accn }));
        if (k === 1 && i < 3 && y > 2019) put(name, unit, fact(ends[i] - 364 * DAY, ends[i], sum + 5, { form, filed, accn }));
        if (random() < 0.2) put(name, unit, fact(from, ends[i], sum * 1.01, { form: `${form}/A`, filed: day(ends[i] + 90 * DAY), accn: `${accn}a` }));
      }
    }
  };
  const stock = (name, base, unit = 'USD') => {
    if (random() < 0.12) return;
    for (let y = 2019; y < 2026; y++) put(name, unit, fact(null, Date.UTC(y, 11, 31), Math.round(base * (0.7 + random())), { form: '10-K', filed: day(Date.UTC(y + 1, 1, 14)), accn: `${y}-3` }));
  };
  const E = k === 2 ? 'NetIncomeLoss' : 'ProfitLoss';
  for (const [n, b] of [['Revenues', 900], ['SalesRevenueNet', 700], [E, 90], ['GrossProfit', 400], ['CostOfRevenue', 500], ['OperatingIncomeLoss', 120], ['NetCashProvidedByUsedInOperatingActivities', 110], ['PaymentsToAcquirePropertyPlantAndEquipment', 30], ['DepreciationAndAmortization', 25], ['SellingGeneralAndAdministrativeExpense', 80], ['SellingAndMarketingExpense', 50], ['GeneralAndAdministrativeExpense', 40]]) flow(n, b);
  flow('EarningsPerShareDiluted', 1.2, 'USD/shares');
  flow('CommonStockDividendsPerShareDeclared', 0.2, 'USD/shares');
  flow('WeightedAverageNumberOfSharesOutstandingBasic', 1000, 'shares');
  flow('WeightedAverageNumberOfDilutedSharesOutstanding', 1010, 'shares');
  for (const [n, b] of [['Assets', 5000], ['AssetsCurrent', 2000], ['Liabilities', 2500], ['LiabilitiesCurrent', 1200], ['StockholdersEquity', 2400], ['RetainedEarningsAccumulatedDeficit', 800], ['AccountsReceivableNetCurrent', 300], ['PropertyPlantAndEquipmentNet', 900], ['LongTermDebtNoncurrent', 700], ['CashAndCashEquivalentsAtCarryingValue', 350]]) stock(n, b);
  stock('CommonStockSharesOutstanding', 990, 'shares');
  const dei = k % 2 ? {} : { EntityCommonStockSharesOutstanding: { units: { shares: [fact(null, Date.UTC(2025, 6, 20), 600, { filed: '2025-07-25', accn: 'a' }), fact(null, Date.UTC(2025, 6, 20), 400, { filed: '2025-07-25', accn: 'a' }), fact(null, Date.UTC(2024, 6, 20), 950, { filed: '2024-07-25', accn: 'b' })] } } };
  const recent = { form: [], filingDate: [], accessionNumber: [], primaryDocument: [], items: [], acceptanceDateTime: [] };
  for (let i = 0; i < 30; i++) {
    const t = Date.UTC(2025, 9, 25) - i * 31 * DAY;
    recent.form.push(['8-K', '10-Q', '4', '8-K', '8-K'][i % 5]);
    recent.filingDate.push(day(t));
    recent.accessionNumber.push(`0000-25-${i}`);
    recent.primaryDocument.push(`d${i}.htm`);
    recent.items.push(i % 5 === 3 ? '5.02' : '2.02,9.01');
    recent.acceptanceDateTime.push(new Date(t + 7.2e7).toISOString());
  }
  return [{ facts: { 'us-gaap': gaap, dei } }, { cik: '0000320193', name: `Made ${k}`, sic: k === 3 ? '6021' : '3571', sicDescription: 'Things', category: 'Large', fiscalYearEnd: '1231', filings: { recent } }];
}
for (let k = 0; k < 8; k++) {
  const [facts, sub] = company(k % 4);
  add('company', [`NYSE:M${k}`, facts, sub], extract(`NYSE:M${k}`, facts, sub));
}
add('company', ['NYSE:NONE', {}, { cik: '1' }], extract('NYSE:NONE', {}, { cik: '1' }));
for (const file of ['aapl', 'jpm', 'tsla']) {
  if (existsSync(`/tmp/sec/${file}.json`)) {
    const read = (n) => JSON.parse(readFileSync(`/tmp/sec/${file}${n}.json`, 'utf8'));
    writeFileSync(`/tmp/sec/${file}.answer.json`, JSON.stringify(extract(file, read(''), read('.sub'))));
  }
}
for (const n of ['Procter & Gamble Co/The', 'QUALCOMM INC/DE', 'Alphabet Inc. Class A', 'Berkshire Hathaway Inc CL B', 'ASML Holding N.V.', 'The Coca-Cola Company', 'AT&T Inc', 'S&P Global', 'Ünal A.Ş.', 'LP LLC', '3M Co']) add('key', n, companyKey(n));
const xml = `<seriesName>A &amp; B &#38; C</seriesName><repPdDate>2025-09-30</repPdDate><netAssets>1000.5</netAssets>${[['Apple Inc', 400, 2, 'EC', 'NS'], ['Apple Inc', 100, 1, 'EC', 'NS'], ['Berkshire', 200, 1, 'EC', 'NS'], ['US T-Bill', 90, 90, 'DBT', 'PA'], ['Foo &lt;x&gt;', 5, 1, 'EC', 'NS']].map(([n, v, b, a, u]) => `<invstOrSec><name>${n}</name><balance>${b}</balance><units>${u}</units><valUSD>${v}</valUSD><assetCat>${a}</assetCat></invstOrSec>`).join('\n')}`;
const eps = [['APPLE', 6.5], ['BERKSHIRE', 40000], ['FOO', -1]];
add('fund', [xml, eps], summarize('NYSE:F', 'u', parseReport(xml), new Map(eps)));
const now = Date.UTC(2025, 11, 24);
const q = (a, b, val) => ({ start: a, end: b, val });
const four = [q('2024-10-01', '2024-12-31', 1.1), q('2025-01-01', '2025-03-31', 1.2), q('2025-04-01', '2025-06-30', 1.3), q('2025-07-01', '2025-09-30', 1.4)];
for (const facts of [four, four.slice(1), [...four.slice(1), q('2024-01-01', '2024-12-31', 5), q('2024-01-01', '2024-03-31', 1), q('2024-04-01', '2024-06-30', 1), q('2024-07-01', '2024-09-30', 1.5)], four.map((f) => ({ ...f, start: f.start.replace('202', '201'), end: f.end.replace('202', '201') }))]) add('four', [facts, now], lastFourQuarters(facts, now));
writeFileSync('rust/server/tests/sources.json', `[\n${rows.map((r) => JSON.stringify(r)).join(',\n')}\n]\n`);
console.log(rows.length, 'answers about sources');
