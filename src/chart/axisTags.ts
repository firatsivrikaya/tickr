export const AXIS_TAG_H = 18;
export const COUNTDOWN_H = 13;

export interface AxisTag {
  text: string;
  y: number;
  bg: string;
  sub?: string | null;
  side?: string;
}

const height = (t: AxisTag) => AXIS_TAG_H + (t.sub ? COUNTDOWN_H : 0);

export function spreadTags(tags: AxisTag[], pinned: AxisTag | null, top = -Infinity, bottom = Infinity) {
  const anchor = pinned ?? [...tags].sort((a, b) => a.y - b.y)[0];
  if (!anchor) {
    return;
  }
  const rest = tags.filter((t) => t !== anchor);
  let edge = anchor.y - AXIS_TAG_H / 2;
  for (const t of rest.filter((t) => t.y < anchor.y).sort((a, b) => b.y - a.y)) {
    t.y = Math.min(t.y, edge - height(t) + AXIS_TAG_H / 2);
    edge = t.y - AXIS_TAG_H / 2;
  }
  edge = anchor.y - AXIS_TAG_H / 2 + height(anchor);
  for (const t of rest.filter((t) => t.y >= anchor.y).sort((a, b) => a.y - b.y)) {
    t.y = Math.max(t.y, edge + AXIS_TAG_H / 2);
    edge = t.y - AXIS_TAG_H / 2 + height(t);
  }
  for (const t of rest) {
    t.y = Math.min(Math.max(t.y, top + AXIS_TAG_H / 2), bottom - height(t) + AXIS_TAG_H / 2);
  }
}
