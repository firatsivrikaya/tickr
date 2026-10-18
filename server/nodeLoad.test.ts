import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('production server', () => {
  // Vitest resolves imports through Vite, so only a plain Node run catches an extensionless or non-erasable import
  // in the code the server pulls in from src/.
  it('loads under Node without a build step', () => {
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', "await import('./server/app.ts'); console.log('ok')"], {
      encoding: 'utf8',
    });
    expect(out.trim()).toBe('ok');
  });
});
