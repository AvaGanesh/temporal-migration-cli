import { runValidationBattery } from '@temporal-migrate/core';
import { describe, expect, it } from 'vitest';
import { momentAdapter } from './index.js';

const findings = runValidationBattery(momentAdapter);

function findingFor(caseId: string, seedDescription: string) {
  return findings.find((f) => f.caseId === caseId && f.seedDescription === seedDescription);
}

describe('runValidationBattery(momentAdapter) against real moment + real temporal-polyfill', () => {
  it('agrees exactly on basic parsing (leap day, year boundary)', () => {
    expect(findingFor('moment-parse-plainDate', 'leap day')).toBeUndefined();
    expect(findingFor('moment-parse-plainDate', 'year boundary')).toBeUndefined();
  });

  it('agrees exactly on .month() zero-indexing for both January and December', () => {
    expect(findingFor('moment-month-accessor', 'January (zero)')).toBeUndefined();
    expect(findingFor('moment-month-accessor', 'December (eleven)')).toBeUndefined();
  });

  it('agrees exactly on .day() weekday translation, including Sunday (the one day that numerically differs before % 7)', () => {
    expect(findingFor('moment-day-weekday', 'Sunday')).toBeUndefined();
    expect(findingFor('moment-day-weekday', 'Monday')).toBeUndefined();
    expect(findingFor('moment-day-weekday', 'Saturday')).toBeUndefined();
  });

  it('agrees exactly on .date() (day of month)', () => {
    expect(findingFor('moment-date-of-month', 'mid-month')).toBeUndefined();
  });

  it('agrees on .add(...)/.subtract(...) when safely reassigned to the same name, including end-of-month clamping and unit shorthand', () => {
    expect(findingFor('moment-add-month-clamping', 'Jan 31 + 1 month')).toBeUndefined();
    expect(findingFor('moment-add-unit-shorthand', 'one week forward')).toBeUndefined();
    expect(findingFor('moment-subtract-days', 'crosses a month boundary backward')).toBeUndefined();
  });

  it('agrees on .diff(...) truncation toward zero, forward and reversed (negative), with an Instant-anchored root and an inline moment(...) operand', () => {
    expect(
      findingFor(
        'moment-diff-instant-anchored-inline-operand',
        'non-whole-second span, forward (positive)',
      ),
    ).toBeUndefined();
    expect(
      findingFor(
        'moment-diff-instant-anchored-inline-operand',
        'non-whole-second span, reversed (negative)',
      ),
    ).toBeUndefined();
  });

  it('agrees on .diff(...) with no unit argument defaulting to milliseconds', () => {
    expect(findingFor('moment-diff-default-unit', 'sub-second span')).toBeUndefined();
  });

  it('agrees exactly on .format(...) token translation', () => {
    expect(findingFor('moment-format-tokens', 'midnight, all-zero time fields')).toBeUndefined();
    expect(findingFor('moment-format-tokens', 'single-digit time components')).toBeUndefined();
  });

  it('agrees on .isBefore(...)/.isAfter(...)/.isSame(...) via Temporal.compare, in both directions', () => {
    expect(findingFor('moment-isBefore', 'earlier is before later')).toBeUndefined();
    expect(findingFor('moment-isBefore', 'later is not before earlier')).toBeUndefined();
    expect(findingFor('moment-isAfter', 'later is after earlier')).toBeUndefined();
    expect(findingFor('moment-isSame', 'same date')).toBeUndefined();
    expect(findingFor('moment-isSame', 'different dates')).toBeUndefined();
  });

  it('agrees on .set(...) and the overloaded setter form, when safely reassigned to the same name', () => {
    expect(findingFor('moment-set-single-field', 'change year only')).toBeUndefined();
    expect(findingFor('moment-year-setter', 'change year via setter overload')).toBeUndefined();
    expect(findingFor('moment-month-setter', 'set zero-indexed month 5 (June)')).toBeUndefined();
  });

  it('agrees on .startOf(...) for both a date-only and a date+time unit', () => {
    expect(findingFor('moment-startOf-month', 'mid-month date')).toBeUndefined();
    expect(findingFor('moment-startOf-day', 'non-midnight time')).toBeUndefined();
  });

  it('agrees that .clone() is a safe no-op', () => {
    expect(findingFor('moment-clone-noop', 'clone leaves the value unchanged')).toBeUndefined();
  });

  it('produces zero mismatches — every case here is scoped to PlainDate/PlainDateTime specifically to avoid entangling with the already-documented ZonedDateTime bracketed-zone gap', () => {
    expect(findings).toHaveLength(0);
  });
});
