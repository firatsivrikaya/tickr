import { describe, expect, it } from 'vitest';
import { entryOf } from './staleBuild';

describe('the build a page belongs to', () => {
  it('is named by the page’s entry script', () => {
    const html = '<head><script>theme()</script><script type="module" crossorigin src="/assets/index-Ab12.js"></script></head>';
    expect(entryOf(html)).toBe('/assets/index-Ab12.js');
  });

  it('is unknown for a page with no entry script, such as an error page', () => {
    expect(entryOf('<h1>Bad gateway</h1>')).toBeUndefined();
  });
});
