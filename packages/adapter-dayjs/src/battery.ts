/**
 * Milestone 6 battery: edge-case seeds for the dayjs adapter's mapping
 * table. Real `dayjs` + `temporal-polyfill` behavior backing the expected
 * outcomes below was confirmed by hand before writing these cases (see
 * index.ts's header comment for what was probed and why):
 *
 *  - `.month()` zero-indexing, `.day()`'s weekday field (and its exact
 *    `% 7` relationship to Temporal's `.dayOfWeek`), `.date()`'s rename,
 *    `.diff(...)` truncation-toward-zero, and `.add`/`.subtract` unit
 *    normalization all agree with real dayjs across every seed below —
 *    kept as regression anchors, not hand-checked claims.
 *  - FIXED (Milestone 11): `.tz(zone)` used to inherit the
 *    `Temporal.ZonedDateTime.from` bracketed-zone gap (adapter-luxon's
 *    `.setZone` had the same one). Now rewrites through
 *    `Temporal.Instant.from(...).toZonedDateTimeISO(...)` instead, which
 *    only needs an offset — the offset-bearing seed below now agrees with
 *    real dayjs.
 *  - Milestone 15: `.startOf('month'|'day')` agrees exactly with real dayjs
 *    (same `.with({...})` field-zeroing adapter-moment already validated).
 *    `dayjs.tz(seed, zone)` — the STATIC two-argument form, confirmed to have
 *    DIFFERENT (wall-clock-reinterpreting) semantics from the chained form
 *    above — also agrees exactly for an offset-less seed.
 *  - Milestone 16: `.isBefore`/`.isAfter`/`.isSame` agree exactly with real
 *    dayjs (confirmed identical semantics to Moment's, which already had
 *    this mapping).
 */
import dayjs from 'dayjs';
import dayjsTimezone from 'dayjs/plugin/timezone.js';
import dayjsUtc from 'dayjs/plugin/utc.js';
import { getTemporalValidationGlobal } from '@temporal-migrate/core';
import type {
  Classification,
  ParsedCallChain,
  TemporalType,
  ValidationCase,
  ValidationGlobals,
} from '@temporal-migrate/core';

// .tz(...) (exercised by the 'dayjs-tz-zonedDateTime' case below) only
// exists once these two plugins are loaded — bare dayjs has no timezone
// support at all, matching any real codebase that calls .tz(...).
dayjs.extend(dayjsUtc);
dayjs.extend(dayjsTimezone);

export function getDayjsValidationGlobals(): ValidationGlobals {
  return { old: { dayjs }, new: getTemporalValidationGlobal() };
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

/** Every case below has a single dayjs(seed) origin; this is their shared shape. */
function dayjsOrigin(guess: TemporalType) {
  return {
    classification: cls(guess),
    buildChain: (seed: string): ParsedCallChain => ({
      usageSiteId: 'battery',
      rootText: 'dayjs',
      links: [{ method: '', args: [seed] }],
    }),
    buildOldExpression: (seed: string) => `dayjs(${seed})`,
  };
}

export function buildDayjsValidationCases(): ValidationCase[] {
  return [
    {
      id: 'dayjs-parse-plainDate',
      description: 'dayjs(seed) classified PlainDate',
      origins: [dayjsOrigin('PlainDate')],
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
      id: 'dayjs-month-accessor',
      description: '.month() (zero-indexed) classified PlainDate',
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'dayjs',
            links: [
              { method: '', args: [seed] },
              { method: 'month', args: [] },
            ],
          }),
          buildOldExpression: (seed) => `dayjs(${seed}).month()`,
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
      id: 'dayjs-day-weekday',
      description: '.day() (weekday, 0=Sun..6=Sat) classified PlainDate',
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'dayjs',
            links: [
              { method: '', args: [seed] },
              { method: 'day', args: [] },
            ],
          }),
          buildOldExpression: (seed) => `dayjs(${seed}).day()`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: '', new: '' },
      // A full week, including Sunday — the one day where dayjs (0) and
      // Temporal's dayOfWeek (7) numerically differ before the % 7.
      seedCases: [
        { description: 'Sunday', seeds: ["'2024-03-03'"] },
        { description: 'Monday', seeds: ["'2024-03-04'"] },
        { description: 'Tuesday', seeds: ["'2024-03-05'"] },
        { description: 'Saturday', seeds: ["'2024-03-09'"] },
      ],
    },
    {
      id: 'dayjs-date-of-month',
      description: '.date() (day of month) classified PlainDate',
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'dayjs',
            links: [
              { method: '', args: [seed] },
              { method: 'date', args: [] },
            ],
          }),
          buildOldExpression: (seed) => `dayjs(${seed}).date()`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: '', new: '' },
      seedCases: [{ description: 'mid-month', seeds: ["'2024-03-15'"] }],
    },
    {
      id: 'dayjs-add-month-clamping',
      description: ".add(1,'month') classified PlainDate — exercises end-of-month clamping",
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'dayjs',
            links: [
              { method: '', args: [seed] },
              { method: 'add', args: ['1', "'month'"] },
            ],
          }),
          buildOldExpression: (seed) => `dayjs(${seed}).add(1, 'month')`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: ".format('YYYY-MM-DD')", new: '.toString()' },
      seedCases: [{ description: 'Jan 31 + 1 month', seeds: ["'2024-01-31'"] }],
    },
    {
      id: 'dayjs-add-unit-shorthand',
      description: ".add(1,'w') classified PlainDate — single-letter unit shorthand",
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'dayjs',
            links: [
              { method: '', args: [seed] },
              { method: 'add', args: ['1', "'w'"] },
            ],
          }),
          buildOldExpression: (seed) => `dayjs(${seed}).add(1, 'w')`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: ".format('YYYY-MM-DD')", new: '.toString()' },
      seedCases: [{ description: 'one week forward', seeds: ["'2024-01-01'"] }],
    },
    {
      id: 'dayjs-subtract-days',
      description: ".subtract(3,'days') classified PlainDate",
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'dayjs',
            links: [
              { method: '', args: [seed] },
              { method: 'subtract', args: ['3', "'days'"] },
            ],
          }),
          buildOldExpression: (seed) => `dayjs(${seed}).subtract(3, 'days')`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: ".format('YYYY-MM-DD')", new: '.toString()' },
      seedCases: [{ description: 'crosses a month boundary backward', seeds: ["'2024-01-01'"] }],
    },
    {
      // Milestone 17: dayjs(x).diff(y) classified Duration no longer
      // declines outright at the root-dispatch stage (Duration has no
      // Temporal "from" constructor of its own, but .diff(...) is
      // fundamentally epoch-based, so the root is anchored as an Instant
      // instead — same reasoning, confirmed the same way, as
      // adapter-moment's identical fix). Previously, this battery tested a
      // shape — two INDEPENDENTLY-origin-rewritten PlainDate operands,
      // combined into one chain with a calendar unit — that confirmed the
      // underlying `.since().total({unit, relativeTo})` math works when
      // `other` is itself already a calendar type, but that combined shape
      // can never actually arise from real source scanning (a real
      // .diff(...) argument is always raw, unrewritten source text — see
      // resolveDiffOperand's own comment). Replaced with the shape that IS
      // real: an inline `dayjs(seed)` operand, resolved the same way the
      // chain's own root is — truncation-sensitive in both directions,
      // using an exact-time unit (the only kind this tool now attempts).
      id: 'dayjs-diff-instant-anchored-inline-operand',
      description:
        "dayjs(seed).diff(dayjs('...'), 'seconds') classified Duration — Instant-anchored " +
        'root construction plus inline dayjs(...) operand resolution, truncation-sensitive',
      origins: [
        {
          classification: cls('Duration'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'dayjs',
            links: [
              { method: '', args: [seed] },
              { method: 'diff', args: ["dayjs('2024-01-01T00:00:10.000Z')", "'seconds'"] },
            ],
          }),
          buildOldExpression: (seed) =>
            `dayjs(${seed}).diff(dayjs('2024-01-01T00:00:10.000Z'), 'seconds')`,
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
      // Instant-anchored root plus an inline dayjs(...) operand (one of
      // the recognized forms resolveDiffOperand resolves without any
      // cross-site lookup; see also index.test.ts's direct coverage of
      // the bare `Date.now()`/`new Date()` literal forms, which aren't
      // battery-testable here since they aren't deterministic seeds).
      id: 'dayjs-diff-default-unit',
      description:
        'dayjs(seed).diff(dayjs(...)) with no unit argument classified Duration ' +
        '(defaults to milliseconds)',
      origins: [
        {
          classification: cls('Duration'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'dayjs',
            links: [
              { method: '', args: [seed] },
              { method: 'diff', args: ["dayjs('2024-01-01T00:00:00.900Z')"] },
            ],
          }),
          buildOldExpression: (seed) => `dayjs(${seed}).diff(dayjs('2024-01-01T00:00:00.900Z'))`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('Duration'),
      combineOld: passthroughOld,
      observe: { old: '', new: '' },
      seedCases: [{ description: 'sub-second span', seeds: ["'2024-01-01T00:00:00.100Z'"] }],
    },
    {
      id: 'dayjs-format-tokens',
      description: ".format('YYYY-MM-DD HH:mm:ss') classified PlainDateTime",
      origins: [
        {
          classification: cls('PlainDateTime'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'dayjs',
            links: [
              { method: '', args: [seed] },
              { method: 'format', args: ["'YYYY-MM-DD HH:mm:ss'"] },
            ],
          }),
          buildOldExpression: (seed) => `dayjs(${seed}).format('YYYY-MM-DD HH:mm:ss')`,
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
      id: 'dayjs-tz-zonedDateTime',
      description: "dayjs(seed).tz('America/New_York') classified ZonedDateTime",
      origins: [
        {
          classification: cls('ZonedDateTime'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'dayjs',
            links: [
              { method: '', args: [seed] },
              { method: 'tz', args: ["'America/New_York'"] },
            ],
          }),
          buildOldExpression: (seed) => `dayjs(${seed}).tz('America/New_York')`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('ZonedDateTime'),
      combineOld: passthroughOld,
      observe: { old: '.valueOf()', new: '.epochMilliseconds' },
      seedCases: [
        { description: 'offset-bearing control case', seeds: ["'2024-06-15T10:00:00+02:00'"] },
      ],
    },
    {
      id: 'dayjs-startOf-month',
      description: "dayjs(seed).startOf('month') classified PlainDate",
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'dayjs',
            links: [
              { method: '', args: [seed] },
              { method: 'startOf', args: ["'month'"] },
            ],
          }),
          buildOldExpression: (seed) => `dayjs(${seed}).startOf('month')`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: ".format('YYYY-MM-DD')", new: '.toString()' },
      seedCases: [{ description: 'mid-month date', seeds: ["'2024-06-15'"] }],
    },
    {
      id: 'dayjs-startOf-day',
      description: "dayjs(seed).startOf('day') classified PlainDateTime — zeroes time fields",
      origins: [
        {
          classification: cls('PlainDateTime'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'dayjs',
            links: [
              { method: '', args: [seed] },
              { method: 'startOf', args: ["'day'"] },
            ],
          }),
          buildOldExpression: (seed) => `dayjs(${seed}).startOf('day')`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDateTime'),
      combineOld: passthroughOld,
      observe: { old: ".format('YYYY-MM-DDTHH:mm:ss')", new: '.toString()' },
      seedCases: [{ description: 'a non-midnight time', seeds: ["'2024-06-15T14:37:52'"] }],
    },
    {
      id: 'dayjs-tz-static-zonedDateTime',
      description:
        "dayjs.tz(seed, 'America/New_York') (the static two-argument form) classified ZonedDateTime — confirmed wall-clock-reinterpreting, unlike the chained form above",
      origins: [
        {
          classification: cls('ZonedDateTime'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'dayjs',
            links: [{ method: 'tz', args: [seed, "'America/New_York'"] }],
          }),
          buildOldExpression: (seed) => `dayjs.tz(${seed}, 'America/New_York')`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('ZonedDateTime'),
      combineOld: passthroughOld,
      observe: { old: '.valueOf()', new: '.epochMilliseconds' },
      seedCases: [
        { description: 'an offset-less wall-clock string', seeds: ["'2024-06-15T10:00:00'"] },
      ],
    },
    {
      id: 'dayjs-isBefore',
      description:
        "end.isBefore(start) classified PlainDate (two-origin, via Temporal.PlainDate.compare) — confirmed identical semantics to Moment's, which already had this mapping",
      origins: [dayjsOrigin('PlainDate'), dayjsOrigin('PlainDate')],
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
      id: 'dayjs-isAfter',
      description:
        'end.isAfter(start) classified PlainDate (two-origin, via Temporal.PlainDate.compare)',
      origins: [dayjsOrigin('PlainDate'), dayjsOrigin('PlainDate')],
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
      id: 'dayjs-isSame',
      description:
        'end.isSame(start) classified PlainDate (two-origin, via Temporal.PlainDate.compare)',
      origins: [dayjsOrigin('PlainDate'), dayjsOrigin('PlainDate')],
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
  ];
}
