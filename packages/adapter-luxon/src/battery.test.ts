import { runValidationBattery } from '@temporal-migrate/core';
import { describe, expect, it } from 'vitest';
import { luxonAdapter } from './index.js';

const findings = runValidationBattery(luxonAdapter);

function findingFor(caseId: string, seedDescription: string) {
  return findings.find((f) => f.caseId === caseId && f.seedDescription === seedDescription);
}

describe('runValidationBattery(luxonAdapter) against real luxon + real temporal-polyfill', () => {
  it('flags Feb 29 in a non-leap year as a mismatch — a gap not previously documented in the README', () => {
    const finding = findingFor('fromISO-plainDate', 'Feb 29 in a non-leap year (calendar-invalid)');
    expect(finding).toBeDefined();
    expect(finding?.old).toEqual({ threw: false, value: null });
    expect(finding?.new).toMatchObject({ threw: true, errorName: 'RangeError' });
  });

  it('reproduces documented gap #2 for Instant: an offset-less ISO string throws on Temporal.Instant.from but not on Luxon', () => {
    const finding = findingFor('fromISO-instant', 'ISO string with no offset (gap #2)');
    expect(finding).toBeDefined();
    expect(finding?.old).toMatchObject({ threw: false });
    expect(finding?.new).toMatchObject({ threw: true, errorName: 'RangeError' });
  });

  it(
    'reproduces gap #2 for ZonedDateTime only on offset-less seeds, post-Milestone-11 — ' +
      'Temporal.Instant.from(...).toZonedDateTimeISO(...) only needs an offset, so the ' +
      'offset-bearing control case now agrees with Luxon',
    () => {
      const stillMismatched = [
        'DST spring-forward gap wall-clock (no offset)',
        'DST fall-back ambiguous wall-clock (no offset)',
        'offset-less (gap #2)',
      ];
      for (const seedDescription of stillMismatched) {
        const finding = findingFor('fromISO-setZone-zonedDateTime', seedDescription);
        expect(finding, `expected a mismatch for "${seedDescription}"`).toBeDefined();
        expect(finding?.old).toMatchObject({ threw: false });
        expect(finding?.new).toMatchObject({ threw: true, errorName: 'RangeError' });
      }
      expect(
        findingFor('fromISO-setZone-zonedDateTime', 'offset-bearing control case'),
      ).toBeUndefined();
    },
  );

  it(
    'reproduces gap #2 for the inline { zone } options-object form too (Milestone 18) — ' +
      'same offset-less-string limitation as the chained .setZone(...) form, since both ' +
      'route through Temporal.Instant.from(...)',
    () => {
      const finding = findingFor(
        'fromISO-inline-zone-option-zonedDateTime',
        'offset-less (assumes zone, by design)',
      );
      expect(finding).toBeDefined();
      expect(finding?.old).toMatchObject({ threw: false });
      expect(finding?.new).toMatchObject({ threw: true, errorName: 'RangeError' });
      expect(
        findingFor('fromISO-inline-zone-option-zonedDateTime', 'offset-bearing control case'),
      ).toBeUndefined();
    },
  );

  it('agrees on leap-day parsing and a year-boundary date (regression anchors)', () => {
    expect(findingFor('fromISO-plainDate', 'leap day in a leap year')).toBeUndefined();
    expect(findingFor('fromISO-plainDate', 'year boundary')).toBeUndefined();
  });

  it('agrees on end-of-month +1 month clamping (Jan 31 -> Feb 29 in a leap year)', () => {
    expect(
      findingFor('fromISO-plus-months-plainDate', 'month-end rollover (Jan 31 + 1 month)'),
    ).toBeUndefined();
  });

  it('agrees on an offset-bearing Instant seed (only the offset-less seed is gap #2)', () => {
    expect(findingFor('fromISO-instant', 'ISO string with a UTC offset')).toBeUndefined();
  });

  it('agrees on both Duration (.diff/.since+total) seed cases — the diff/since+total mapping is sound', () => {
    expect(findingFor('diff-since-total-duration', 'spans a year boundary')).toBeUndefined();
    expect(findingFor('diff-since-total-duration', 'spans Feb in a leap year')).toBeUndefined();
  });

  it(
    'agrees exactly on an offset-bearing fromSQL seed (Milestone 19) — the old ' +
      'unconditional PlainDateTime.from(...).toZonedDateTime(...) rewrite would have silently ' +
      'disagreed by several hours here',
    () => {
      expect(
        findingFor(
          'fromSQL-offset-bearing-zonedDateTime',
          'an SQL datetime string with its own +02 offset',
        ),
      ).toBeUndefined();
      expect(
        findingFor(
          'fromSQL-offset-bearing-zonedDateTime',
          'an SQL datetime string with a trailing Z',
        ),
      ).toBeUndefined();
    },
  );

  it('produces exactly the 6 known mismatches and no others', () => {
    expect(findings).toHaveLength(6);
  });

  it('agrees exactly on .toFormat(...) for PlainDate and PlainDateTime seeds, including a leap day and midnight', () => {
    expect(findingFor('fromISO-toFormat-plainDate', 'leap day')).toBeUndefined();
    expect(findingFor('fromISO-toFormat-plainDate', 'single-digit month and day')).toBeUndefined();
    expect(
      findingFor('fromISO-toFormat-plainDateTime', 'midnight, all-zero time fields'),
    ).toBeUndefined();
    expect(
      findingFor('fromISO-toFormat-plainDateTime', 'single-digit hour/minute/second components'),
    ).toBeUndefined();
  });

  it('agrees exactly on .toISODate() for PlainDate and PlainDateTime seeds', () => {
    expect(findingFor('fromISO-toISODate-plainDate', 'leap day')).toBeUndefined();
    expect(
      findingFor('fromISO-toISODate-plainDateTime', 'time component truncated away by toISODate'),
    ).toBeUndefined();
  });
});
