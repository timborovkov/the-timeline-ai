import { describe, expect, it } from 'bun:test';

import { createMemberMatcher } from '#src/suggestions/member-match.js';

const ALEX = { userId: 'alex', name: 'Alex', email: 'alex.stone@example.test' };
const SAM = { userId: 'sam', name: 'Sam', email: 'sreed@example.test' };
const RIVER = { userId: 'river', name: 'River Moss', email: 'river@example.test' };

describe('createMemberMatcher', () => {
  it.each([
    ['River', 'river'],
    ['@river moss', 'river'],
    ['alex.stone@example.test', 'alex'],
    ['Alex Stone', 'alex'],
    ['Alex Reed', null],
    ['Alex Ston', null],
    ['Sam Reed', 'sam'],
    ['Someone Else', null],
    ['', null],
  ])('resolves %p to %p', (name, expected) => {
    expect(createMemberMatcher([ALEX, RIVER, SAM])(name)).toBe(expected);
  });

  it('refuses a name that two members share', () => {
    const other = { userId: 'other', name: 'Alex Reed', email: 'reed@example.test' };
    const match = createMemberMatcher([ALEX, other]);
    expect(match('Alex')).toBeNull();
    expect(match('Alex Reed')).toBe('other');
  });
});
