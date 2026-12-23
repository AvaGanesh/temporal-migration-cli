import { runValidationBattery } from '@temporal-migrate/core';
import { describe, expect, it } from 'vitest';
import { dateFnsAdapter } from './index.js';

const findings = runValidationBattery(dateFnsAdapter);

function findingFor(caseId: string, seedDescription: string) {
  return findings.find((f) => f.caseId === caseId && f.seedDescription === seedDescription);
}

describe('runValidationBattery(dateFnsAdapter) against real date-fns + real temporal-polyfill', () => {
  it('agrees exactly on basic parsing (leap day, year boundary)', () => {
    expect(findingFor('date-fns-parse-plainDate', 'leap day')).toBeUndefined();
    expect(findingFor('date-fns-parse-plainDate', 'year boundary')).toBeUndefined();
  });

  it('agrees exactly on getMonth zero-indexing for both January and December', () => {
    expect(findingFor('date-fns-getMonth', 'January (zero)')).toBeUndefined();
    expect(findingFor('date-fns-getMonth', 'December (eleven)')).toBeUndefined();
  });

  it('agrees exactly on getDay weekday translation, including Sunday (the one day that numerically differs before % 7)', () => {
    expect(findingFor('date-fns-getDay', 'Sunday')).toBeUndefined();
    expect(findingFor('date-fns-getDay', 'Monday')).toBeUndefined();
    expect(findingFor('date-fns-getDay', 'Saturday')).toBeUndefined();
  });

  it('agrees exactly on getDate (day of month)', () => {
    expect(findingFor('date-fns-getDate', 'mid-month')).toBeUndefined();
  });

  it('agrees on addMonths end-of-month clamping and subDays crossing a month boundary', () => {
    expect(findingFor('date-fns-addMonths-clamping', 'Jan 31 + 1 month')).toBeUndefined();
    expect(findingFor('date-fns-subDays', 'crosses a month boundary backward')).toBeUndefined();
  });

  it('agrees on differenceInMonths truncation toward zero, forward and reversed (negative)', () => {
    expect(
      findingFor('date-fns-differenceInMonths-truncation', 'non-whole month span, forward'),
    ).toBeUndefined();
    expect(
      findingFor(
        'date-fns-differenceInMonths-truncation',
        'non-whole month span, reversed (negative)',
      ),
    ).toBeUndefined();
  });

  it('agrees that differenceInCalendarMonths genuinely differs from differenceInMonths (ignores day-of-month)', () => {
    expect(
      findingFor(
        'date-fns-differenceInCalendarMonths',
        'Jan 20 -> Mar 10: 1 exact month but 2 calendar months',
      ),
    ).toBeUndefined();
  });

  it('agrees on isBefore/isAfter/isSameDay via Temporal.compare / .equals, in both directions', () => {
    expect(findingFor('date-fns-isBefore', 'earlier is before later')).toBeUndefined();
    expect(findingFor('date-fns-isBefore', 'later is not before earlier')).toBeUndefined();
    expect(findingFor('date-fns-isAfter', 'later is after earlier')).toBeUndefined();
    expect(findingFor('date-fns-isSameDay', 'same date')).toBeUndefined();
    expect(findingFor('date-fns-isSameDay', 'different dates')).toBeUndefined();
  });

  it('agrees on setMonth (zero-indexed write) and startOfMonth', () => {
    expect(findingFor('date-fns-setMonth', 'set zero-indexed month 5 (June)')).toBeUndefined();
    expect(findingFor('date-fns-startOfMonth', 'mid-month date')).toBeUndefined();
  });

  it('agrees exactly on format(...) token translation', () => {
    expect(findingFor('date-fns-format-tokens', 'midnight, all-zero time fields')).toBeUndefined();
    expect(findingFor('date-fns-format-tokens', 'single-digit time components')).toBeUndefined();
  });

  it('produces zero mismatches', () => {
    expect(findings).toHaveLength(0);
  });
});
