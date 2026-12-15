import { indicatorById, type IndicatorInstance, type Input, type LineRef } from '../indicators/registry';
import { keepSourced, lineLabel, linesOf } from '../indicators/sources';
import { escapeHtml } from './html';

const option = (value: string, text: string, selected: boolean) =>
  `<option value="${escapeHtml(value)}"${selected ? ' selected' : ''}>${escapeHtml(text)}</option>`;
const valueOf = (s: LineRef) => `${s.uid}:${s.line}`;

// The indicators that read this one, directly or not, aren't offered, so a source can't come round to itself.
export function sourceOptions(input: Input, value: number, inst: IndicatorInstance, list: IndicatorInstance[]) {
  const read = inst.sources?.[input.key];
  const lines = keepSourced(list.filter((i) => i.uid !== inst.uid)).flatMap((on) => {
    const shown = linesOf(on);
    const kept = read?.uid === on.uid && !shown.includes(read.line) ? [read.line] : [];
    return [...shown, ...kept].map((line) => option(valueOf({ uid: on.uid, line }), lineLabel(list, on, line), read?.uid === on.uid && read.line === line));
  });
  return (
    input.options!.map((o, k) => option(String(k), o, !read && k === value)).join('') +
    (lines.length ? `<optgroup label="Indicators on this chart">${lines.join('')}</optgroup>` : '')
  );
}

export function withSource(inst: IndicatorInstance, key: string, value: string): IndicatorInstance {
  const at = value.lastIndexOf(':');
  const { [key]: _, ...others } = inst.sources ?? {};
  if (at >= 0) {
    const preset = indicatorById(inst.id)?.inputs.find((i) => i.key === key)?.value ?? 0;
    const read = { uid: value.slice(0, at), line: Number(value.slice(at + 1)) };
    return { ...inst, params: { ...inst.params, [key]: preset }, sources: { ...others, [key]: read } };
  }
  return { ...inst, params: { ...inst.params, [key]: Number(value) }, sources: Object.keys(others).length ? others : undefined };
}
