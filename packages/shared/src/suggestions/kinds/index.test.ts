import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { parseProposalPayload } from '#src/suggestions/kinds/index.js';

const BOARD_ITEM_ID = '11111111-1111-4111-8111-111111111111';

describe('parseProposalPayload', () => {
  it('rejects operations the kind does not support before reading the payload', () => {
    expect(() =>
      parseProposalPayload('board_item_update', 'create', {
        boardItemId: BOARD_ITEM_ID,
        field: 'priority',
        newValue: 2,
      }),
    ).toThrow('Board item suggestions only support update');
    expect(() => parseProposalPayload('object_relationship', 'update', {})).toThrow(
      'Object relationships only support create',
    );
  });

  it('accepts an object archive without a payload and validates other operations', () => {
    expect(parseProposalPayload('task', 'archive_or_cancel', { anything: true })).toBeUndefined();
    expect(() => parseProposalPayload('task', 'update', { priority: 9 })).toThrow();
    expect(
      parseProposalPayload('board_item_update', 'update', {
        boardItemId: BOARD_ITEM_ID,
        field: 'priority',
        newValue: 2,
      }),
    ).toEqual({ boardItemId: BOARD_ITEM_ID, field: 'priority', newValue: 2 });
  });
});
