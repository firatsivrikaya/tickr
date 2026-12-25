// Scripts the scenes draw with, given to today's registry the way it takes a person's own.
import { compile } from '../ts/src/pine/index.ts';
import { registerIndicator } from '../ts/src/indicators/registry.ts';
export function addScript(id, source) {
  const r = compile(source);
  if (!r.ok) throw new Error(`${id}: ${r.errors[0].message}`);
  registerIndicator(r.script.def(`script:${id}`));
  return { id: `script:${id}`, source };
}
