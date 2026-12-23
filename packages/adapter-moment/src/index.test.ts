import { describe, expect, it } from 'vitest';
import type { Classification, ParsedCallChain, ResultUsage } from '@temporal-migrate/core';
import { momentAdapter } from './index.js';

function chain(
  rootText: string,
  links: ParsedCallChain['links'] = [],
  resultUsage?: ResultUsage,
): ParsedCallChain {
  return { usageSiteId: 'site-1', rootText, links, resultUsage };
}

function classification(guess: Classification['guess']): Classification {
  return { usageSiteId: 'site-1', guess, confidence: 'high', reason: 'test' };
}

describe('momentAdapter.mapUsageSite', () => {
  it('maps bare moment() (the "now" shape) per classification', () => {
    expect(
      momentAdapter.mapUsageSite(
        chain('moment', [{ method: '', args: [] }]),
        classification('Instant'),
      ),
    ).toEqual({
      type: 'rewrite',
      usageSiteId: 'site-1',
      newText: 'Temporal.Now.instant()',
      requiresTemporalImport: true,
    });
  });

  it('maps moment(iso) (the "parse" shape, one arg) per classification', () => {
    expect(
      momentAdapter.mapUsageSite(
        chain('moment', [{ method: '', args: ['iso'] }]),
        classification('PlainDateTime'),
      ),
    ).toEqual({
      type: 'rewrite',
      usageSiteId: 'site-1',
      newText: 'Temporal.PlainDateTime.from(iso)',
      requiresTemporalImport: true,
    });
  });

  describe('mutation-safety gating', () => {
    it('translates a mutating call reassigned to the same name', () => {
      const result = momentAdapter.mapUsageSite(
        chain('dt', [{ method: 'add', args: ['1', "'day'"] }], 'reassigned-same-name'),
        classification('PlainDate'),
      );
      expect(result).toEqual({
        type: 'rewrite',
        usageSiteId: 'site-1',
        newText: 'dt.add({ days: 1 })',
        requiresTemporalImport: false,
      });
    });

    it('flags a mutating call whose result is discarded as a bare statement', () => {
      const result = momentAdapter.mapUsageSite(
        chain('dt', [{ method: 'add', args: ['1', "'day'"] }], 'discarded'),
        classification('PlainDate'),
      );
      expect(result.type).toBe('manual-review');
      expect((result as { reason: string }).reason).toContain('discarded');
    });

    it("flags a mutating call assigned elsewhere ('other') — the aliasing-risk case", () => {
      const result = momentAdapter.mapUsageSite(
        chain('dt', [{ method: 'add', args: ['1', "'day'"] }], 'other'),
        classification('PlainDate'),
      );
      expect(result.type).toBe('manual-review');
    });

    it('treats a missing resultUsage (undefined) as unsafe, the same as "other"', () => {
      const result = momentAdapter.mapUsageSite(
        chain('dt', [{ method: 'add', args: ['1', "'day'"] }]),
        classification('PlainDate'),
      );
      expect(result.type).toBe('manual-review');
    });

    it('gates .set/.startOf/.utc the same way as .add/.subtract', () => {
      for (const [method, args] of [
        ['set', ["'year'", '2025']],
        ['startOf', ["'month'"]],
        ['utc', []],
      ] as const) {
        const discarded = momentAdapter.mapUsageSite(
          chain('dt', [{ method, args }], 'discarded'),
          classification('ZonedDateTime'),
        );
        expect(discarded.type, `expected .${method}(...) discarded to be manual-review`).toBe(
          'manual-review',
        );
      }
    });
  });

  it('does not gate non-mutating reads at all, regardless of resultUsage', () => {
    const discarded = momentAdapter.mapUsageSite(
      chain('dt', [{ method: 'year', args: [] }], 'discarded'),
      classification('PlainDate'),
    );
    expect(discarded).toMatchObject({ type: 'rewrite', newText: 'dt.year' });
  });

  it('renames .year()/.hour()/.minute()/.second()/.millisecond() getters to bare Temporal properties', () => {
    expect(
      momentAdapter.mapUsageSite(
        chain('d', [{ method: 'year', args: [] }]),
        classification('PlainDate'),
      ),
    ).toMatchObject({ newText: 'd.year' });
    expect(
      momentAdapter.mapUsageSite(
        chain('d', [{ method: 'hour', args: [] }]),
        classification('PlainDateTime'),
      ),
    ).toMatchObject({ newText: 'd.hour' });
  });

  it('translates .date() (day of month) to .day, and .day() (weekday) to (d.dayOfWeek % 7)', () => {
    expect(
      momentAdapter.mapUsageSite(
        chain('d', [{ method: 'date', args: [] }]),
        classification('PlainDate'),
      ),
    ).toMatchObject({ newText: 'd.day' });
    expect(
      momentAdapter.mapUsageSite(
        chain('d', [{ method: 'day', args: [] }]),
        classification('PlainDate'),
      ),
    ).toMatchObject({ newText: '(d.dayOfWeek % 7)' });
  });

  it('translates .month() (zero-indexed accessor) to (d.month - 1)', () => {
    const result = momentAdapter.mapUsageSite(
      chain('d', [{ method: 'month', args: [] }]),
      classification('PlainDate'),
    );
    expect(result).toMatchObject({ newText: '(d.month - 1)' });
  });

  describe('setter-overloaded field methods (1 arg — mutating)', () => {
    it('translates .year(n) via .with({ year: n }) when safe', () => {
      const result = momentAdapter.mapUsageSite(
        chain('d', [{ method: 'year', args: ['2025'] }], 'reassigned-same-name'),
        classification('PlainDate'),
      );
      expect(result).toMatchObject({ newText: 'd.with({ year: 2025 })' });
    });

    it('translates .month(n) with the +1 index adjustment when safe', () => {
      const result = momentAdapter.mapUsageSite(
        chain('d', [{ method: 'month', args: ['5'] }], 'reassigned-same-name'),
        classification('PlainDate'),
      );
      expect(result).toMatchObject({ newText: 'd.with({ month: 5 + 1 })' });
    });

    it('translates .date(n) via .with({ day: n }) (key rename) when safe', () => {
      const result = momentAdapter.mapUsageSite(
        chain('d', [{ method: 'date', args: ['15'] }], 'reassigned-same-name'),
        classification('PlainDate'),
      );
      expect(result).toMatchObject({ newText: 'd.with({ day: 15 })' });
    });

    it('flags .day(n) (sets the weekday) for manual review regardless of resultUsage', () => {
      const result = momentAdapter.mapUsageSite(
        chain('d', [{ method: 'day', args: ['3'] }], 'reassigned-same-name'),
        classification('PlainDate'),
      );
      expect(result.type).toBe('manual-review');
    });
  });

  it('translates .set(unit, value) single-field form when safe, and flags the object-literal form', () => {
    const safe = momentAdapter.mapUsageSite(
      chain('d', [{ method: 'set', args: ["'month'", '3'] }], 'reassigned-same-name'),
      classification('PlainDate'),
    );
    expect(safe).toMatchObject({ newText: 'd.with({ month: 3 + 1 })' });

    const objectForm = momentAdapter.mapUsageSite(
      chain('d', [{ method: 'set', args: ['{ year: 2025, month: 3 }'] }], 'reassigned-same-name'),
      classification('PlainDate'),
    );
    expect(objectForm.type).toBe('manual-review');

    const ambiguousUnit = momentAdapter.mapUsageSite(
      chain('d', [{ method: 'set', args: ["'day'", '3'] }], 'reassigned-same-name'),
      classification('PlainDate'),
    );
    expect(ambiguousUnit.type).toBe('manual-review');
  });

  describe('.startOf(...)', () => {
    it("translates .startOf('month') via .with({ day: 1 }) when safe", () => {
      const result = momentAdapter.mapUsageSite(
        chain('d', [{ method: 'startOf', args: ["'month'"] }], 'reassigned-same-name'),
        classification('PlainDate'),
      );
      expect(result).toMatchObject({ newText: 'd.with({ day: 1 })' });
    });

    it("translates .startOf('day') on a PlainDateTime by zeroing time fields", () => {
      const result = momentAdapter.mapUsageSite(
        chain('d', [{ method: 'startOf', args: ["'day'"] }], 'reassigned-same-name'),
        classification('PlainDateTime'),
      );
      expect(result).toMatchObject({
        newText: 'd.with({ hour: 0, minute: 0, second: 0, millisecond: 0 })',
      });
    });

    it("flags .startOf('day') on a PlainDate (no time fields to zero)", () => {
      const result = momentAdapter.mapUsageSite(
        chain('d', [{ method: 'startOf', args: ["'day'"] }], 'reassigned-same-name'),
        classification('PlainDate'),
      );
      expect(result.type).toBe('manual-review');
    });

    it("flags an unsupported .startOf(...) unit (e.g. 'week')", () => {
      const result = momentAdapter.mapUsageSite(
        chain('d', [{ method: 'startOf', args: ["'week'"] }], 'reassigned-same-name'),
        classification('PlainDate'),
      );
      expect(result.type).toBe('manual-review');
    });

    it('never translates .endOf(...) — not implemented', () => {
      const result = momentAdapter.mapUsageSite(
        chain('d', [{ method: 'endOf', args: ["'month'"] }], 'reassigned-same-name'),
        classification('PlainDate'),
      );
      expect(result.type).toBe('manual-review');
    });
  });

  it("translates .utc() via .withTimeZone('UTC') when safe", () => {
    const result = momentAdapter.mapUsageSite(
      chain('d', [{ method: 'utc', args: [] }], 'reassigned-same-name'),
      classification('ZonedDateTime'),
    );
    expect(result).toMatchObject({ newText: "d.withTimeZone('UTC')" });
  });

  it('never translates .local() — not implemented', () => {
    const result = momentAdapter.mapUsageSite(
      chain('d', [{ method: 'local', args: [] }], 'reassigned-same-name'),
      classification('ZonedDateTime'),
    );
    expect(result.type).toBe('manual-review');
  });

  it('drops .clone() entirely — Temporal values are already immutable', () => {
    const result = momentAdapter.mapUsageSite(
      chain('d', [
        { method: 'clone', args: [] },
        { method: 'year', args: [] },
      ]),
      classification('PlainDate'),
    );
    expect(result).toMatchObject({ newText: 'd.year' });
  });

  describe('.isBefore/.isAfter/.isSame', () => {
    it('translates .isBefore(other) via Temporal.<Type>.compare(...) < 0', () => {
      const result = momentAdapter.mapUsageSite(
        chain('a', [{ method: 'isBefore', args: ['b'] }]),
        classification('PlainDate'),
      );
      expect(result).toMatchObject({ newText: '(Temporal.PlainDate.compare(a, b) < 0)' });
    });

    it('translates .isAfter(other) via Temporal.<Type>.compare(...) > 0', () => {
      const result = momentAdapter.mapUsageSite(
        chain('a', [{ method: 'isAfter', args: ['b'] }]),
        classification('Instant'),
      );
      expect(result).toMatchObject({ newText: '(Temporal.Instant.compare(a, b) > 0)' });
    });

    it('translates .isSame(other) (1-arg form) via Temporal.<Type>.compare(...) === 0', () => {
      const result = momentAdapter.mapUsageSite(
        chain('a', [{ method: 'isSame', args: ['b'] }]),
        classification('PlainDateTime'),
      );
      expect(result).toMatchObject({ newText: '(Temporal.PlainDateTime.compare(a, b) === 0)' });
    });

    it('flags .isSame(other, unit) — the granularity form has different semantics than equality', () => {
      const result = momentAdapter.mapUsageSite(
        chain('a', [{ method: 'isSame', args: ['b', "'day'"] }]),
        classification('PlainDate'),
      );
      expect(result.type).toBe('manual-review');
    });
  });

  it('flags an unmapped method for manual review instead of guessing', () => {
    const result = momentAdapter.mapUsageSite(
      chain('d', [{ method: 'someUnmappedMethod', args: [] }]),
      classification('PlainDate'),
    );
    expect(result.type).toBe('manual-review');
  });

  it('refuses to map an AMBIGUOUS classification rather than guessing', () => {
    const result = momentAdapter.mapUsageSite(
      chain('moment', [{ method: '', args: [] }]),
      classification('AMBIGUOUS'),
    );
    expect(result.type).toBe('manual-review');
  });

  it(
    'flags .valueOf()/.toString()/.constructor() for manual review instead of splicing in ' +
      'the inherited Object.prototype function itself — FIELD_GETTER_RENAME is a plain ' +
      "object literal and inherits Object.prototype, so a bare `table['valueOf']` silently " +
      'returns `Object.prototype.valueOf` instead of `undefined` (found by running the real ' +
      "published package against a real open-source repo's code)",
    () => {
      for (const method of ['valueOf', 'toString', 'constructor', 'hasOwnProperty']) {
        const result = momentAdapter.mapUsageSite(
          chain('moment', [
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

  describe('Milestone 17: .diff(...) -> Duration anchoring', () => {
    it(
      'anchors moment(x).diff(...) as an Instant root rather than declining outright — ' +
        '.diff(...) is fundamentally epoch-based (confirmed: moment(x).diff(y) depends only ' +
        "on each side's underlying instant, never timezone/display mode), so the Duration " +
        'guess alone no longer blocks root construction',
      () => {
        const result = momentAdapter.mapUsageSite(
          chain('moment', [
            { method: '', args: ['lastPing.value'] },
            { method: 'diff', args: ['Date.now()'] },
          ]),
          classification('Duration'),
        );
        expect(result).toEqual({
          type: 'rewrite',
          usageSiteId: 'site-1',
          newText:
            "Math.trunc(Temporal.Instant.from(lastPing.value).since(Temporal.Now.instant()).total({ unit: 'milliseconds' }))",
          requiresTemporalImport: true,
        });
      },
    );

    it('maps bare moment().diff(...) through the NOW_CONSTRUCTOR root path', () => {
      const result = momentAdapter.mapUsageSite(
        chain('moment', [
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

    it('resolves an inline moment(...) argument the same way the chain root is constructed', () => {
      const result = momentAdapter.mapUsageSite(
        chain('end', [{ method: 'diff', args: ['moment(start)', "'hour'", 'true'] }]),
        classification('Duration'),
      );
      expect(result).toMatchObject({
        newText: "end.since(Temporal.Instant.from(start)).total({ unit: 'hours' })",
      });
    });

    it('resolves a bare moment() argument to "now", same as Date.now()/new Date()', () => {
      const result = momentAdapter.mapUsageSite(
        chain('end', [{ method: 'diff', args: ['moment()', "'minute'"] }]),
        classification('Duration'),
      );
      expect(result).toMatchObject({
        newText: "Math.trunc(end.since(Temporal.Now.instant()).total({ unit: 'minutes' }))",
      });
    });

    it("declines .diff(..., 'day') — a calendar unit needs a real anchor this tool can't safely supply on an Instant basis", () => {
      const result = momentAdapter.mapUsageSite(
        chain('end', [{ method: 'diff', args: ['Date.now()', "'day'"] }]),
        classification('Duration'),
      );
      expect(result.type).toBe('manual-review');
      expect((result as { reason: string }).reason).toContain('calendar anchor');
    });

    it(
      "declines .diff(...) when the argument isn't a recognized literal or inline moment(...) " +
        'call (e.g. a bare identifier, or a nested-call argument like moment(new Date(x))) — ' +
        'no cross-site lookup happens here',
      () => {
        for (const arg of ['start', 'moment(new Date(x))']) {
          const result = momentAdapter.mapUsageSite(
            chain('end', [{ method: 'diff', args: [arg, "'hour'"] }]),
            classification('Duration'),
          );
          expect(result.type, `${arg} should decline`).toBe('manual-review');
          expect((result as { reason: string }).reason).toContain("isn't a recognized literal");
        }
      },
    );
  });
});
