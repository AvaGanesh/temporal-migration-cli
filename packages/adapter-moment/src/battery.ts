/**
 * Milestone 7 battery: edge-case seeds for the moment adapter's mapping
 * table. Real `moment` + `temporal-polyfill` behavior backing the expected
 * outcomes below was confirmed by hand before writing these cases (see
 * index.ts's header comment for what was probed and why).
 *
 * Scoped to PlainDate/PlainDateTime seeds throughout: ZonedDateTime cases
 * (`.utc()`) would entangle with the already-documented, already-proven
 * (by adapter-dayjs's own battery) `Temporal.ZonedDateTime.from` bracketed
 * -zone gap — not this milestone's concern to re-prove, and re-testing it
 * here would make a moment-specific regression harder to read. `.utc()`'s
 * own translation shape is covered by a direct unit test instead.
 *
 * Every mutating-method case below sets `resultUsage: 'reassigned-same-name'`
 * on its chain literal — the one shape this adapter actually translates;
 * the 'discarded'/'other' manual-review paths are exercised by index.test.ts
 * directly, since runValidationBattery only ever executes successful
 * rewrites, never manual-review outcomes.
 */
import moment from 'moment';
import { getTemporalValidationGlobal } from '@temporal-migrate/core';
import type {
  Classification,
  ParsedCallChain,
  TemporalType,
  ValidationCase,
  ValidationGlobals,
} from '@temporal-migrate/core';

export function getMomentValidationGlobals(): ValidationGlobals {
  return { old: { moment }, new: getTemporalValidationGlobal() };
}

function cls(guess: TemporalType): Classification {
  return { usageSiteId: 'battery', guess, confidence: 'high', reason: 'battery' };
}

function passthroughChain(newTexts: string[]): ParsedCallChain {
  return { usageSiteId: 'battery', rootText: newTexts[0]!, links: [] };
}

function passthroughOld(oldTexts: string[]): string {
  return oldTexts[0]!;
}

/** Every case below has a single moment(seed) origin; this is their shared shape. */
function momentOrigin(guess: TemporalType) {
  return {
    classification: cls(guess),
    buildChain: (seed: string): ParsedCallChain => ({
      usageSiteId: 'battery',
      rootText: 'moment',
      links: [{ method: '', args: [seed] }],
    }),
    buildOldExpression: (seed: string) => `moment(${seed})`,
  };
}

/** A single moment(seed).<method>(...args) origin, with resultUsage forced safe (mutating methods). */
function mutatingOrigin(guess: TemporalType, method: string, args: string[], oldSuffix: string) {
  return {
    classification: cls(guess),
    buildChain: (seed: string): ParsedCallChain => ({
      usageSiteId: 'battery',
      rootText: 'moment',
      links: [
        { method: '', args: [seed] },
        { method, args },
      ],
      resultUsage: 'reassigned-same-name' as const,
    }),
    buildOldExpression: (seed: string) => `moment(${seed})${oldSuffix}`,
  };
}

export function buildMomentValidationCases(): ValidationCase[] {
  return [
    {
      id: 'moment-parse-plainDate',
      description: 'moment(seed) classified PlainDate',
      origins: [momentOrigin('PlainDate')],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: ".format('YYYY-MM-DD')", new: '.toString()' },
      seedCases: [
        { description: 'leap day', seeds: ["'2024-02-29'"] },
        { description: 'year boundary', seeds: ["'2023-12-31'"] },
      ],
    },
    {
      id: 'moment-month-accessor',
      description: '.month() (zero-indexed) classified PlainDate',
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'moment',
            links: [
              { method: '', args: [seed] },
              { method: 'month', args: [] },
            ],
          }),
          buildOldExpression: (seed) => `moment(${seed}).month()`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: '', new: '' },
      seedCases: [
        { description: 'January (zero)', seeds: ["'2024-01-15'"] },
        { description: 'December (eleven)', seeds: ["'2024-12-15'"] },
      ],
    },
    {
      id: 'moment-day-weekday',
      description: '.day() (weekday, 0=Sun..6=Sat) classified PlainDate',
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'moment',
            links: [
              { method: '', args: [seed] },
              { method: 'day', args: [] },
            ],
          }),
          buildOldExpression: (seed) => `moment(${seed}).day()`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: '', new: '' },
      seedCases: [
        { description: 'Sunday', seeds: ["'2024-03-03'"] },
        { description: 'Monday', seeds: ["'2024-03-04'"] },
        { description: 'Saturday', seeds: ["'2024-03-09'"] },
      ],
    },
    {
      id: 'moment-date-of-month',
      description: '.date() (day of month) classified PlainDate',
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'moment',
            links: [
              { method: '', args: [seed] },
              { method: 'date', args: [] },
            ],
          }),
          buildOldExpression: (seed) => `moment(${seed}).date()`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: '', new: '' },
      seedCases: [{ description: 'mid-month', seeds: ["'2024-03-15'"] }],
    },
    {
      id: 'moment-add-month-clamping',
      description:
        ".add(1,'month') (reassigned to same name) classified PlainDate — end-of-month clamping",
      origins: [mutatingOrigin('PlainDate', 'add', ['1', "'month'"], ".add(1, 'month')")],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: ".format('YYYY-MM-DD')", new: '.toString()' },
      seedCases: [{ description: 'Jan 31 + 1 month', seeds: ["'2024-01-31'"] }],
    },
    {
      id: 'moment-add-unit-shorthand',
      description: ".add(1,'w') (reassigned to same name) classified PlainDate",
      origins: [mutatingOrigin('PlainDate', 'add', ['1', "'w'"], ".add(1, 'w')")],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: ".format('YYYY-MM-DD')", new: '.toString()' },
      seedCases: [{ description: 'one week forward', seeds: ["'2024-01-01'"] }],
    },
    {
      id: 'moment-subtract-days',
      description: ".subtract(3,'days') (reassigned to same name) classified PlainDate",
      origins: [mutatingOrigin('PlainDate', 'subtract', ['3', "'days'"], ".subtract(3, 'days')")],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: ".format('YYYY-MM-DD')", new: '.toString()' },
      seedCases: [{ description: 'crosses a month boundary backward', seeds: ["'2024-01-01'"] }],
    },
    {
      // Milestone 17: moment(x).diff(y) classified Duration no longer
      // declines outright at the root-dispatch stage (Duration has no
      // Temporal "from" constructor of its own, but .diff(...) is
      // fundamentally epoch-based, so the root is anchored as an Instant
      // instead). Previously, this battery tested a shape — two
      // INDEPENDENTLY-origin-rewritten PlainDate operands, combined into
      // one chain with a calendar unit — that confirmed the underlying
      // `.since().total({unit, relativeTo})` math works when `other` is
      // itself already a calendar type, but that combined shape can never
      // actually arise from real source scanning (a real .diff(...)
      // argument is always raw, unrewritten source text — see
      // resolveDiffOperand's own comment). Replaced with the shape that IS
      // real: an inline `moment(seed)` operand, resolved the same way the
      // chain's own root is — truncation-sensitive in both directions,
      // using an exact-time unit (the only kind this tool now attempts).
      id: 'moment-diff-instant-anchored-inline-operand',
      description:
        "moment(seed).diff(moment('...'), 'seconds') classified Duration — Instant-anchored " +
        'root construction plus inline moment(...) operand resolution, truncation-sensitive',
      origins: [
        {
          classification: cls('Duration'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'moment',
            links: [
              { method: '', args: [seed] },
              { method: 'diff', args: ["moment('2024-01-01T00:00:10.000Z')", "'seconds'"] },
            ],
          }),
          buildOldExpression: (seed) =>
            `moment(${seed}).diff(moment('2024-01-01T00:00:10.000Z'), 'seconds')`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('Duration'),
      combineOld: passthroughOld,
      observe: { old: '', new: '' },
      seedCases: [
        {
          description: 'non-whole-second span, forward (positive)',
          seeds: ["'2024-01-01T00:00:15.500Z'"],
        },
        {
          description: 'non-whole-second span, reversed (negative)',
          seeds: ["'2024-01-01T00:00:04.500Z'"],
        },
      ],
    },
    {
      // Milestone 17: .diff(...) with no unit argument defaults to
      // milliseconds (unchanged from before) — now also exercising the
      // Instant-anchored root plus an inline moment(...) operand (one of
      // the recognized forms resolveDiffOperand resolves without any
      // cross-site lookup; see also index.test.ts's direct coverage of
      // the bare `Date.now()`/`new Date()` literal forms, which aren't
      // battery-testable here since they aren't deterministic seeds).
      id: 'moment-diff-default-unit',
      description:
        'moment(seed).diff(moment(...)) with no unit argument classified Duration ' +
        '(defaults to milliseconds)',
      origins: [
        {
          classification: cls('Duration'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'moment',
            links: [
              { method: '', args: [seed] },
              { method: 'diff', args: ["moment('2024-01-01T00:00:00.900Z')"] },
            ],
          }),
          buildOldExpression: (seed) => `moment(${seed}).diff(moment('2024-01-01T00:00:00.900Z'))`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('Duration'),
      combineOld: passthroughOld,
      observe: { old: '', new: '' },
      seedCases: [{ description: 'sub-second span', seeds: ["'2024-01-01T00:00:00.100Z'"] }],
    },
    {
      id: 'moment-format-tokens',
      description: ".format('YYYY-MM-DD HH:mm:ss') classified PlainDateTime",
      origins: [
        {
          classification: cls('PlainDateTime'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'moment',
            links: [
              { method: '', args: [seed] },
              { method: 'format', args: ["'YYYY-MM-DD HH:mm:ss'"] },
            ],
          }),
          buildOldExpression: (seed) => `moment(${seed}).format('YYYY-MM-DD HH:mm:ss')`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDateTime'),
      combineOld: passthroughOld,
      observe: { old: '', new: '' },
      seedCases: [
        { description: 'midnight, all-zero time fields', seeds: ["'2024-01-01T00:00:00.000'"] },
        { description: 'single-digit time components', seeds: ["'2024-03-05T09:07:03.045'"] },
      ],
    },
    {
      id: 'moment-isBefore',
      description:
        'end.isBefore(start) classified PlainDate (two-origin, via Temporal.PlainDate.compare)',
      origins: [momentOrigin('PlainDate'), momentOrigin('PlainDate')],
      buildCombinedChain: (newTexts) => ({
        usageSiteId: 'battery',
        rootText: newTexts[1]!,
        links: [{ method: 'isBefore', args: [newTexts[0]!] }],
      }),
      classification: cls('PlainDate'),
      combineOld: (oldTexts) => `${oldTexts[1]}.isBefore(${oldTexts[0]})`,
      observe: { old: '', new: '' },
      seedCases: [
        { description: 'earlier is before later', seeds: ["'2024-01-01'", "'2024-06-15'"] },
        { description: 'later is not before earlier', seeds: ["'2024-06-15'", "'2024-01-01'"] },
      ],
    },
    {
      id: 'moment-isAfter',
      description:
        'end.isAfter(start) classified PlainDate (two-origin, via Temporal.PlainDate.compare)',
      origins: [momentOrigin('PlainDate'), momentOrigin('PlainDate')],
      buildCombinedChain: (newTexts) => ({
        usageSiteId: 'battery',
        rootText: newTexts[1]!,
        links: [{ method: 'isAfter', args: [newTexts[0]!] }],
      }),
      classification: cls('PlainDate'),
      combineOld: (oldTexts) => `${oldTexts[1]}.isAfter(${oldTexts[0]})`,
      observe: { old: '', new: '' },
      seedCases: [
        { description: 'later is after earlier', seeds: ["'2024-06-15'", "'2024-01-01'"] },
      ],
    },
    {
      id: 'moment-isSame',
      description:
        'end.isSame(start) classified PlainDate (two-origin, via Temporal.PlainDate.compare)',
      origins: [momentOrigin('PlainDate'), momentOrigin('PlainDate')],
      buildCombinedChain: (newTexts) => ({
        usageSiteId: 'battery',
        rootText: newTexts[1]!,
        links: [{ method: 'isSame', args: [newTexts[0]!] }],
      }),
      classification: cls('PlainDate'),
      combineOld: (oldTexts) => `${oldTexts[1]}.isSame(${oldTexts[0]})`,
      observe: { old: '', new: '' },
      seedCases: [
        { description: 'same date', seeds: ["'2024-06-15'", "'2024-06-15'"] },
        { description: 'different dates', seeds: ["'2024-06-15'", "'2024-06-16'"] },
      ],
    },
    {
      id: 'moment-set-single-field',
      description: ".set('year', 2025) (reassigned to same name) classified PlainDate",
      origins: [mutatingOrigin('PlainDate', 'set', ["'year'", '2025'], ".set('year', 2025)")],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: ".format('YYYY-MM-DD')", new: '.toString()' },
      seedCases: [{ description: 'change year only', seeds: ["'2024-03-05'"] }],
    },
    {
      id: 'moment-year-setter',
      description: '.year(2025) overloaded setter (reassigned to same name) classified PlainDate',
      origins: [mutatingOrigin('PlainDate', 'year', ['2025'], '.year(2025)')],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: ".format('YYYY-MM-DD')", new: '.toString()' },
      seedCases: [{ description: 'change year via setter overload', seeds: ["'2024-03-05'"] }],
    },
    {
      id: 'moment-month-setter',
      description:
        '.month(5) overloaded setter (zero-indexed, reassigned to same name) classified PlainDate',
      origins: [mutatingOrigin('PlainDate', 'month', ['5'], '.month(5)')],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: ".format('YYYY-MM-DD')", new: '.toString()' },
      seedCases: [{ description: 'set zero-indexed month 5 (June)', seeds: ["'2024-03-05'"] }],
    },
    {
      id: 'moment-startOf-month',
      description: ".startOf('month') (reassigned to same name) classified PlainDate",
      origins: [mutatingOrigin('PlainDate', 'startOf', ["'month'"], ".startOf('month')")],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: ".format('YYYY-MM-DD')", new: '.toString()' },
      seedCases: [{ description: 'mid-month date', seeds: ["'2024-03-15'"] }],
    },
    {
      id: 'moment-startOf-day',
      description:
        ".startOf('day') (reassigned to same name) classified PlainDateTime — zeroes time fields",
      origins: [mutatingOrigin('PlainDateTime', 'startOf', ["'day'"], ".startOf('day')")],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDateTime'),
      combineOld: passthroughOld,
      observe: { old: ".format('YYYY-MM-DD[T]HH:mm:ss')", new: '.toString()' },
      seedCases: [{ description: 'non-midnight time', seeds: ["'2024-03-15T09:07:03.045'"] }],
    },
    {
      id: 'moment-clone-noop',
      description: '.clone() (no-op, dropped) classified PlainDate',
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'moment',
            links: [
              { method: '', args: [seed] },
              { method: 'clone', args: [] },
            ],
          }),
          buildOldExpression: (seed) => `moment(${seed}).clone()`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: ".format('YYYY-MM-DD')", new: '.toString()' },
      seedCases: [{ description: 'clone leaves the value unchanged', seeds: ["'2024-03-15'"] }],
    },
  ];
}
