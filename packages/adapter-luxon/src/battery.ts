/**
 * Milestone 4b battery: edge-case seeds for the Luxon adapter's mapping
 * table, covering every shape adapter-luxon's `mapUsageSite` implements.
 * Real `luxon` + `temporal-polyfill` behavior backing the expected outcomes
 * below was confirmed by hand before writing these cases (not assumed):
 *
 *  - `Temporal.Instant.from` parses an offset-bearing ISO string but throws
 *    on an offset-less one; Luxon's `fromISO` never requires an offset —
 *    this is the documented gap #2 for Instant.
 *  - FIXED (Milestone 11): `.setZone` used to rewrite through
 *    `Temporal.ZonedDateTime.from`, which throws unless the string already
 *    carries a *bracketed* IANA zone (an offset alone is not enough) — every
 *    realistic seed threw on the new side, DST or not. Now rewrites through
 *    `Temporal.Instant.from(...).toZonedDateTimeISO(...)` instead, which
 *    only needs an offset: the offset-bearing seed below now agrees with
 *    Luxon. Offset-less seeds (including both DST wall-clock cases) still
 *    throw — Luxon's `setZone` on an offset-less string implicitly assumes
 *    the system timezone, which this tool deliberately never guesses at.
 *  - `Temporal.PlainDate.from` throws on a calendar-invalid date (e.g. Feb
 *    29 in a non-leap year); Luxon's `fromISO` instead returns a
 *    non-throwing value with `isValid: false`. Not previously documented —
 *    a new gap this battery surfaces.
 *  - Leap-day parsing, DST gap/fold instants (resolved via a bracketed
 *    zone), `+1 month` end-of-month clamping, and the diff/since+total
 *    Duration mapping all agree between the two libraries — kept as
 *    regression anchors.
 *  - `.toFormat(...)`/`.toISODate()` (Milestone 5) agree with Luxon exactly
 *    for PlainDate/PlainDateTime seeds. Seeds are deliberately offset-less:
 *    an offset-bearing seed would additionally exercise the already-documented
 *    gap #2 (Luxon converts to the system zone on parse; `PlainDateTime.from`
 *    never does), which is a separate, already-covered concern — mixing it in
 *    here would make a toFormat-specific regression harder to read.
 *  - Milestone 15: `fromJSDate`/`fromMillis`/`fromHTTP`/`fromRFC2822` all agree
 *    exactly via `.epochMilliseconds`/`.toMillis()` (both instant-preserving —
 *    see index.ts's header comment); `fromSQL` agrees exactly via a
 *    zone-independent wall-clock comparison for PlainDate/PlainDateTime, and
 *    via `.epochMilliseconds`/`.toMillis()` for the `{ zone }` ZonedDateTime
 *    case (confirmed wall-clock-reinterpreting, unlike the other four).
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
      // Milestone 18: fromISO's own inline options object — as opposed to
      // the chained .setZone(...) case right above — confirmed to agree
      // with real Luxon for the `{ zone }` (no setZone, or setZone: false)
      // shape this adapter now safely translates. `{ zone, setZone: true }`
      // is deliberately NOT battery-tested here: it's intentionally
      // declined rather than translated (see extractSafeZoneOption's own
      // comment in index.ts for why that branch is runtime-dependent and
      // can't be resolved statically).
      id: 'fromISO-inline-zone-option-zonedDateTime',
      description: "DateTime.fromISO(seed, { zone: 'America/New_York' }) classified ZonedDateTime",
      origins: [
        {
          classification: cls('ZonedDateTime'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [{ method: 'fromISO', args: [seed, "{ zone: 'America/New_York' }"] }],
          }),
          buildOldExpression: (seed) => `DateTime.fromISO(${seed}, { zone: 'America/New_York' })`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('ZonedDateTime'),
      combineOld: passthroughOld,
      observe: { old: '.toMillis()', new: '.epochMilliseconds' },
      seedCases: [
        { description: 'offset-bearing control case', seeds: ["'2024-06-15T10:00:00+02:00'"] },
        { description: 'offset-less (assumes zone, by design)', seeds: ["'2024-06-15T10:00:00'"] },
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
    {
      id: 'fromISO-toFormat-plainDate',
      description: "DateTime.fromISO(seed).toFormat('yyyy-MM-dd') classified PlainDate",
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [
              { method: 'fromISO', args: [seed] },
              { method: 'toFormat', args: ["'yyyy-MM-dd'"] },
            ],
          }),
          buildOldExpression: (seed) => `DateTime.fromISO(${seed}).toFormat('yyyy-MM-dd')`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: '', new: '' },
      seedCases: [
        { description: 'leap day', seeds: ["'2024-02-29'"] },
        { description: 'single-digit month and day', seeds: ["'2024-03-05'"] },
      ],
    },
    {
      id: 'fromISO-toFormat-plainDateTime',
      description:
        "DateTime.fromISO(seed).toFormat('yyyy-MM-dd HH:mm:ss') classified PlainDateTime",
      origins: [
        {
          classification: cls('PlainDateTime'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [
              { method: 'fromISO', args: [seed] },
              { method: 'toFormat', args: ["'yyyy-MM-dd HH:mm:ss'"] },
            ],
          }),
          buildOldExpression: (seed) => `DateTime.fromISO(${seed}).toFormat('yyyy-MM-dd HH:mm:ss')`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDateTime'),
      combineOld: passthroughOld,
      observe: { old: '', new: '' },
      seedCases: [
        { description: 'midnight, all-zero time fields', seeds: ["'2024-01-01T00:00:00.000'"] },
        {
          description: 'single-digit hour/minute/second components',
          seeds: ["'2024-03-05T09:07:03.045'"],
        },
      ],
    },
    {
      id: 'fromISO-toISODate-plainDate',
      description: 'DateTime.fromISO(seed).toISODate() classified PlainDate',
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [
              { method: 'fromISO', args: [seed] },
              { method: 'toISODate', args: [] },
            ],
          }),
          buildOldExpression: (seed) => `DateTime.fromISO(${seed}).toISODate()`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: '', new: '' },
      seedCases: [{ description: 'leap day', seeds: ["'2024-02-29'"] }],
    },
    {
      id: 'fromISO-toISODate-plainDateTime',
      description: 'DateTime.fromISO(seed).toISODate() classified PlainDateTime',
      origins: [
        {
          classification: cls('PlainDateTime'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [
              { method: 'fromISO', args: [seed] },
              { method: 'toISODate', args: [] },
            ],
          }),
          buildOldExpression: (seed) => `DateTime.fromISO(${seed}).toISODate()`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDateTime'),
      combineOld: passthroughOld,
      observe: { old: '', new: '' },
      seedCases: [
        {
          description: 'time component truncated away by toISODate',
          seeds: ["'2024-03-05T09:07:03.045'"],
        },
      ],
    },
    {
      id: 'fromJSDate-instant',
      description: 'DateTime.fromJSDate(seed) classified Instant',
      origins: [
        {
          classification: cls('Instant'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [{ method: 'fromJSDate', args: [seed] }],
          }),
          buildOldExpression: (seed) => `DateTime.fromJSDate(${seed})`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('Instant'),
      combineOld: passthroughOld,
      observe: { old: '.toMillis()', new: '.epochMilliseconds' },
      seedCases: [{ description: 'a plain JS Date', seeds: ["new Date('2024-06-15T10:00:00Z')"] }],
    },
    {
      id: 'fromMillis-instant',
      description: 'DateTime.fromMillis(seed) classified Instant',
      origins: [
        {
          classification: cls('Instant'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [{ method: 'fromMillis', args: [seed] }],
          }),
          buildOldExpression: (seed) => `DateTime.fromMillis(${seed})`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('Instant'),
      combineOld: passthroughOld,
      observe: { old: '.toMillis()', new: '.epochMilliseconds' },
      seedCases: [{ description: 'an epoch-milliseconds number', seeds: ['1718445600000'] }],
    },
    {
      id: 'fromHTTP-instant',
      description: 'DateTime.fromHTTP(seed) classified Instant',
      origins: [
        {
          classification: cls('Instant'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [{ method: 'fromHTTP', args: [seed] }],
          }),
          buildOldExpression: (seed) => `DateTime.fromHTTP(${seed})`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('Instant'),
      combineOld: passthroughOld,
      observe: { old: '.toMillis()', new: '.epochMilliseconds' },
      seedCases: [
        {
          description: 'an HTTP-date (RFC 7231) string',
          seeds: ["'Sat, 15 Jun 2024 10:00:00 GMT'"],
        },
      ],
    },
    {
      id: 'fromRFC2822-zonedDateTime',
      description:
        "DateTime.fromRFC2822(seed, { zone: 'America/New_York' }) classified ZonedDateTime",
      origins: [
        {
          classification: cls('ZonedDateTime'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [
              {
                method: 'fromRFC2822',
                args: [seed, "{ zone: 'America/New_York' }"],
              },
            ],
          }),
          buildOldExpression: (seed) =>
            `DateTime.fromRFC2822(${seed}, { zone: 'America/New_York' })`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('ZonedDateTime'),
      combineOld: passthroughOld,
      observe: { old: '.toMillis()', new: '.epochMilliseconds' },
      seedCases: [
        {
          description: 'an RFC 2822 string with a non-UTC source offset',
          seeds: ["'Sat, 15 Jun 2024 10:00:00 +0530'"],
        },
      ],
    },
    {
      id: 'fromSQL-plainDateTime',
      description: 'DateTime.fromSQL(seed) classified PlainDateTime',
      origins: [
        {
          classification: cls('PlainDateTime'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [{ method: 'fromSQL', args: [seed] }],
          }),
          buildOldExpression: (seed) => `DateTime.fromSQL(${seed})`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDateTime'),
      combineOld: passthroughOld,
      // Zone-independent on purpose: fromSQL with no zone option attaches the
      // *system* zone but never changes the parsed wall-clock fields, so
      // comparing via a bare wall-clock format (never the system-zone-offset
      // .toISO()) is the correct, zone-independent comparison here.
      observe: { old: '.toFormat("yyyy-MM-dd\'T\'HH:mm:ss")', new: '.toString()' },
      seedCases: [{ description: 'an SQL datetime string', seeds: ["'2024-06-15 10:00:00'"] }],
    },
    {
      id: 'fromSQL-plainDate',
      description: 'DateTime.fromSQL(seed) classified PlainDate',
      origins: [
        {
          classification: cls('PlainDate'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [{ method: 'fromSQL', args: [seed] }],
          }),
          buildOldExpression: (seed) => `DateTime.fromSQL(${seed})`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('PlainDate'),
      combineOld: passthroughOld,
      observe: { old: '.toISODate()', new: '.toString()' },
      seedCases: [{ description: 'an SQL date-only string', seeds: ["'2024-06-15'"] }],
    },
    {
      id: 'fromSQL-zonedDateTime',
      description: "DateTime.fromSQL(seed, { zone: 'America/New_York' }) classified ZonedDateTime",
      origins: [
        {
          classification: cls('ZonedDateTime'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [{ method: 'fromSQL', args: [seed, "{ zone: 'America/New_York' }"] }],
          }),
          buildOldExpression: (seed) => `DateTime.fromSQL(${seed}, { zone: 'America/New_York' })`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('ZonedDateTime'),
      combineOld: passthroughOld,
      // Wall-clock-reinterpreting (unlike the other four constructors above):
      // the { zone } option here changes the resulting instant, so this one
      // DOES need an instant-based comparison, not a zone-independent one.
      observe: { old: '.toMillis()', new: '.epochMilliseconds' },
      seedCases: [{ description: 'an SQL datetime string', seeds: ["'2024-06-15 10:00:00'"] }],
    },
    {
      // Milestone 19: fromSQL(seed, { zone }) is actually INSTANT-PRESERVING
      // when `seed` carries its own offset — confirmed here against real
      // Luxon, as opposed to the offset-less case right above, which is
      // wall-clock-reinterpreting. The old unconditional
      // PlainDateTime.from(...).toZonedDateTime(...) rewrite silently
      // discarded this offset and would have disagreed with real Luxon by
      // several hours; this case is the regression anchor for the fix.
      id: 'fromSQL-offset-bearing-zonedDateTime',
      description:
        "DateTime.fromSQL(seed, { zone: 'America/New_York' }) classified ZonedDateTime, seed carrying its own offset",
      origins: [
        {
          classification: cls('ZonedDateTime'),
          buildChain: (seed) => ({
            usageSiteId: 'battery',
            rootText: 'DateTime',
            links: [{ method: 'fromSQL', args: [seed, "{ zone: 'America/New_York' }"] }],
          }),
          buildOldExpression: (seed) => `DateTime.fromSQL(${seed}, { zone: 'America/New_York' })`,
        },
      ],
      buildCombinedChain: passthroughChain,
      classification: cls('ZonedDateTime'),
      combineOld: passthroughOld,
      observe: { old: '.toMillis()', new: '.epochMilliseconds' },
      seedCases: [
        {
          description: 'an SQL datetime string with its own +02 offset',
          seeds: ["'2024-06-15 10:00:00+02'"],
        },
        {
          description: 'an SQL datetime string with a trailing Z',
          seeds: ["'2024-06-15 10:00:00Z'"],
        },
      ],
    },
  ];
}
