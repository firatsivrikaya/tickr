import type { IndicatorGroup } from '../indicators/registry.ts';
import alphatrendKivanc from './bundled/alphatrend-kivanc.pine?raw';
import chandelierEverget from './bundled/chandelier-everget.pine?raw';
import halftrendEverget from './bundled/halftrend-everget.pine?raw';
import ottKivanc from './bundled/ott-kivanc.pine?raw';
import pmaxKivanc from './bundled/pmax-kivanc.pine?raw';
import qqeMod from './bundled/qqe-mod.pine?raw';
import supertrendKivanc from './bundled/supertrend-kivanc.pine?raw';

// Community scripts that ship with tickr, credited to their authors in their source. They are listed with the
// built-in indicators and can't be edited or deleted.
export interface BundledScript {
  id: string;
  name: string;
  group: IndicatorGroup;
  source: string;
}

export const BUNDLED_SCRIPTS: BundledScript[] = [
  { id: 'kivancsupertrend', name: 'SuperTrend (KivancOzbilgic)', group: 'Trend & bands', source: supertrendKivanc },
  { id: 'kivancpmax', name: 'PMax (KivancOzbilgic)', group: 'Trend & bands', source: pmaxKivanc },
  { id: 'kivancott', name: 'OTT (KivancOzbilgic)', group: 'Trend & bands', source: ottKivanc },
  { id: 'kivancalphatrend', name: 'AlphaTrend (KivancOzbilgic)', group: 'Trend & bands', source: alphatrendKivanc },
  { id: 'evergethalftrend', name: 'HalfTrend (everget)', group: 'Trend & bands', source: halftrendEverget },
  { id: 'evergetchandelier', name: 'Chandelier Exit (everget)', group: 'Trend & bands', source: chandelierEverget },
  { id: 'qqemod', name: 'QQE MOD (Mihkel00)', group: 'Momentum', source: qqeMod },
];
