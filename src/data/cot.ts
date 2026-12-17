// The CFTC's Commitments of Traders reports, named as TradingView's COT tickers are:
// COT<report>:<CFTC code>_<F|FO>_<metric>[_<L|S|SPREAD>][_<OLD|OTHER>], with report "" (Legacy), "2" (Disaggregated)
// or "3" (Financial). tickr's symbol for one is INDEX:COT<report>_<the rest>; the server knows which report column each
// names (server/cot.ts).
const SHAPE = /^COT[23]?_([0-9A-Z]{6})_FO?_[A-Z0-9_]+$/;

export const cotCode = (ticker: string) => SHAPE.exec(ticker)?.[1] ?? null;

export const cotTicker = (pine: string) => pine.replace(/^(COT[23]?):/, '$1_');
