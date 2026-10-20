import type { Interval } from '../src/data/intervals.ts';
import type { ScreenRule } from '../src/indicators/rules.ts';

// An alert on a whole watchlist: it fires for any of its symbols where the rule starts to hold on a closed bar of
// `interval`. The browser keeps `symbols` in step with the list as it changes.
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
