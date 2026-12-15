import type { ScreenerRow } from '../data/screener';
import { toCsv } from '../export';
import { describeRule, signalOf, type RuleResult, type ScreenRule } from '../indicators/rules';

const cell = (v: number) => (Number.isFinite(v) ? String(Number(v.toPrecision(12))) : '');

export function screenerCsv(rows: ScreenerRow[], rules: ScreenRule[], resultsOf: (id: string) => (RuleResult | null)[] | undefined) {
  const header = ['Symbol', 'Name', 'Price', 'Change', 'Change %', 'Volume (USD)', 'Position in day range %', ...rules.map(describeRule)];
  return toCsv(
    header,
    rows.map((r) => {
      const results = resultsOf(r.id);
      return [
        r.id,
        r.name ?? '',
        ...[r.price, r.change, r.changePct, r.volumeUsd, r.range * 100].map(cell),
        ...rules.map((rule, i) => {
          const result = results?.[i];
          return !result ? '' : signalOf(rule) ? (result.pass ? 'yes' : 'no') : cell(result.value);
        }),
      ];
    }),
  );
}
