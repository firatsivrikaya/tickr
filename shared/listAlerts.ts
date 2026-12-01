import type { Interval } from '../src/data/intervals.ts';
import type { ScreenRule } from '../src/indicators/rules.ts';

export interface ListAlert {
  id: string;
  listId: string;
  listName: string;
  symbols: string[];
  rule: ScreenRule;
  interval: Interval;
  active: boolean;
  created: number;
  message?: string;
}
