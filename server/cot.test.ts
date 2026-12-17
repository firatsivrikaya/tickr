import { describe, expect, it, vi } from 'vitest';
import { CotDaily, cotSeries, normalTitle, releaseDay } from './cot.ts';

const VIEW = { columns: [{ fieldName: 'noncomm_positions_long_all', name: 'NonComm_Positions_Long_All' }, { fieldName: 'swap__positions_spread_all', name: 'Swap__Positions_Spead_All' }] };
const day = (d: number) => Date.UTC(2026, 11, d);

const cftc = (rows: unknown, view: unknown = VIEW) =>
  vi.fn(async (url: string | URL | Request) => Response.json(String(url).includes('/api/views/') ? view : rows));

describe('CFTC Commitments of Traders', () => {
  it("finds each report's column for TradingView's tickers", () => {
    expect(cotSeries('COT_13874A_F_OI')).toEqual({ dataset: '6dca-aqww', code: '13874A', title: 'open_interest_all' });
    expect(cotSeries('COT_13874A_FO_NCP_SPREAD')).toEqual({ dataset: 'jun7-fc8e', code: '13874A', title: 'noncomm_positions_spread_all' });
    expect(cotSeries('COT2_088691_F_MMP_S_OLD')?.title).toBe('m_money_positions_short_old');
    expect(cotSeries('COT2_088691_FO_TMM_L')).toEqual({ dataset: 'kh3c-gbw2', code: '088691', title: 'traders_m_money_long_all' });
    expect(cotSeries('COT3_13874A_F_LMP_L')).toEqual({ dataset: 'gpe5-46if', code: '13874A', title: 'lev_money_positions_long_all' });
    expect(cotSeries('COT3_13874A_FO_TT')?.title).toBe('traders_tot_all');
    expect(cotSeries('COT_088691_F_CON_GROSS_LT_4_L')?.title).toBe('conc_gross_le_4_tdr_long_all');
    expect(cotSeries('COT2_088691_F_CON_NET_LE_8_S_OTHER')?.title).toBe('conc_net_le_8_tdr_short_other');
  });

  it('knows no series a report lacks', () => {
    for (const ticker of ['COT3_13874A_F_PMR_L', 'COT_13874A_F_OI_L', 'COT_13874A_F_NCP', 'COT3_13874A_F_OI_OLD', 'COT_13874A_F_CON_NET_LE_4_SPREAD', 'COT_SPX_F_OI', 'COT4_13874A_F_OI']) {
      expect(cotSeries(ticker), ticker).toBeNull();
    }
  });

  it("reads the CFTC's column titles despite their typos", () => {
    expect(normalTitle('NonComm_Postions_Spread_All')).toBe('noncomm_positions_spread_all');
    expect(normalTitle('Swap__Positions_Spead_All')).toBe('swap_positions_spread_all');
  });

  it("dates a report from the Friday it's published, not the Tuesday it describes", () => {
    expect(new Date(releaseDay('2026-12-08T00:00:00.000')).toISOString()).toBe('2026-12-11T00:00:00.000Z');
  });

  it("charts one column of one contract, each report from the Friday it's published", async () => {
    const fetchFn = cftc([
      { report_date_as_yyyy_mm_dd: '2026-12-01T00:00:00.000', noncomm_positions_long_all: '321337' },
      { report_date_as_yyyy_mm_dd: '2026-12-08T00:00:00.000', noncomm_positions_long_all: '330001' },
      { report_date_as_yyyy_mm_dd: '2026-12-08T00:00:00.000', noncomm_positions_long_all: '1' },
      { report_date_as_yyyy_mm_dd: '2026-12-14T00:00:00.000' },
    ]);
    const source = new CotDaily(fetchFn as typeof fetch);
    expect(await source.bars('COT_13874A_F_NCP_L')).toEqual([
      { t: day(4), o: 321337, h: 321337, l: 321337, c: 321337, v: 0 },
      { t: day(11), o: 330001, h: 330001, l: 330001, c: 330001, v: 0 },
    ]);
    const query = new URL(String(fetchFn.mock.calls[1][0])).searchParams;
    expect(query.get('$select')).toBe('report_date_as_yyyy_mm_dd,noncomm_positions_long_all');
    expect(query.get('$where')).toBe("cftc_contract_market_code='13874A'");
    await source.bars('COT_13874A_F_NCP_L');
    expect(fetchFn.mock.calls.filter(([url]) => String(url).includes('/api/views/'))).toHaveLength(1);
  });

  it('finds a column under its misspelt title', async () => {
    const fetchFn = cftc([{ report_date_as_yyyy_mm_dd: '2026-12-08T00:00:00.000', swap__positions_spread_all: '5' }]);
    expect((await new CotDaily(fetchFn as typeof fetch).bars('COT_088691_F_NCP_SPREAD').catch((e: Error) => e.message))).toMatch(/no noncomm/);
    expect(await new CotDaily(fetchFn as typeof fetch).bars('COT2_088691_F_SP_SPREAD')).toHaveLength(1);
  });

  it('fails for an unknown series, a contract without reports, and when the CFTC refuses', async () => {
    const fails = (source: CotDaily, ticker: string) => source.bars(ticker).then(() => 'ok', (e: { status: number }) => e.status);
    expect(await fails(new CotDaily(cftc([])), 'COT_SPX_F_OI')).toBe(404);
    expect(await fails(new CotDaily(cftc([]) as typeof fetch), 'COT_13874A_F_NCP_L')).toBe(404);
    expect(await fails(new CotDaily((async () => new Response('', { status: 503 })) as typeof fetch), 'COT_13874A_F_NCP_L')).toBe(502);
  });
});
