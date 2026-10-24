import { describe, expect, it } from 'vitest';
import { unzip } from './zip.ts';
import { zipOf } from './zipFixture.ts';

describe('unzip', () => {
  it('reads deflated and stored files by name', () => {
    const files = { 'a.csv': 'x;y\n1;2\n'.repeat(50), 'b.txt': 'hello' };
    for (const deflate of [true, false]) {
      const out = unzip(zipOf(files, deflate));
      expect(out.get('a.csv')!.toString()).toBe(files['a.csv']);
      expect(out.get('b.txt')!.toString()).toBe('hello');
    }
  });

  it('refuses something that is not a zip', () => {
    expect(() => unzip(Buffer.from('<html>Not found</html>'))).toThrow('Not a zip');
  });
});
