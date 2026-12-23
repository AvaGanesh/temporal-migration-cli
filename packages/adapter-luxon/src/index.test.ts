import { describe, expect, it } from 'vitest';
import type { Classification, ParsedCallChain } from '@temporal-migrate/core';
import { luxonAdapter } from './index.js';

function chain(rootText: string, links: ParsedCallChain['links'] = []): ParsedCallChain {
  return { usageSiteId: 'site-1', rootText, links };
}

function classification(guess: Classification['guess']): Classification {
  return { usageSiteId: 'site-1', guess, confidence: 'high', reason: 'test' };
}

describe('luxonAdapter.mapUsageSite', () => {
  it('maps DateTime.now() per classification', () => {
    expect(
      luxonAdapter.mapUsageSite(
        chain('DateTime', [{ method: 'now', args: [] }]),
        classification('Instant'),
      ),
    ).toEqual({
      type: 'rewrite',
      usageSiteId: 'site-1',
      newText: 'Temporal.Now.instant()',
      requiresTemporalImport: true,
    });

    expect(
      luxonAdapter.mapUsageSite(
        chain('DateTime', [{ method: 'now', args: [] }]),
        classification('ZonedDateTime'),
      ),
    ).toMatchObject({ newText: 'Temporal.Now.zonedDateTimeISO()' });

    expect(
      luxonAdapter.mapUsageSite(
        chain('DateTime', [{ method: 'now', args: [] }]),
        classification('PlainDate'),
      ),
    ).toMatchObject({ newText: 'Temporal.Now.plainDateISO()' });
  });

  it('maps DateTime.fromISO(s) per classification', () => {
    expect(
      luxonAdapter.mapUsageSite(
        chain('DateTime', [{ method: 'fromISO', args: ['iso'] }]),
        classification('PlainDate'),
      ),
    ).toEqual({
      type: 'rewrite',
      usageSiteId: 'site-1',
      newText: 'Temporal.PlainDate.from(iso)',
      requiresTemporalImport: true,
    });

    expect(
      luxonAdapter.mapUsageSite(
        chain('DateTime', [{ method: 'fromISO', args: ['iso'] }]),
        classification('PlainDateTime'),
      ),
    ).toMatchObject({ newText: 'Temporal.PlainDateTime.from(iso)' });
  });

  it('maps .plus/.minus/.setZone on a plain variable root, assuming it is already Temporal', () => {
    expect(
      luxonAdapter.mapUsageSite(
        chain('dt', [{ method: 'plus', args: ['{ days: 1 }'] }]),
        classification('PlainDate'),
      ),
    ).toEqual({
      type: 'rewrite',
      usageSiteId: 'site-1',
      newText: 'dt.add({ days: 1 })',
      requiresTemporalImport: false,
    });

    expect(
      luxonAdapter.mapUsageSite(
        chain('dt', [{ method: 'minus', args: ['{ days: 1 }'] }]),
        classification('PlainDate'),
      ),
    ).toMatchObject({ newText: 'dt.subtract({ days: 1 })' });

    expect(
      luxonAdapter.mapUsageSite(
        chain('dt', [{ method: 'setZone', args: ["'utc'"] }]),
        classification('ZonedDateTime'),
      ),
    ).toMatchObject({ newText: "dt.withTimeZone('utc')" });
  });

  it('collapses .diff(x, "unit") + trailing .unit into .since(x).total("unit")', () => {
    const result = luxonAdapter.mapUsageSite(
      chain('end', [
        { method: 'diff', args: ['start', "'days'"] },
        { method: 'days', args: [] },
      ]),
      classification('Duration'),
    );
    expect(result).toEqual({
      type: 'rewrite',
      usageSiteId: 'site-1',
      newText: "end.since(start).total('days')",
      requiresTemporalImport: false,
    });
  });

  it('flags .diff(...) for manual review when not followed by a matching unit accessor', () => {
    const result = luxonAdapter.mapUsageSite(
      chain('end', [
        { method: 'diff', args: ['start', "'days'"] },
        { method: 'toObject', args: [] },
      ]),
      classification('Duration'),
    );
    expect(result.type).toBe('manual-review');
  });

  it('passes bare calendar/time getters through unchanged', () => {
    expect(
      luxonAdapter.mapUsageSite(
        chain('first', [{ method: 'year', args: [] }]),
        classification('PlainDate'),
      ),
    ).toEqual({
      type: 'rewrite',
      usageSiteId: 'site-1',
      newText: 'first.year',
      requiresTemporalImport: false,
    });

    expect(
      luxonAdapter.mapUsageSite(
        chain('meeting', [{ method: 'hour', args: [] }]),
        classification('PlainDateTime'),
      ),
    ).toMatchObject({ newText: 'meeting.hour' });
  });

  it('flags Interval for manual review — no direct Temporal equivalent', () => {
    const result = luxonAdapter.mapUsageSite(
      chain('Interval', [{ method: 'fromDateTimes', args: ['a', 'b'] }]),
      classification('Instant'),
    );
    expect(result.type).toBe('manual-review');
  });

  it('translates .toFormat(...) with safelisted numeric tokens on a confidently-classified site', () => {
    const result = luxonAdapter.mapUsageSite(
      chain('DateTime', [
        { method: 'now', args: [] },
        { method: 'toFormat', args: ["'yyyy-MM-dd'"] },
      ]),
      classification('PlainDate'),
    );
    expect(result).toMatchObject({
      type: 'rewrite',
      newText:
        "`${String(Temporal.Now.plainDateISO().year).padStart(4, '0')}-${String(Temporal.Now.plainDateISO().month).padStart(2, '0')}-${String(Temporal.Now.plainDateISO().day).padStart(2, '0')}`",
    });
  });

  it('flags .toFormat(...) with an unsupported token (e.g. locale-dependent month name) for manual review', () => {
    const result = luxonAdapter.mapUsageSite(
      chain('DateTime', [
        { method: 'now', args: [] },
        { method: 'toFormat', args: ["'MMMM yyyy'"] },
      ]),
      classification('PlainDate'),
    );
    expect(result.type).toBe('manual-review');
  });

  it('flags remaining format/serialization methods for manual review — no exact Temporal equivalent', () => {
    const result = luxonAdapter.mapUsageSite(
      chain('DateTime', [
        { method: 'now', args: [] },
        { method: 'toISO', args: [] },
      ]),
      classification('Instant'),
    );
    expect(result.type).toBe('manual-review');
  });

  it('flags an unmapped method for manual review instead of guessing', () => {
    const result = luxonAdapter.mapUsageSite(
      chain('dt', [{ method: 'someUnmappedMethod', args: [] }]),
      classification('PlainDate'),
    );
    expect(result.type).toBe('manual-review');
  });

  it('refuses to map an AMBIGUOUS classification rather than guessing', () => {
    const result = luxonAdapter.mapUsageSite(
      chain('DateTime', [{ method: 'now', args: [] }]),
      classification('AMBIGUOUS'),
    );
    expect(result.type).toBe('manual-review');
  });

  it(
    'flags .valueOf()/.toString()/.constructor() for manual review instead of splicing in ' +
      'the inherited Object.prototype function itself — METHOD_MAP is a plain object literal ' +
      "and inherits Object.prototype, so a bare `table['valueOf']` silently returns " +
      '`Object.prototype.valueOf` instead of `undefined` (found by running the real published ' +
      "package against a real open-source repo's code)",
    () => {
      for (const method of ['valueOf', 'toString', 'constructor', 'hasOwnProperty']) {
        const result = luxonAdapter.mapUsageSite(
          chain('DateTime', [
            { method: 'fromISO', args: ["'2024-01-01'"] },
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

  describe('Milestone 15: additional DateTime constructors', () => {
    it('maps DateTime.local() (zero args) exactly like DateTime.now()', () => {
      expect(
        luxonAdapter.mapUsageSite(
          chain('DateTime', [{ method: 'local', args: [] }]),
          classification('Instant'),
        ),
      ).toMatchObject({ newText: 'Temporal.Now.instant()' });
    });

    it('flags DateTime.local(year, month, ...) (positional args) for manual review', () => {
      const result = luxonAdapter.mapUsageSite(
        chain('DateTime', [{ method: 'local', args: ['2023', '1', '16'] }]),
        classification('PlainDate'),
      );
      expect(result.type).toBe('manual-review');
    });

    it('maps fromJSDate/fromMillis as instant-preserving: Instant needs no zone', () => {
      expect(
        luxonAdapter.mapUsageSite(
          chain('DateTime', [{ method: 'fromJSDate', args: ['jsDate'] }]),
          classification('Instant'),
        ),
      ).toMatchObject({ newText: 'Temporal.Instant.fromEpochMilliseconds(jsDate.getTime())' });

      expect(
        luxonAdapter.mapUsageSite(
          chain('DateTime', [{ method: 'fromMillis', args: ['ms'] }]),
          classification('Instant'),
        ),
      ).toMatchObject({ newText: 'Temporal.Instant.fromEpochMilliseconds(ms)' });
    });

    it('maps fromJSDate/fromMillis classified ZonedDateTime only with an explicit { zone } option', () => {
      expect(
        luxonAdapter.mapUsageSite(
          chain('DateTime', [
            { method: 'fromJSDate', args: ['jsDate', "{ zone: 'America/New_York' }"] },
          ]),
          classification('ZonedDateTime'),
        ),
      ).toMatchObject({
        newText:
          "Temporal.Instant.fromEpochMilliseconds(jsDate.getTime()).toZonedDateTimeISO('America/New_York')",
      });

      const noZone = luxonAdapter.mapUsageSite(
        chain('DateTime', [{ method: 'fromMillis', args: ['ms'] }]),
        classification('ZonedDateTime'),
      );
      expect(noZone.type).toBe('manual-review');
    });

    it('maps fromHTTP/fromRFC2822 via new Date(...).getTime() — instant-preserving, same as fromJSDate', () => {
      expect(
        luxonAdapter.mapUsageSite(
          chain('DateTime', [{ method: 'fromHTTP', args: ['httpStr'] }]),
          classification('Instant'),
        ),
      ).toMatchObject({
        newText: 'Temporal.Instant.fromEpochMilliseconds(new Date(httpStr).getTime())',
      });

      expect(
        luxonAdapter.mapUsageSite(
          chain('DateTime', [{ method: 'fromRFC2822', args: ['rfcStr', "{ zone: 'utc' }"] }]),
          classification('ZonedDateTime'),
        ),
      ).toMatchObject({
        newText:
          "Temporal.Instant.fromEpochMilliseconds(new Date(rfcStr).getTime()).toZonedDateTimeISO('utc')",
      });
    });

    it('maps fromSQL as wall-clock-reinterpreting (toZonedDateTime, not toZonedDateTimeISO)', () => {
      expect(
        luxonAdapter.mapUsageSite(
          chain('DateTime', [{ method: 'fromSQL', args: ['sqlStr'] }]),
          classification('PlainDateTime'),
        ),
      ).toMatchObject({ newText: 'Temporal.PlainDateTime.from(sqlStr)' });

      expect(
        luxonAdapter.mapUsageSite(
          chain('DateTime', [{ method: 'fromSQL', args: ['sqlDateStr'] }]),
          classification('PlainDate'),
        ),
      ).toMatchObject({ newText: 'Temporal.PlainDate.from(sqlDateStr)' });

      expect(
        luxonAdapter.mapUsageSite(
          chain('DateTime', [{ method: 'fromSQL', args: ['sqlStr', "{ zone: 'utc' }"] }]),
          classification('ZonedDateTime'),
        ),
      ).toMatchObject({
        newText: "Temporal.PlainDateTime.from(sqlStr).toZonedDateTime('utc')",
      });

      const noZone = luxonAdapter.mapUsageSite(
        chain('DateTime', [{ method: 'fromSQL', args: ['sqlStr'] }]),
        classification('ZonedDateTime'),
      );
      expect(noZone.type).toBe('manual-review');
    });
  });
});
