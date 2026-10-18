import type { IndicatorGroup } from '../indicators/registry.ts';
import supertrendKivanc from './bundled/supertrend-kivanc.pine?raw';

// Community scripts that ship with tickr, credited to their authors in their source. They are listed with the
// built-in indicators and can't be edited or deleted.
export interface BundledScript {
  id: string;
  name: string;
  group: IndicatorGroup;
  // Replaces the script's own short title in the legend, so it isn't mistaken for a built-in of the same name.
  legend: string;
  source: string;
}

export const BUNDLED_SCRIPTS: BundledScript[] = [
  { id: 'kivancsupertrend', name: 'SuperTrend (KivancOzbilgic)', group: 'Trend & bands', legend: 'SuperTrend K', source: supertrendKivanc },
];
