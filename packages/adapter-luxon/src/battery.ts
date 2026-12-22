/**
 * Milestone 4b battery: edge-case seeds for the Luxon adapter's mapping
 * table, covering every shape adapter-luxon's `mapUsageSite` implements.
 * Real `luxon` + `temporal-polyfill` behavior backing the expected outcomes
 * below was confirmed by hand before writing these cases (not assumed):
 *
 *  - `Temporal.Instant.from` parses an offset-bearing ISO string but throws
 *    on an offset-less one; Luxon's `fromISO` never requires an offset —
 *    this is the documented gap #2 for Instant.
 *  - `Temporal.ZonedDateTime.from` throws unless the string already carries
 *    a *bracketed* IANA zone (an offset alone is not enough) — since this
 *    adapter's `setZone` rewrite never embeds one, every realistic seed for
 *    that shape throws on the new side, DST or not; Luxon's `setZone` never
 *    throws. This is the documented gap #2 for ZonedDateTime, and it's
 *    broader than "offset-less strings only".
 *  - `Temporal.PlainDate.from` throws on a calendar-invalid date (e.g. Feb
 *    29 in a non-leap year); Luxon's `fromISO` instead returns a
 *    non-throwing value with `isValid: false`. Not previously documented —
 *    a new gap this battery surfaces.
 *  - Leap-day parsing, DST gap/fold instants (resolved via a bracketed
 *    zone), `+1 month` end-of-month clamping, and the diff/since+total
 *    Duration mapping all agree between the two libraries — kept as
 *    regression anchors.
 */
import { DateTime } from 'luxon';
import { getTemporalValidationGlobal } from '@temporal-migrate/core';
import type {
  Classification,
  ParsedCallChain,
  TemporalType,
  ValidationCase,
  ValidationGlobals,
} from '@temporal-migrate/core';

export function getLuxonValidationGlobals(): ValidationGlobals {
  return { old: { DateTime }, new: getTemporalValidationGlobal() };
}

function cls(guess: TemporalType): Classification {
  return { usageSiteId: 'battery', guess, confidence: 'high', reason: 'battery' };
}

/** Most cases are single-origin: the combined step is a no-op pass-through of that origin's mapped text. */
function passthroughChain(newTexts: string[]): ParsedCallChain {
  return { usageSiteId: 'battery', rootText: newTexts[0]!, links: [] };
}

function passthroughOld(oldTexts: string[]): string {
  return oldTexts[0]!;
}

export function buildLuxonValidationCases(): ValidationCase[] {
  return [
    {
      id: 'fromISO-plainDate',
      description: 'DateTime.fromISO(seed) classified PlainDate',
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [{ method: 'fromISO', args: [seed] }],
          }),
          buildOldExpression: (seed) => `DateTime.fromISO(${seed})`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: '.toISODate()', new: '.toString()' },
      seedCases: [
        { description: 'leap day in a leap year', seeds: ["'2024-02-29'"] },
        { description: 'Feb 29 in a non-leap year (calendar-invalid)', seeds: ["'2023-02-29'"] },
        { description: 'year boundary', seeds: ["'2023-12-31'"] },
      ],
    },
    {
      id: 'fromISO-plus-months-plainDate',
      description:
        'DateTime.fromISO(seed).plus({ months: 1 }) classified PlainDate — exercises end-of-month clamping',
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [
              { method: 'fromISO', args: [seed] },
              { method: 'plus', args: ['{ months: 1 }'] },
            ],
          }),
          buildOldExpression: (seed) => `DateTime.fromISO(${seed}).plus({ months: 1 })`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: '.toISODate()', new: '.toString()' },
      seedCases: [
        { description: 'month-end rollover (Jan 31 + 1 month)', seeds: ["'2024-01-31'"] },
      ],
    },
    {
      id: 'fromISO-instant',
      description: 'DateTime.fromISO(seed) classified Instant',
      origins: [
        {
          classification: cls('Instant'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [{ method: 'fromISO', args: [seed] }],
          }),
          buildOldExpression: (seed) => `DateTime.fromISO(${seed})`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('Instant'),
      combineOld: passthroughOld,
      observe: { old: '.toMillis()', new: '.epochMilliseconds' },
      seedCases: [
        { description: 'ISO string with a UTC offset', seeds: ["'2024-06-15T10:00:00+02:00'"] },
        { description: 'ISO string with no offset (gap #2)', seeds: ["'2024-06-15T10:00:00'"] },
      ],
    },
    {
      id: 'fromISO-setZone-zonedDateTime',
      description: "DateTime.fromISO(seed).setZone('America/New_York') classified ZonedDateTime",
      origins: [
        {
          classification: cls('ZonedDateTime'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [
              { method: 'fromISO', args: [seed] },
              { method: 'setZone', args: ["'America/New_York'"] },
            ],
          }),
          buildOldExpression: (seed) => `DateTime.fromISO(${seed}).setZone('America/New_York')`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('ZonedDateTime'),
      combineOld: passthroughOld,
      observe: { old: '.toMillis()', new: '.epochMilliseconds' },
      seedCases: [
        {
          description: 'DST spring-forward gap wall-clock (no offset)',
          seeds: ["'2024-03-10T02:30:00'"],
        },
        {
          description: 'DST fall-back ambiguous wall-clock (no offset)',
          seeds: ["'2024-11-03T01:30:00'"],
        },
        { description: 'offset-bearing control case', seeds: ["'2024-06-15T10:00:00+02:00'"] },
        { description: 'offset-less (gap #2)', seeds: ["'2024-06-15T10:00:00'"] },
      ],
    },
    {
      id: 'diff-since-total-duration',
      description: "end.diff(start, 'days').days classified Duration (two-origin case)",
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [{ method: 'fromISO', args: [seed] }],
          }),
          buildOldExpression: (seed) => `DateTime.fromISO(${seed})`,
        }, // start
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [{ method: 'fromISO', args: [seed] }],
          }),
          buildOldExpression: (seed) => `DateTime.fromISO(${seed})`,
        }, // end
      ],
      buildCombinedChain: (newTexts) => ({
        usageSiteId: 'battery',
        rootText: newTexts[1]!, // end
        links: [
          { method: 'diff', args: [newTexts[0]!, "'days'"] },
          { method: 'days', args: [] },
        ],
      }),
      classification: cls('Duration'),
      combineOld: (oldTexts) => `${oldTexts[1]}.diff(${oldTexts[0]}, 'days').days`,
      observe: { old: '', new: '' },
      seedCases: [
        { description: 'spans a year boundary', seeds: ["'2023-12-31'", "'2024-01-02'"] },
        { description: 'spans Feb in a leap year', seeds: ["'2024-02-01'", "'2024-03-01'"] },
      ],
    },
  ];
}
