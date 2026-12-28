import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  expandRRuleBetween,
  recurrenceWindowFrom,
  rruleUntil,
  validateRRule,
} from '#src/calendar/recurrence.js';
describe('calendar recurrence rules', () => {
  it('includes recent past occurrences for calendar grid queries', () => {
    const window = recurrenceWindowFrom(
      new Date('2026-01-01T16:00:00Z'),
      new Date('2026-06-14T12:00:00Z'),
    );

    expect(window.from.toISOString()).toBe('2026-03-14T12:00:00.000Z');
    expect(window.to.toISOString()).toBe('2026-09-14T12:00:00.000Z');
  });

  it('does not materialize before a future series start', () => {
    const window = recurrenceWindowFrom(
      new Date('2026-07-01T16:00:00Z'),
      new Date('2026-06-14T12:00:00Z'),
    );

    expect(window.from.toISOString()).toBe('2026-07-01T16:00:00.000Z');
    expect(window.to.toISOString()).toBe('2026-09-14T12:00:00.000Z');
  });

  it('validates shorthand RRULE text', () => {
    const rrule = validateRRule({
      rrule: 'FREQ=DAILY;COUNT=2',
      startAt: new Date('2026-07-01T09:00:00.000Z'),
      timezone: 'UTC',
    });

    expect(rrule).toBe('RRULE:FREQ=DAILY;COUNT=2');
  });

  it('expands recurring dates between a window', () => {
    const dates = expandRRuleBetween({
      rrule: 'RRULE:FREQ=DAILY;COUNT=2',
      startAt: new Date('2026-07-01T09:00:00.000Z'),
      timezone: 'UTC',
      from: new Date('2026-07-01T00:00:00.000Z'),
      to: new Date('2026-07-03T00:00:00.000Z'),
    });

    expect(dates.map((date) => date.toISOString())).toEqual([
      '2026-07-01T09:00:00.000Z',
      '2026-07-02T09:00:00.000Z',
    ]);
  });

  // The end of a split series is one UTC instant, whatever the local clock reads.
  for (const [title, timezone, start, freq] of [
    ['west of UTC', 'America/New_York', '2026-07-01T15:00:00.000Z', 'DAILY'],
    ['far west of UTC', 'America/Los_Angeles', '2026-07-01T15:00:00.000Z', 'DAILY'],
    ['east of UTC', 'Europe/Berlin', '2026-07-01T15:00:00.000Z', 'DAILY'],
    ['several times a day east of UTC', 'Asia/Tokyo', '2026-07-01T15:00:00.000Z', 'HOURLY'],
    ['half-hour offset', 'Asia/Kolkata', '2026-07-01T15:00:00.000Z', 'DAILY'],
    ['clocks going forward', 'America/New_York', '2026-03-05T08:00:00.000Z', 'DAILY'],
    ['clocks going back', 'Europe/Berlin', '2026-10-22T23:30:00.000Z', 'DAILY'],
    ['all day west of UTC', 'America/Los_Angeles', '2026-03-05T08:00:00.000Z', 'DAILY'],
    ['all day east of UTC', 'Asia/Tokyo', '2026-07-01T15:00:00.000Z', 'DAILY'],
  ] as const) {
    it(`ends a split series just before every possible split: ${title}`, () => {
      const startAt = new Date(start);
      const window = {
        startAt,
        timezone,
        from: startAt,
        to: new Date(startAt.getTime() + 8 * 24 * 60 * 60 * 1000),
      };
      const rrule = `FREQ=${freq}`;
      const before = expandRRuleBetween({ ...window, rrule });
      for (const [index, splitAt] of before.entries()) {
        if (index === 0) continue;
        expect(expandRRuleBetween({ ...window, rrule: rruleUntil(rrule, splitAt) })).toEqual(
          before.slice(0, index),
        );
      }
    });
  }

  it('keeps the last occurrence when a UTC end equals its start', () => {
    const dates = expandRRuleBetween({
      rrule: 'UNTIL=20260702T160000Z;FREQ=DAILY',
      startAt: new Date('2026-07-01T16:00:00.000Z'),
      timezone: 'Asia/Tokyo',
      from: new Date('2026-07-01T00:00:00.000Z'),
      to: new Date('2026-07-09T00:00:00.000Z'),
    });
    expect(dates.map((date) => date.toISOString())).toEqual([
      '2026-07-01T16:00:00.000Z',
      '2026-07-02T16:00:00.000Z',
    ]);
  });
});
