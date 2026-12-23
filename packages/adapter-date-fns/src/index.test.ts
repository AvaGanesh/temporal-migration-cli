import { describe, expect, it } from 'vitest';
import type { Classification, ParsedCallChain } from '@temporal-migrate/core';
import { dateFnsAdapter } from './index.js';

function chain(rootText: string, args: string[]): ParsedCallChain {
  return { usageSiteId: 'site-1', rootText, links: [{ method: '', args }] };
}

function classification(guess: Classification['guess']): Classification {
  return { usageSiteId: 'site-1', guess, confidence: 'high', reason: 'test' };
}

describe('dateFnsAdapter.mapUsageSite', () => {
  it('maps parseISO(iso) per classification', () => {
    expect(
      dateFnsAdapter.mapUsageSite(chain('parseISO', ['iso']), classification('PlainDate')),
    ).toEqual({
      type: 'rewrite',
      usageSiteId: 'site-1',
      newText: 'Temporal.PlainDate.from(iso)',
      requiresTemporalImport: true,
    });
    expect(
      dateFnsAdapter.mapUsageSite(chain('parseISO', ['iso']), classification('PlainDateTime')),
    ).toMatchObject({ newText: 'Temporal.PlainDateTime.from(iso)' });
  });

  it('flags parse(dateString, formatString, referenceDate) — a custom-format parse', () => {
    const result = dateFnsAdapter.mapUsageSite(
      chain('parse', ['input', "'dd/MM/yyyy'", 'new Date()']),
      classification('PlainDate'),
    );
    expect(result.type).toBe('manual-review');
  });

  it('maps addX/subX functions to .add/.subtract, with the unit taken from the function name itself', () => {
    expect(
      dateFnsAdapter.mapUsageSite(chain('addDays', ['d', '7']), classification('PlainDate')),
    ).toEqual({
      type: 'rewrite',
      usageSiteId: 'site-1',
      newText: 'd.add({ days: 7 })',
      requiresTemporalImport: false,
    });
    expect(
      dateFnsAdapter.mapUsageSite(chain('addMonths', ['d', '1']), classification('PlainDate')),
    ).toMatchObject({ newText: 'd.add({ months: 1 })' });
    expect(
      dateFnsAdapter.mapUsageSite(chain('subWeeks', ['d', '2']), classification('PlainDate')),
    ).toMatchObject({ newText: 'd.subtract({ weeks: 2 })' });
  });

  it('maps differenceInX (exact) to a truncated, relativeTo-qualified since/total', () => {
    const result = dateFnsAdapter.mapUsageSite(
      chain('differenceInMonths', ['end', 'start']),
      classification('Duration'),
    );
    expect(result).toEqual({
      type: 'rewrite',
      usageSiteId: 'site-1',
      newText: "Math.trunc(end.since(start).total({ unit: 'months', relativeTo: start }))",
      requiresTemporalImport: false,
    });
  });

  it('maps differenceInCalendarYears/Months via direct year/month arithmetic, not .since()', () => {
    expect(
      dateFnsAdapter.mapUsageSite(
        chain('differenceInCalendarYears', ['end', 'start']),
        classification('PlainDate'),
      ),
    ).toMatchObject({ newText: '(end.year - start.year)' });

    expect(
      dateFnsAdapter.mapUsageSite(
        chain('differenceInCalendarMonths', ['end', 'start']),
        classification('PlainDate'),
      ),
    ).toMatchObject({ newText: '((end.year - start.year) * 12 + (end.month - start.month))' });
  });

  it('converts through .toPlainDate() for differenceInCalendarX on PlainDateTime/ZonedDateTime values', () => {
    const result = dateFnsAdapter.mapUsageSite(
      chain('differenceInCalendarMonths', ['end', 'start']),
      classification('PlainDateTime'),
    );
    expect(result).toMatchObject({
      newText:
        '((end.toPlainDate().year - start.toPlainDate().year) * 12 + (end.toPlainDate().month - start.toPlainDate().month))',
    });
  });

  it('maps differenceInCalendarDays via .since() on the calendar-date-only form, no relativeTo needed', () => {
    const result = dateFnsAdapter.mapUsageSite(
      chain('differenceInCalendarDays', ['end', 'start']),
      classification('PlainDate'),
    );
    expect(result).toMatchObject({ newText: "end.since(start).total('days')" });
  });

  it('flags differenceInCalendarWeeks — ISO week alignment not implemented', () => {
    const result = dateFnsAdapter.mapUsageSite(
      chain('differenceInCalendarWeeks', ['end', 'start']),
      classification('PlainDate'),
    );
    expect(result.type).toBe('manual-review');
  });

  it('renames getYear/getHours/getMinutes/getSeconds/getMilliseconds to bare Temporal properties', () => {
    expect(
      dateFnsAdapter.mapUsageSite(chain('getYear', ['d']), classification('PlainDate')),
    ).toMatchObject({ newText: 'd.year' });
    expect(
      dateFnsAdapter.mapUsageSite(chain('getHours', ['d']), classification('PlainDateTime')),
    ).toMatchObject({ newText: 'd.hour' });
  });

  it('translates getDate() (day of month) to .day, and getDay() (weekday) to (d.dayOfWeek % 7)', () => {
    expect(
      dateFnsAdapter.mapUsageSite(chain('getDate', ['d']), classification('PlainDate')),
    ).toMatchObject({ newText: 'd.day' });
    expect(
      dateFnsAdapter.mapUsageSite(chain('getDay', ['d']), classification('PlainDate')),
    ).toMatchObject({ newText: '(d.dayOfWeek % 7)' });
  });

  it('translates getMonth() (zero-indexed) to (d.month - 1)', () => {
    const result = dateFnsAdapter.mapUsageSite(
      chain('getMonth', ['d']),
      classification('PlainDate'),
    );
    expect(result).toMatchObject({ newText: '(d.month - 1)' });
  });

  it('maps setYear/setHours/setMinutes/setSeconds/setMilliseconds via .with({...})', () => {
    expect(
      dateFnsAdapter.mapUsageSite(chain('setYear', ['d', '2025']), classification('PlainDate')),
    ).toMatchObject({ newText: 'd.with({ year: 2025 })' });
  });

  it('translates setMonth(d, n) with the +1 index adjustment', () => {
    const result = dateFnsAdapter.mapUsageSite(
      chain('setMonth', ['d', '5']),
      classification('PlainDate'),
    );
    expect(result).toMatchObject({ newText: 'd.with({ month: 5 + 1 })' });
  });

  it('translates setDate(d, n) via .with({ day: n }) — a key rename', () => {
    const result = dateFnsAdapter.mapUsageSite(
      chain('setDate', ['d', '15']),
      classification('PlainDate'),
    );
    expect(result).toMatchObject({ newText: 'd.with({ day: 15 })' });
  });

  it('flags setDay(d, n) — sets the weekday by shifting within the week, not a simple field write', () => {
    const result = dateFnsAdapter.mapUsageSite(
      chain('setDay', ['d', '3']),
      classification('PlainDate'),
    );
    expect(result.type).toBe('manual-review');
  });

  describe('isBefore/isAfter/isEqual/isSameDay', () => {
    it('translates isBefore(a, b) via Temporal.<Type>.compare(...) < 0', () => {
      const result = dateFnsAdapter.mapUsageSite(
        chain('isBefore', ['a', 'b']),
        classification('PlainDate'),
      );
      expect(result).toEqual({
        type: 'rewrite',
        usageSiteId: 'site-1',
        newText: '(Temporal.PlainDate.compare(a, b) < 0)',
        requiresTemporalImport: true,
      });
    });

    it('translates isAfter(a, b) via Temporal.<Type>.compare(...) > 0', () => {
      const result = dateFnsAdapter.mapUsageSite(
        chain('isAfter', ['a', 'b']),
        classification('Instant'),
      );
      expect(result).toMatchObject({ newText: '(Temporal.Instant.compare(a, b) > 0)' });
    });

    it('translates isEqual(a, b) via Temporal.<Type>.compare(...) === 0', () => {
      const result = dateFnsAdapter.mapUsageSite(
        chain('isEqual', ['a', 'b']),
        classification('PlainDateTime'),
      );
      expect(result).toMatchObject({ newText: '(Temporal.PlainDateTime.compare(a, b) === 0)' });
    });

    it("translates isSameDay(a, b) via .equals(...) on each side's calendar date", () => {
      expect(
        dateFnsAdapter.mapUsageSite(chain('isSameDay', ['a', 'b']), classification('PlainDate')),
      ).toMatchObject({ newText: 'a.equals(b)' });
      expect(
        dateFnsAdapter.mapUsageSite(
          chain('isSameDay', ['a', 'b']),
          classification('PlainDateTime'),
        ),
      ).toMatchObject({ newText: 'a.toPlainDate().equals(b.toPlainDate())' });
    });
  });

  describe('startOfX/endOfX', () => {
    it('translates startOfMonth/startOfYear via .with({...})', () => {
      expect(
        dateFnsAdapter.mapUsageSite(chain('startOfMonth', ['d']), classification('PlainDate')),
      ).toMatchObject({ newText: 'd.with({ day: 1 })' });
      expect(
        dateFnsAdapter.mapUsageSite(chain('startOfYear', ['d']), classification('PlainDate')),
      ).toMatchObject({ newText: 'd.with({ month: 1, day: 1 })' });
    });

    it('translates startOfDay on a PlainDateTime by zeroing time fields', () => {
      const result = dateFnsAdapter.mapUsageSite(
        chain('startOfDay', ['d']),
        classification('PlainDateTime'),
      );
      expect(result).toMatchObject({
        newText: 'd.with({ hour: 0, minute: 0, second: 0, millisecond: 0 })',
      });
    });

    it('flags startOfDay on a PlainDate (no time fields to zero)', () => {
      const result = dateFnsAdapter.mapUsageSite(
        chain('startOfDay', ['d']),
        classification('PlainDate'),
      );
      expect(result.type).toBe('manual-review');
    });

    it('never translates endOfX — not implemented', () => {
      const result = dateFnsAdapter.mapUsageSite(
        chain('endOfMonth', ['d']),
        classification('PlainDate'),
      );
      expect(result.type).toBe('manual-review');
    });
  });

  it('translates format(date, tokenString) with safelisted numeric tokens', () => {
    const result = dateFnsAdapter.mapUsageSite(
      chain('format', ['d', "'yyyy-MM-dd'"]),
      classification('PlainDate'),
    );
    expect(result).toMatchObject({
      type: 'rewrite',
      newText:
        "`${String(d.year).padStart(4, '0')}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`",
    });
  });

  it('flags format(date, ...) with an unsupported token (e.g. locale-dependent weekday name)', () => {
    const result = dateFnsAdapter.mapUsageSite(
      chain('format', ['d', "'EEEE'"]),
      classification('PlainDate'),
    );
    expect(result.type).toBe('manual-review');
  });

  it('flags a method chained directly onto a date-fns call — date-fns never chains', () => {
    const result = dateFnsAdapter.mapUsageSite(
      {
        usageSiteId: 'site-1',
        rootText: 'parseISO',
        links: [
          { method: '', args: ['iso'] },
          { method: 'getTime', args: [] },
        ],
      },
      classification('Instant'),
    );
    expect(result.type).toBe('manual-review');
  });

  it('flags an unmapped function for manual review instead of guessing', () => {
    const result = dateFnsAdapter.mapUsageSite(
      chain('someUnmappedFn', ['d']),
      classification('PlainDate'),
    );
    expect(result.type).toBe('manual-review');
  });

  it('refuses to map an AMBIGUOUS classification rather than guessing', () => {
    const result = dateFnsAdapter.mapUsageSite(
      chain('parseISO', ['iso']),
      classification('AMBIGUOUS'),
    );
    expect(result.type).toBe('manual-review');
  });

  it(
    "flags 'valueOf'/'toString'/'constructor' function names for manual review instead of " +
      'splicing in the inherited Object.prototype function itself — GET_FUNCTIONS/' +
      'SET_FUNCTIONS/DURATION_KEY_BY_UNIT_SUFFIX are plain object literals and inherit ' +
      "Object.prototype, so a bare `table['valueOf']` silently returns " +
      '`Object.prototype.valueOf` instead of `undefined`. Not independently reachable through ' +
      "the real Scanner (which only ever captures a name actually imported `from 'date-fns'`), " +
      'but guarded for the same reason and the same fix cost as the other three adapters, ' +
      "found by running the real published package against a real open-source repo's code",
    () => {
      for (const fnName of ['valueOf', 'toString', 'constructor', 'hasOwnProperty']) {
        const result = dateFnsAdapter.mapUsageSite(chain(fnName, ['d']), classification('Instant'));
        expect(result.type, `${fnName}(...) should be manual-review, not a rewrite`).toBe(
          'manual-review',
        );
        if (result.type === 'manual-review') {
          expect(result.reason).not.toContain('[native code]');
          expect(result.reason).not.toContain('function');
        }
      }
    },
  );
});
