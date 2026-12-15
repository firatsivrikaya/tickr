import { indicatorById, paramsOf, seriesOf, type IndicatorInstance } from './registry.ts';
import { intervalLabel } from '../data/intervals.ts';

// Each indicator after the ones it reads. Left out are any whose source is gone, or that would read themselves.
export function sourceOrder(list: IndicatorInstance[]) {
  const placed = new Set<string>();
  const out: IndicatorInstance[] = [];
  let rest = list;
  for (let before = -1; before !== out.length; ) {
    before = out.length;
    rest = rest.filter((i) => {
      if (!Object.values(i.sources ?? {}).every((s) => placed.has(s.uid))) {
        return true;
      }
      placed.add(i.uid);
      out.push(i);
      return false;
    });
  }
  return out;
}

export function keepSourced(list: IndicatorInstance[]) {
  const kept = new Set(sourceOrder(list));
  return list.filter((i) => kept.has(i));
}

export function withNewIds(list: (Omit<IndicatorInstance, 'uid'> & { uid?: string })[], newId: () => string): IndicatorInstance[] {
  const ids = new Map(list.map((i) => [i.uid, newId()]));
  return structuredClone(list).map((i) => ({
    ...i,
    uid: i.uid === undefined ? newId() : ids.get(i.uid)!,
    ...(i.sources && {
      sources: Object.fromEntries(Object.entries(i.sources).map(([key, s]) => [key, { ...s, uid: ids.get(s.uid) ?? s.uid }])),
    }),
  }));
}

export function instanceLabel(list: IndicatorInstance[], inst: IndicatorInstance): string {
  const def = indicatorById(inst.id);
  if (!def) {
    return inst.id;
  }
  return def.label(paramsOf(def, inst.params), inst.texts) + (inst.timeframe ? ` · ${intervalLabel(inst.timeframe)}` : '') + sourceLabel(list, inst);
}

export function sourceLabel(list: IndicatorInstance[], inst: IndicatorInstance) {
  const names = Object.values(inst.sources ?? {}).flatMap((s) => {
    const on = list.find((i) => i.uid === s.uid);
    return on ? [lineLabel(list, on, s.line)] : [];
  });
  return names.length ? ` (${names.join(', ')})` : '';
}

export function lineLabel(list: IndicatorInstance[], on: IndicatorInstance, line: number) {
  const def = indicatorById(on.id);
  const series = def ? seriesOf(def, paramsOf(def, on.params)) : [];
  return instanceLabel(list, on) + (series.length > 1 ? `: ${series[line]?.label ?? ''}` : '');
}

// A strategy's lines can't be a source, as on TradingView, and neither can a series an indicator keeps hidden.
export function linesOf(inst: IndicatorInstance) {
  const def = indicatorById(inst.id);
  return def && !def.strategy && !def.profile ? seriesOf(def, paramsOf(def, inst.params)).flatMap((s, k) => (s.hidden ? [] : k)) : [];
}
