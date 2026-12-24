// The browser today's chart expects, before any of its modules load.
import '../../src/chart/fakeBrowser.ts';
delete globalThis.Worker;
globalThis.requestAnimationFrame = () => 1;
globalThis.dispatchEvent ??= () => {};
globalThis.innerWidth = 1400;
