import type { Known } from '../../shared/fundamentals.ts';
import { newYorkTime } from './sessions.ts';
import type { FundamentalPoint } from './types.ts';

export const filingPoints = (known: Known[]): FundamentalPoint[] =>
  known.map(({ filed, ...figures }) => ({ time: newYorkTime(filed, '20:00'), ...figures }));
