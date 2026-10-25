// A scheduled US economic release or Fed decision. `importance` 3 moves every market (CPI, jobs, FOMC, GDP, PCE),
// 2 often moves them, 1 rarely.
export interface EconomicEvent {
  t: number;
  title: string;
  source: 'BLS' | 'BEA' | 'Fed';
  importance: 1 | 2 | 3;
}
