import { runValidationBattery } from '@temporal-migrate/core';
import { describe, expect, it } from 'vitest';
import { dayjsAdapter } from './index.js';

const findings = runValidationBattery(dayjsAdapter);

function findingFor(caseId: string, seedDescription: string) {
  return findings.find((f) => f.caseId === caseId && f.seedDescription === seedDescription);
}

describe('runValidationBattery(dayjsAdapter) against real dayjs + real temporal-polyfill', () => {
  it(
    'FIXED (Milestone 11): .tz(...) on an offset-bearing seed no longer throws — ' +
      'Temporal.Instant.from(...).toZonedDateTimeISO(...) only needs an offset, unlike the old ' +
      'ZonedDateTime.from(...).withTimeZone(...) rewrite, which demanded a bracketed zone',
    () => {
      expect(findingFor('dayjs-tz-zonedDateTime', 'offset-bearing control case')).toBeUndefined();
    },
  );

  it('agrees exactly on .month() zero-indexing for both January and December', () => {
    expect(findingFor('dayjs-month-accessor', 'January (zero)')).toBeUndefined();
    expect(findingFor('dayjs-month-accessor', 'December (eleven)')).toBeUndefined();
  });

  it('agrees exactly on .day() weekday translation across a full week, including Sunday (the one day that numerically differs before % 7)', () => {
    expect(findingFor('dayjs-day-weekday', 'Sunday')).toBeUndefined();
    expect(findingFor('dayjs-day-weekday', 'Monday')).toBeUndefined();
    expect(findingFor('dayjs-day-weekday', 'Tuesday')).toBeUndefined();
    expect(findingFor('dayjs-day-weekday', 'Saturday')).toBeUndefined();
  });

  it('agrees exactly on .date() (day of month)', () => {
    expect(findingFor('dayjs-date-of-month', 'mid-month')).toBeUndefined();
  });

  it('agrees on .add(...) end-of-month clamping and unit-shorthand forms', () => {
    expect(findingFor('dayjs-add-month-clamping', 'Jan 31 + 1 month')).toBeUndefined();
    expect(findingFor('dayjs-add-unit-shorthand', 'one week forward')).toBeUndefined();
    expect(findingFor('dayjs-subtract-days', 'crosses a month boundary backward')).toBeUndefined();
  });

  it('agrees on .diff(...) truncation toward zero, forward and reversed (negative), with an Instant-anchored root and an inline dayjs(...) operand', () => {
    expect(
      findingFor(
        'dayjs-diff-instant-anchored-inline-operand',
        'non-whole-second span, forward (positive)',
      ),
    ).toBeUndefined();
    expect(
      findingFor(
        'dayjs-diff-instant-anchored-inline-operand',
        'non-whole-second span, reversed (negative)',
      ),
    ).toBeUndefined();
  });

  it('agrees on .diff(...) with no unit argument defaulting to milliseconds', () => {
    expect(findingFor('dayjs-diff-default-unit', 'sub-second span')).toBeUndefined();
  });

  it('agrees exactly on .format(...) token translation', () => {
    expect(findingFor('dayjs-format-tokens', 'midnight, all-zero time fields')).toBeUndefined();
    expect(findingFor('dayjs-format-tokens', 'single-digit time components')).toBeUndefined();
  });

  it('agrees on basic parsing (leap day, year boundary)', () => {
    expect(findingFor('dayjs-parse-plainDate', 'leap day')).toBeUndefined();
    expect(findingFor('dayjs-parse-plainDate', 'year boundary')).toBeUndefined();
  });

  it('produces zero mismatches — the one known gap was fixed in Milestone 11', () => {
    expect(findings).toHaveLength(0);
  });
});
