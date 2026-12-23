/**
 * Milestone 9 battery: edge-case seeds for the date-fns adapter's mapping
 * table. Real `date-fns` + `temporal-polyfill` behavior backing the
 * expected outcomes below was confirmed by hand before writing these cases
 * (see index.ts's header comment for what was probed and why).
 *
 * Scoped to PlainDate/PlainDateTime seeds throughout — no ZonedDateTime
 * cases, since date-fns has no timezone-aware functions in its core
 * package to even exercise that type with (and the Classifier can't reach
 * ZonedDateTime for date-fns through any real signal anyway; see index.ts).
 */
import {
  addDays,
  addMonths,
  differenceInCalendarMonths,
  differenceInMonths,
  format as dateFnsFormat,
  isAfter,
  isBefore,
  isSameDay,
  parseISO,
  setMonth,
  startOfMonth,
  subDays,
} from 'date-fns';
import { getTemporalValidationGlobal } from '@temporal-migrate/core';
import type {
  Classification,
  ParsedCallChain,
  TemporalType,
  ValidationCase,
  ValidationGlobals,
} from '@temporal-migrate/core';

export function getDateFnsValidationGlobals(): ValidationGlobals {
  return {
    old: {
      parseISO,
      format: dateFnsFormat,
      addDays,
      subDays,
      addMonths,
      differenceInMonths,
      differenceInCalendarMonths,
      isBefore,
      isAfter,
      isSameDay,
      setMonth,
      startOfMonth,
    },
    new: getTemporalValidationGlobal(),
  };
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

/**
 * date-fns's format() is a free function (`format(date, fmt)`), not a
 * chained method like Luxon/Day.js/Moment's `.format(...)` — so unlike
 * their battery files, the receiver can't be produced by simply appending
 * a suffix string to the mapped text. These wrap the already-mapped (or
 * real-date-fns) expression in a proper `format(..., fmt)` call on both
 * sides, which gets mapped through the adapter a second time exactly like
 * every other multi-step battery case here.
 */
function wrapInFormatChain(fmt: string) {
  return (newTexts: string[]): ParsedCallChain => ({
    usageSiteId: 'battery',
    rootText: 'format',
    links: [{ method: '', args: [newTexts[0]!, `'${fmt}'`] }],
  });
}

function wrapInFormatOld(fmt: string) {
  return (oldTexts: string[]): string => `format(${oldTexts[0]}, '${fmt}')`;
}

/** Every case below has a single parseISO(seed) origin; this is their shared shape. */
function dateFnsOrigin(guess: TemporalType) {
  return {
    classification: cls(guess),
    buildChain: (seed: string): ParsedCallChain => ({
      usageSiteId: 'battery',
      rootText: 'parseISO',
      links: [{ method: '', args: [seed] }],
    }),
    buildOldExpression: (seed: string) => `parseISO(${seed})`,
  };
}

export function buildDateFnsValidationCases(): ValidationCase[] {
  return [
    {
      id: 'date-fns-parse-plainDate',
      description: 'parseISO(seed) classified PlainDate',
      origins: [dateFnsOrigin('PlainDate')],
      buildCombinedChain: wrapInFormatChain('yyyy-MM-dd'),
      classification: cls('PlainDate'),
      combineOld: wrapInFormatOld('yyyy-MM-dd'),
      observe: { old: '', new: '' },
      seedCases: [
        { description: 'leap day', seeds: ["'2024-02-29'"] },
        { description: 'year boundary', seeds: ["'2023-12-31'"] },
      ],
    },
    {
      id: 'date-fns-getMonth',
      description: 'getMonth(seed) (zero-indexed) classified PlainDate',
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'getMonth',
            links: [{ method: '', args: [`parseISO(${seed})`] }],
          }),
          buildOldExpression: (seed) => `getMonth(parseISO(${seed}))`,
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
      id: 'date-fns-getDay',
      description: 'getDay(seed) (weekday, 0=Sun..6=Sat) classified PlainDate',
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'getDay',
            links: [{ method: '', args: [`parseISO(${seed})`] }],
          }),
          buildOldExpression: (seed) => `getDay(parseISO(${seed}))`,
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
      id: 'date-fns-getDate',
      description: 'getDate(seed) (day of month) classified PlainDate',
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'getDate',
            links: [{ method: '', args: [`parseISO(${seed})`] }],
          }),
          buildOldExpression: (seed) => `getDate(parseISO(${seed}))`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: '', new: '' },
      seedCases: [{ description: 'mid-month', seeds: ["'2024-03-15'"] }],
    },
    {
      id: 'date-fns-addMonths-clamping',
      description: 'addMonths(seed, 1) classified PlainDate — end-of-month clamping',
      origins: [dateFnsOrigin('PlainDate')],
      buildCombinedChain: (newTexts) => ({
        usageSiteId: 'battery',
        rootText: 'addMonths',
        links: [{ method: '', args: [newTexts[0]!, '1'] }],
      }),
      classification: cls('PlainDate'),
      combineOld: (oldTexts) => `format(addMonths(${oldTexts[0]}, 1), 'yyyy-MM-dd')`,
      observe: { old: '', new: '.toString()' },
      seedCases: [{ description: 'Jan 31 + 1 month', seeds: ["'2024-01-31'"] }],
    },
    {
      id: 'date-fns-subDays',
      description: 'subDays(seed, 3) classified PlainDate',
      origins: [dateFnsOrigin('PlainDate')],
      buildCombinedChain: (newTexts) => ({
        usageSiteId: 'battery',
        rootText: 'subDays',
        links: [{ method: '', args: [newTexts[0]!, '3'] }],
      }),
      classification: cls('PlainDate'),
      combineOld: (oldTexts) => `format(subDays(${oldTexts[0]}, 3), 'yyyy-MM-dd')`,
      observe: { old: '', new: '.toString()' },
      seedCases: [{ description: 'crosses a month boundary backward', seeds: ["'2024-01-01'"] }],
    },
    {
      id: 'date-fns-differenceInMonths-truncation',
      description:
        'differenceInMonths(left, right) classified PlainDate (two-origin, truncation-sensitive)',
      origins: [dateFnsOrigin('PlainDate'), dateFnsOrigin('PlainDate')],
      buildCombinedChain: (newTexts) => ({
        usageSiteId: 'battery',
        rootText: 'differenceInMonths',
        links: [{ method: '', args: [newTexts[1]!, newTexts[0]!] }],
      }),
      classification: cls('Duration'),
      combineOld: (oldTexts) => `differenceInMonths(${oldTexts[1]}, ${oldTexts[0]})`,
      observe: { old: '', new: '' },
      seedCases: [
        { description: 'non-whole month span, forward', seeds: ["'2024-01-01'", "'2024-03-15'"] },
        {
          description: 'non-whole month span, reversed (negative)',
          seeds: ["'2024-03-15'", "'2024-01-01'"],
        },
      ],
    },
    {
      id: 'date-fns-differenceInCalendarMonths',
      description:
        'differenceInCalendarMonths(left, right) classified PlainDate — ignores day-of-month',
      origins: [dateFnsOrigin('PlainDate'), dateFnsOrigin('PlainDate')],
      buildCombinedChain: (newTexts) => ({
        usageSiteId: 'battery',
        rootText: 'differenceInCalendarMonths',
        links: [{ method: '', args: [newTexts[1]!, newTexts[0]!] }],
      }),
      classification: cls('Duration'),
      combineOld: (oldTexts) => `differenceInCalendarMonths(${oldTexts[1]}, ${oldTexts[0]})`,
      observe: { old: '', new: '' },
      seedCases: [
        {
          description: 'Jan 20 -> Mar 10: 1 exact month but 2 calendar months',
          seeds: ["'2024-01-20'", "'2024-03-10'"],
        },
      ],
    },
    {
      id: 'date-fns-isBefore',
      description:
        'isBefore(left, right) classified PlainDate (two-origin, via Temporal.PlainDate.compare)',
      origins: [dateFnsOrigin('PlainDate'), dateFnsOrigin('PlainDate')],
      buildCombinedChain: (newTexts) => ({
        usageSiteId: 'battery',
        rootText: 'isBefore',
        links: [{ method: '', args: [newTexts[1]!, newTexts[0]!] }],
      }),
      classification: cls('PlainDate'),
      combineOld: (oldTexts) => `isBefore(${oldTexts[1]}, ${oldTexts[0]})`,
      observe: { old: '', new: '' },
      seedCases: [
        { description: 'earlier is before later', seeds: ["'2024-01-01'", "'2024-06-15'"] },
        { description: 'later is not before earlier', seeds: ["'2024-06-15'", "'2024-01-01'"] },
      ],
    },
    {
      id: 'date-fns-isAfter',
      description:
        'isAfter(left, right) classified PlainDate (two-origin, via Temporal.PlainDate.compare)',
      origins: [dateFnsOrigin('PlainDate'), dateFnsOrigin('PlainDate')],
      buildCombinedChain: (newTexts) => ({
        usageSiteId: 'battery',
        rootText: 'isAfter',
        links: [{ method: '', args: [newTexts[1]!, newTexts[0]!] }],
      }),
      classification: cls('PlainDate'),
      combineOld: (oldTexts) => `isAfter(${oldTexts[1]}, ${oldTexts[0]})`,
      observe: { old: '', new: '' },
      seedCases: [
        { description: 'later is after earlier', seeds: ["'2024-06-15'", "'2024-01-01'"] },
      ],
    },
    {
      id: 'date-fns-isSameDay',
      description:
        'isSameDay(left, right) classified PlainDate (two-origin, via .equals on PlainDate)',
      origins: [dateFnsOrigin('PlainDate'), dateFnsOrigin('PlainDate')],
      buildCombinedChain: (newTexts) => ({
        usageSiteId: 'battery',
        rootText: 'isSameDay',
        links: [{ method: '', args: [newTexts[1]!, newTexts[0]!] }],
      }),
      classification: cls('PlainDate'),
      combineOld: (oldTexts) => `isSameDay(${oldTexts[1]}, ${oldTexts[0]})`,
      observe: { old: '', new: '' },
      seedCases: [
        { description: 'same date', seeds: ["'2024-06-15'", "'2024-06-15'"] },
        { description: 'different dates', seeds: ["'2024-06-15'", "'2024-06-16'"] },
      ],
    },
    {
      id: 'date-fns-setMonth',
      description: 'setMonth(seed, 5) (zero-indexed) classified PlainDate',
      origins: [dateFnsOrigin('PlainDate')],
      buildCombinedChain: (newTexts) => ({
        usageSiteId: 'battery',
        rootText: 'setMonth',
        links: [{ method: '', args: [newTexts[0]!, '5'] }],
      }),
      classification: cls('PlainDate'),
      combineOld: (oldTexts) => `format(setMonth(${oldTexts[0]}, 5), 'yyyy-MM-dd')`,
      observe: { old: '', new: '.toString()' },
      seedCases: [{ description: 'set zero-indexed month 5 (June)', seeds: ["'2024-03-05'"] }],
    },
    {
      id: 'date-fns-startOfMonth',
      description: 'startOfMonth(seed) classified PlainDate',
      origins: [dateFnsOrigin('PlainDate')],
      buildCombinedChain: (newTexts) => ({
        usageSiteId: 'battery',
        rootText: 'startOfMonth',
        links: [{ method: '', args: [newTexts[0]!] }],
      }),
      classification: cls('PlainDate'),
      combineOld: (oldTexts) => `format(startOfMonth(${oldTexts[0]}), 'yyyy-MM-dd')`,
      observe: { old: '', new: '.toString()' },
      seedCases: [{ description: 'mid-month date', seeds: ["'2024-03-15'"] }],
    },
    {
      id: 'date-fns-format-tokens',
      description: "format(seed, 'yyyy-MM-dd HH:mm:ss') classified PlainDateTime",
      origins: [
        {
          classification: cls('PlainDateTime'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'format',
            links: [{ method: '', args: [`parseISO(${seed})`, "'yyyy-MM-dd HH:mm:ss'"] }],
          }),
          buildOldExpression: (seed) => `format(parseISO(${seed}), 'yyyy-MM-dd HH:mm:ss')`,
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
  ];
}
