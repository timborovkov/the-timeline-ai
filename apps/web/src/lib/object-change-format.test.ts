import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { formatChangeValue } from '@/lib/object-change-format';

const REGION = { timezone: 'UTC', locale: 'en-GB' } as Parameters<typeof formatChangeValue>[2];

describe('object detail change values', () => {
  it('names the aliases of a merge without also counting merged objects', () => {
    expect(
      formatChangeValue(
        { aliases: ['ProCounter', 'PC'], merged_entity_ids: ['a', 'b'] },
        '__merge__',
        REGION,
      ),
    ).toBe('aliases: ProCounter, PC');
  });

  it('counts merged objects when a merge has no aliases', () => {
    expect(formatChangeValue({ merged_entity_ids: ['a', 'b'] }, '__merge__', REGION)).toBe(
      '2 merged objects',
    );
  });
});
