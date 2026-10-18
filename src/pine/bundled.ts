import type { IndicatorGroup } from '../indicators/registry.ts';
import alphatrend from './bundled/alphatrend.pine?raw';
import chandelier from './bundled/chandelier.pine?raw';
import cipherB from './bundled/cipher-b.pine?raw';
import halftrend from './bundled/halftrend.pine?raw';
import hullSuite from './bundled/hull-suite.pine?raw';
import ott from './bundled/ott.pine?raw';
import pmax from './bundled/pmax.pine?raw';
import qqeMod from './bundled/qqe-mod.pine?raw';
import rangeFilter from './bundled/range-filter.pine?raw';
import squeezeMomentum from './bundled/squeeze-momentum.pine?raw';
import sslChannel from './bundled/ssl-channel.pine?raw';
import supertrend from './bundled/supertrend.pine?raw';
import utBot from './bundled/ut-bot.pine?raw';
import vixFix from './bundled/vix-fix.pine?raw';
import wavetrend from './bundled/wavetrend.pine?raw';

// Community scripts that ship with tickr, credited to their authors in their source. They are listed with the
// built-in indicators and can't be edited or deleted.
export interface BundledScript {
  id: string;
  name: string;
  // A shorter name for the legend, where the full one is long.
  legend?: string;
  author: string;
  group: IndicatorGroup;
  source: string;
}

export const BUNDLED_SCRIPTS: BundledScript[] = [
  { id: 'supertrend', name: 'SuperTrend', author: 'KivancOzbilgic', group: 'Trend & bands', source: supertrend },
  { id: 'pmax', name: 'PMax (Profit Maximizer)', legend: 'PMax', author: 'KivancOzbilgic', group: 'Trend & bands', source: pmax },
  { id: 'ott', name: 'OTT (Optimized Trend Tracker)', legend: 'OTT', author: 'KivancOzbilgic', group: 'Trend & bands', source: ott },
  { id: 'alphatrend', name: 'AlphaTrend', author: 'KivancOzbilgic', group: 'Trend & bands', source: alphatrend },
  { id: 'halftrend', name: 'HalfTrend', author: 'everget', group: 'Trend & bands', source: halftrend },
  { id: 'chandelier', name: 'Chandelier Exit', author: 'everget', group: 'Trend & bands', source: chandelier },
  { id: 'qqemod', name: 'QQE MOD', author: 'Mihkel00', group: 'Momentum', source: qqeMod },
  { id: 'utbot', name: 'UT Bot Alerts', author: 'QuantNomad', group: 'Trend & bands', source: utBot },
  { id: 'rangefilter', name: 'Range Filter', author: 'DonovanWall', group: 'Trend & bands', source: rangeFilter },
  { id: 'sslchannel', name: 'SSL Channel', author: 'ErwinBeckers', group: 'Trend & bands', source: sslChannel },
  { id: 'hullsuite', name: 'Hull Suite', author: 'InSilico', group: 'Moving averages', source: hullSuite },
  { id: 'squeeze', name: 'Squeeze Momentum', author: 'LazyBear', group: 'Momentum', source: squeezeMomentum },
  { id: 'wavetrend', name: 'WaveTrend', author: 'LazyBear', group: 'Momentum', source: wavetrend },
  { id: 'cipherb', name: 'VuManChu Cipher B', author: 'vumanchu', group: 'Momentum', source: cipherB },
  { id: 'vixfix', name: 'Williams Vix Fix', author: 'ChrisMoody', group: 'Volatility', source: vixFix },
];
