import type { IndicatorGroup } from '../indicators/registry.ts';
import alphatrendKivanc from './bundled/alphatrend-kivanc.pine?raw';
import chandelierEverget from './bundled/chandelier-everget.pine?raw';
import cipherBVumanchu from './bundled/cipher-b-vumanchu.pine?raw';
import halftrendEverget from './bundled/halftrend-everget.pine?raw';
import hullSuiteInsilico from './bundled/hull-suite-insilico.pine?raw';
import ottKivanc from './bundled/ott-kivanc.pine?raw';
import pmaxKivanc from './bundled/pmax-kivanc.pine?raw';
import qqeMod from './bundled/qqe-mod.pine?raw';
import rangeFilterDonovanwall from './bundled/range-filter-donovanwall.pine?raw';
import squeezeLazybear from './bundled/squeeze-lazybear.pine?raw';
import sslChannelErwinbeckers from './bundled/ssl-channel-erwinbeckers.pine?raw';
import supertrendKivanc from './bundled/supertrend-kivanc.pine?raw';
import utBotQuantnomad from './bundled/ut-bot-quantnomad.pine?raw';
import vixFixChrismoody from './bundled/vix-fix-chrismoody.pine?raw';
import wavetrendLazybear from './bundled/wavetrend-lazybear.pine?raw';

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
  { id: 'utbot', name: 'UT Bot Alerts (QuantNomad)', group: 'Trend & bands', source: utBotQuantnomad },
  { id: 'rangefilterdw', name: 'Range Filter (DonovanWall)', group: 'Trend & bands', source: rangeFilterDonovanwall },
  { id: 'sslchannel', name: 'SSL Channel (ErwinBeckers)', group: 'Trend & bands', source: sslChannelErwinbeckers },
  { id: 'hullsuite', name: 'Hull Suite (InSilico)', group: 'Moving averages', source: hullSuiteInsilico },
  { id: 'squeezelazybear', name: 'Squeeze Momentum (LazyBear)', group: 'Momentum', source: squeezeLazybear },
  { id: 'wavetrendlazybear', name: 'WaveTrend (LazyBear)', group: 'Momentum', source: wavetrendLazybear },
  { id: 'cipherb', name: 'VuManChu Cipher B (vumanchu)', group: 'Momentum', source: cipherBVumanchu },
  { id: 'vixfixcm', name: 'Williams Vix Fix (ChrisMoody)', group: 'Volatility', source: vixFixChrismoody },
];
