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

  it(
    'Milestone 17: maps .diff(Date.now(), unit) to a truncated .since(...).total(...) ' +
      '(exact-time units only — no relativeTo: confirmed an Instant cannot serve as ' +
      "relativeTo, and exact units don't need it)",
    () => {
      const result = dayjsAdapter.mapUsageSite(
        chain('end', [{ method: 'diff', args: ['Date.now()', "'hour'"] }]),
        classification('Duration'),
      );
      expect(result).toEqual({
        type: 'rewrite',
        usageSiteId: 'site-1',
        newText: "Math.trunc(end.since(Temporal.Now.instant()).total({ unit: 'hours' }))",
        requiresTemporalImport: true,
      });
    },
  );

  it('defaults .diff(other) with no unit argument to milliseconds, matching dayjs', () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('end', [{ method: 'diff', args: ['new Date()'] }]),
      classification('Duration'),
    );
    expect(result).toMatchObject({
      newText: "Math.trunc(end.since(Temporal.Now.instant()).total({ unit: 'milliseconds' }))",
    });
  });

  it("does not truncate .diff(other, unit, true) — dayjs's float mode", () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('end', [{ method: 'diff', args: ['dayjs(start)', "'second'", 'true'] }]),
      classification('Duration'),
    );
    expect(result).toMatchObject({
      newText: "end.since(Temporal.Instant.from(start)).total({ unit: 'seconds' })",
    });
  });

  it('maps a bare dayjs() (the "now" shape) as .diff(...)\'s own argument', () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('end', [{ method: 'diff', args: ['dayjs()', "'minute'"] }]),
      classification('Duration'),
    );
    expect(result).toMatchObject({
      newText: "Math.trunc(end.since(Temporal.Now.instant()).total({ unit: 'minutes' }))",
    });
  });

  it("declines .diff(..., 'month') — a calendar unit needs a real anchor this tool can't safely supply on an Instant basis", () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('end', [{ method: 'diff', args: ['Date.now()', "'month'"] }]),
      classification('Duration'),
    );
    expect(result.type).toBe('manual-review');
    expect((result as { reason: string }).reason).toContain('calendar anchor');
  });

  it("declines .diff(...) when the argument isn't a recognized literal or inline dayjs(...) call (e.g. a bare identifier) — no cross-site lookup here", () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('end', [{ method: 'diff', args: ['start', "'hour'"] }]),
      classification('Duration'),
    );
    expect(result.type).toBe('manual-review');
    expect((result as { reason: string }).reason).toContain("isn't a recognized literal");
  });

  it(
    'anchors dayjs(x).diff(...) as an Instant root rather than declining outright — ' +
      '.diff(...) is fundamentally epoch-based, so the Duration guess alone no longer ' +
      'blocks root construction',
    () => {
      const result = dayjsAdapter.mapUsageSite(
        chain('dayjs', [
          { method: '', args: ['trendEnd'] },
          { method: 'diff', args: ['Date.now()', "'hour'", 'true'] },
        ]),
        classification('Duration'),
      );
      expect(result).toEqual({
        type: 'rewrite',
        usageSiteId: 'site-1',
        newText:
          "Temporal.Instant.from(trendEnd).since(Temporal.Now.instant()).total({ unit: 'hours' })",
        requiresTemporalImport: true,
      });
    },
  );

  it('maps bare dayjs().diff(...) through the NOW_CONSTRUCTOR root path', () => {
    const result = dayjsAdapter.mapUsageSite(
      chain('dayjs', [
        { method: '', args: [] },
        { method: 'diff', args: ['new Date()', "'second'"] },
      ]),
      classification('Duration'),
    );
    expect(result).toMatchObject({
      newText:
        "Math.trunc(Temporal.Now.instant().since(Temporal.Now.instant()).total({ unit: 'seconds' }))",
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

  describe('Milestone 15: .startOf(...)', () => {
    it("translates .startOf('month')/.startOf('year') via .with({...}) on a date-only type", () => {
      expect(
        dayjsAdapter.mapUsageSite(
          chain('d', [{ method: 'startOf', args: ["'month'"] }]),
          classification('PlainDate'),
        ),
      ).toMatchObject({ newText: 'd.with({ day: 1 })' });

      expect(
        dayjsAdapter.mapUsageSite(
          chain('d', [{ method: 'startOf', args: ["'year'"] }]),
          classification('PlainDate'),
        ),
      ).toMatchObject({ newText: 'd.with({ month: 1, day: 1 })' });
    });

    it("translates .startOf('day') via .with({...}) zeroing time fields, only when the guess has time fields", () => {
      expect(
        dayjsAdapter.mapUsageSite(
          chain('d', [{ method: 'startOf', args: ["'day'"] }]),
          classification('PlainDateTime'),
        ),
      ).toMatchObject({ newText: 'd.with({ hour: 0, minute: 0, second: 0, millisecond: 0 })' });

      const noTimeFields = dayjsAdapter.mapUsageSite(
        chain('d', [{ method: 'startOf', args: ["'day'"] }]),
        classification('PlainDate'),
      );
      expect(noTimeFields.type).toBe('manual-review');
    });

    it("flags .startOf('week') (locale-dependent) for manual review, same scope cut as adapter-moment", () => {
      const result = dayjsAdapter.mapUsageSite(
        chain('d', [{ method: 'startOf', args: ["'week'"] }]),
        classification('PlainDate'),
      );
      expect(result.type).toBe('manual-review');
    });

    it('still never translates .endOf(...)', () => {
      const result = dayjsAdapter.mapUsageSite(
        chain('d', [{ method: 'endOf', args: ["'day'"] }]),
        classification('PlainDateTime'),
      );
      expect(result.type).toBe('manual-review');
    });
  });

  describe('Milestone 15: dayjs.tz(date, zone) — the static two-argument form', () => {
    it('maps an offset-less string literal via PlainDateTime.from(...).toZonedDateTime(...)', () => {
      const result = dayjsAdapter.mapUsageSite(
        chain('dayjs', [{ method: 'tz', args: ["'2024-06-15T10:00:00'", "'America/New_York'"] }]),
        classification('ZonedDateTime'),
      );
      expect(result).toMatchObject({
        newText:
          "Temporal.PlainDateTime.from('2024-06-15T10:00:00').toZonedDateTime('America/New_York')",
      });
    });

    it('flags a non-literal (variable) date argument for manual review — the common real-world shape', () => {
      const result = dayjsAdapter.mapUsageSite(
        chain('dayjs', [{ method: 'tz', args: ['sixDaysAgoDate', 'APP_TIME_ZONE'] }]),
        classification('ZonedDateTime'),
      );
      expect(result.type).toBe('manual-review');
    });

    it('flags a literal that carries its own offset/Z for manual review — confirmed dayjs discards it, surprisingly', () => {
      for (const literal of ["'2024-06-15T10:00:00Z'", "'2024-06-15T10:00:00+05:30'"]) {
        const result = dayjsAdapter.mapUsageSite(
          chain('dayjs', [{ method: 'tz', args: [literal, "'America/New_York'"] }]),
          classification('ZonedDateTime'),
        );
        expect(result.type, `${literal} should be manual-review`).toBe('manual-review');
      }
    });

    it(
      'flags the THREE-argument static form (date, format, zone) for manual review, rather ' +
        'than silently treating the format string as the zone — a real bug found via ' +
        'examples/dayjs-zenith-admin, not hypothetical',
      () => {
        const result = dayjsAdapter.mapUsageSite(
          chain('dayjs', [
            {
              method: 'tz',
              args: ["'2026-07-05 12:00:00'", "'YYYY-MM-DD HH:mm:ss'", 'APP_TIME_ZONE'],
            },
          ]),
          classification('ZonedDateTime'),
        );
        expect(result.type).toBe('manual-review');
        if (result.type === 'manual-review') {
          expect(result.reason).toContain('three-argument form');
        }
      },
    );

    it('flags a non-ZonedDateTime classification for manual review', () => {
      const result = dayjsAdapter.mapUsageSite(
        chain('dayjs', [{ method: 'tz', args: ["'2024-06-15'", "'America/New_York'"] }]),
        classification('PlainDate'),
      );
      expect(result.type).toBe('manual-review');
    });
  });

  describe('Milestone 16: .isBefore/.isAfter/.isSame', () => {
    it('translates .isBefore(other) via Temporal.<Type>.compare(...) < 0', () => {
      const result = dayjsAdapter.mapUsageSite(
        chain('a', [{ method: 'isBefore', args: ['b'] }]),
        classification('PlainDate'),
      );
      expect(result).toMatchObject({ newText: '(Temporal.PlainDate.compare(a, b) < 0)' });
    });

    it('translates .isAfter(other) via Temporal.<Type>.compare(...) > 0', () => {
      const result = dayjsAdapter.mapUsageSite(
        chain('a', [{ method: 'isAfter', args: ['b'] }]),
        classification('Instant'),
      );
      expect(result).toMatchObject({ newText: '(Temporal.Instant.compare(a, b) > 0)' });
    });

    it('translates .isSame(other) (1-arg form) via Temporal.<Type>.compare(...) === 0', () => {
      const result = dayjsAdapter.mapUsageSite(
        chain('a', [{ method: 'isSame', args: ['b'] }]),
        classification('PlainDateTime'),
      );
      expect(result).toMatchObject({ newText: '(Temporal.PlainDateTime.compare(a, b) === 0)' });
    });

    it('flags .isSame(other, unit) — the granularity form has different semantics than equality', () => {
      const result = dayjsAdapter.mapUsageSite(
        chain('a', [{ method: 'isSame', args: ['b', "'day'"] }]),
        classification('PlainDate'),
      );
      expect(result.type).toBe('manual-review');
    });
  });
});
