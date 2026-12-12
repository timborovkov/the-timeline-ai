import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { offsetPageNumber, offsetPageWindow, splitOffsetPage } from '@/lib/offset-page';

describe('offset pages', () => {
  it('falls back to the first page for invalid values', () => {
    for (const value of [undefined, '', '0', '-1', '2.5', 'abc']) {
      expect(offsetPageNumber(value)).toBe(1);
    }
    expect(offsetPageNumber('3')).toBe(3);
  });

  it('reads one extra row and reports whether a next page exists', () => {
    expect(offsetPageWindow('2', 200)).toEqual({ page: 2, offset: 200, limit: 201 });
    expect(splitOffsetPage([1, 2, 3], 2)).toEqual({ rows: [1, 2], hasMore: true });
    expect(splitOffsetPage([1, 2], 2)).toEqual({ rows: [1, 2], hasMore: false });
  });
});
