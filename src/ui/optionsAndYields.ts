import { Options } from './options';
import { YieldCurveDialog } from './yieldCurve';

export const optionsAndYields = (...args: ConstructorParameters<typeof Options>) => ({
  options: new Options(...args),
  yields: new YieldCurveDialog(),
});
