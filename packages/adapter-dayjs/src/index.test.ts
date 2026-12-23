import { describe, expect, it } from 'vitest';
import type { Classification, ParsedCallChain } from '@temporal-migrate/core';
import { dayjsAdapter } from './index.js';

function chain(rootText: string, links: ParsedCallChain['links'] = []): ParsedCallChain {
  return { usageSiteId: 'site-1', rootText, links };
}

function classification(guess: Classification['guess']): Classification {
  return { usageSiteId: 'site-1', guess, confidence: 'high', reason: 'test' };
}

describe('dayjsAdapter.mapUsageSite', () => {
  it('maps bare dayjs() (the "now" shape) per classification', () => {
    expect(
      dayjsAdapter.mapUsageSite(
        chain('dayjs', [{ method: '', args: [] }]),
        classification('Instant'),
      ),
    ).toEqual({
      type: 'rewrite',
      usageSiteId: 'site-1',
      newText: 'Temporal.Now.instant()',
      requiresTemporalImport: true,
    });

    expect(
      dayjsAdapter.mapUsageSite(
        chain('dayjs', [{ method: '', args: [] }]),
        classification('ZonedDateTime'),
      ),
    ).toMatchObject({ newText: 'Temporal.Now.zonedDateTimeISO()' });
  });

  it('maps dayjs(iso) (the "parse" shape, one arg) per classification', () => {
    expect(
      dayjsAdapter.mapUsageSite(
        chain('dayjs', [{ method: '', args: ['iso'] }]),
        classification('PlainDate'),
      ),
    ).toEqual({
      type: 'rewrite',
      usageSiteId: 'site-1',
      newText: 'Temporal.PlainDate.from(iso)',
      requiresTemporalImport: true,
    });

    expect(
      dayjsAdapter.mapUsageSite(
        chain('dayjs', [{ method: '', args: ['iso'] }]),
        classification('PlainDateTime'),
      ),
    ).toMatchObject({ newText: 'Temporal.PlainDateTime.from(iso)' });
  });

  it('flags dayjs(input, format, locale, strict) — a custom-format parse — for manual review', () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('dayjs', [{ method: '', args: ['input', "'DD/MM/YYYY'"] }]),
      classification('PlainDate'),
    );
    expect(result.type).toBe('manual-review');
  });

  it('maps .add/.subtract, normalizing the unit string to a plural Duration key', () => {
    expect(
      dayjsAdapter.mapUsageSite(
        chain('dt', [{ method: 'add', args: ['1', "'day'"] }]),
        classification('PlainDate'),
      ),
    ).toEqual({
      type: 'rewrite',
      usageSiteId: 'site-1',
      newText: 'dt.add({ days: 1 })',
      requiresTemporalImport: false,
    });

    expect(
      dayjsAdapter.mapUsageSite(
        chain('dt', [{ method: 'subtract', args: ['3', "'days'"] }]),
        classification('PlainDate'),
      ),
    ).toMatchObject({ newText: 'dt.subtract({ days: 3 })' });

    // Single-letter shorthand, case-sensitive: lowercase 'm' is minute...
    expect(
      dayjsAdapter.mapUsageSite(
        chain('dt', [{ method: 'add', args: ['5', "'m'"] }]),
        classification('PlainDateTime'),
      ),
    ).toMatchObject({ newText: 'dt.add({ minutes: 5 })' });

    // ...and uppercase 'M' is month.
    expect(
      dayjsAdapter.mapUsageSite(
        chain('dt', [{ method: 'add', args: ['1', "'M'"] }]),
        classification('PlainDate'),
      ),
    ).toMatchObject({ newText: 'dt.add({ months: 1 })' });
  });

  it('flags an unrecognized .add(...) unit (e.g. quarter) for manual review rather than guessing', () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('dt', [{ method: 'add', args: ['1', "'quarter'"] }]),
      classification('PlainDate'),
    );
    expect(result.type).toBe('manual-review');
  });

  it('maps .diff(other, unit) to a truncated, relativeTo-qualified .since(...).total(...)', () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('end', [{ method: 'diff', args: ['start', "'month'"] }]),
      classification('Duration'),
    );
    expect(result).toEqual({
      type: 'rewrite',
      usageSiteId: 'site-1',
      newText: "Math.trunc(end.since(start).total({ unit: 'months', relativeTo: start }))",
      requiresTemporalImport: false,
    });
  });

  it('defaults .diff(other) with no unit argument to milliseconds, matching dayjs', () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('end', [{ method: 'diff', args: ['start'] }]),
      classification('Duration'),
    );
    expect(result).toMatchObject({
      newText: "Math.trunc(end.since(start).total({ unit: 'milliseconds', relativeTo: start }))",
    });
  });

  it("does not truncate .diff(other, unit, true) — dayjs's float mode", () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('end', [{ method: 'diff', args: ['start', "'day'", 'true'] }]),
      classification('Duration'),
    );
    expect(result).toMatchObject({
      newText: "end.since(start).total({ unit: 'days', relativeTo: start })",
    });
  });

  it('renames .year()/.hour()/.minute()/.second()/.millisecond() to bare Temporal properties', () => {
    expect(
      dayjsAdapter.mapUsageSite(
        chain('d', [{ method: 'year', args: [] }]),
        classification('PlainDate'),
      ),
    ).toMatchObject({ newText: 'd.year' });

    expect(
      dayjsAdapter.mapUsageSite(
        chain('d', [{ method: 'hour', args: [] }]),
        classification('PlainDateTime'),
      ),
    ).toMatchObject({ newText: 'd.hour' });
  });

  it('translates .date() (day of month) to .day — a rename, not a passthrough', () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('d', [{ method: 'date', args: [] }]),
      classification('PlainDate'),
    );
    expect(result).toMatchObject({ newText: 'd.day' });
  });

  it('translates .day() (weekday, 0=Sun..6=Sat) to (d.dayOfWeek % 7), not a bare rename', () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('d', [{ method: 'day', args: [] }]),
      classification('PlainDate'),
    );
    expect(result).toMatchObject({ newText: '(d.dayOfWeek % 7)' });
  });

  it('translates .month() (zero-indexed) to (d.month - 1), not a bare rename', () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('d', [{ method: 'month', args: [] }]),
      classification('PlainDate'),
    );
    expect(result).toMatchObject({ newText: '(d.month - 1)' });
  });

  it('maps .tz(zone) the same way adapter-luxon maps .setZone', () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('d', [{ method: 'tz', args: ["'utc'"] }]),
      classification('ZonedDateTime'),
    );
    expect(result).toMatchObject({ newText: "d.withTimeZone('utc')" });
  });

  it('translates .format(...) with safelisted numeric tokens on a confidently-classified site', () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('dayjs', [
        { method: '', args: [] },
        { method: 'format', args: ["'YYYY-MM-DD'"] },
      ]),
      classification('PlainDate'),
    );
    expect(result).toMatchObject({
      type: 'rewrite',
      newText:
        "`${String(Temporal.Now.plainDateISO().year).padStart(4, '0')}-${String(Temporal.Now.plainDateISO().month).padStart(2, '0')}-${String(Temporal.Now.plainDateISO().day).padStart(2, '0')}`",
    });
  });

  it('flags .format(...) with an unsupported token (lowercase d = weekday, not day-of-month) for manual review', () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('dayjs', [
        { method: '', args: [] },
        { method: 'format', args: ["'YYYY-MM-dd'"] },
      ]),
      classification('PlainDate'),
    );
    expect(result.type).toBe('manual-review');
  });

  it('flags .utc() for manual review — no mapping attempted, unlike .tz(zone)', () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('d', [{ method: 'utc', args: [] }]),
      classification('ZonedDateTime'),
    );
    expect(result.type).toBe('manual-review');
  });

  it('flags .toISOString()/.toJSON()/.toString() for manual review instead of guessing', () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('d', [{ method: 'toISOString', args: [] }]),
      classification('Instant'),
    );
    expect(result.type).toBe('manual-review');
  });

  it('flags an unmapped method for manual review instead of guessing', () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('d', [{ method: 'someUnmappedMethod', args: [] }]),
      classification('PlainDate'),
    );
    expect(result.type).toBe('manual-review');
  });

  it('refuses to map an AMBIGUOUS classification rather than guessing', () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('dayjs', [{ method: '', args: [] }]),
      classification('AMBIGUOUS'),
    );
    expect(result.type).toBe('manual-review');
  });

  it(
    'flags .valueOf()/.toString()/.constructor() for manual review instead of splicing in ' +
      'the inherited Object.prototype function itself — found by running the real published ' +
      "package against a real open-source repo's code (plain object lookup tables like " +
      "FIELD_GETTER_RENAME/METHOD_MAP inherit Object.prototype, so a bare `table['valueOf']` " +
      'silently returns `Object.prototype.valueOf` instead of `undefined`)',
    () => {
      for (const method of ['valueOf', 'toString', 'constructor', 'hasOwnProperty']) {
        const result = dayjsAdapter.mapUsageSite(
          chain('dayjs', [
            { method: '', args: ["'2024-01-01'"] },
            { method, args: [] },
          ]),
          classification('Instant'),
        );
        expect(result.type, `.${method}() should be manual-review, not a rewrite`).toBe(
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
