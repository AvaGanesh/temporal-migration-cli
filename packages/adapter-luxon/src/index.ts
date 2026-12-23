/**
 * Module 3 — Luxon adapter (Milestone 3 scope).
 *
 * Pure lookup-table logic, no ts-morph/AST access: given a ParsedCallChain
 * (from core's Rewriter) and a confident Classification, produces either a
 * RewriteRule (the exact Temporal-equivalent text) or a ManualReviewFlag.
 *
 * Known limitations, deliberately left as manual-review or documented risk
 * rather than guessed at:
 *  - `Interval` has no direct Temporal equivalent.
 *  - Format/serialization methods: `.toFormat(...)` (safelisted numeric
 *    tokens only) and `.toISODate()` are translated via formatTokens.ts;
 *    `.toISO`/`.toISOTime`/`.toLocaleString`/`.toHTTP`/`.toRFC2822`/`.toSQL`/
 *    `.toString` stay manual-review — confirmed (not assumed) to have no
 *    exact Temporal equivalent, see formatTokens.ts's header comment.
 *  - `.diff(other, 'unit')` is only rewritten when immediately followed by a
 *    bare `.unit` accessor matching the same unit (the exact shape our
 *    fixtures use); anything else is flagged rather than guessed.
 *  - FIXED (Milestone 11): `DateTime.fromISO(s).setZone(tz)` used to rewrite
 *    to `Temporal.ZonedDateTime.from(s).withTimeZone(tz)`, but
 *    `Temporal.ZonedDateTime.from` throws unless `s` already carries a
 *    *bracketed* IANA zone identifier — a UTC offset alone isn't enough —
 *    while Luxon's `fromISO`/`setZone` never require either, so the rewrite
 *    threw for essentially any realistic `s`. Now rewrites to
 *    `Temporal.Instant.from(s).toZonedDateTimeISO(tz)` instead — `Instant.from`
 *    only needs an offset (confirmed by direct probing), which fixes every
 *    offset-bearing `s`. An `s` with no offset at all still throws: Luxon's
 *    `setZone` on an offset-less string implicitly assumes the *system*
 *    timezone, which this tool deliberately never guesses at (same reasoning
 *    as Moment's `.local()`, left unmapped for the same reason). See
 *    battery.ts's `fromISO-setZone-zonedDateTime` case.
 */
import type {
  CallChainLink,
  Classification,
  LibraryAdapter,
  MappingResult,
  ParsedCallChain,
  TemporalType,
} from '@temporal-migrate/core';
import { buildLuxonValidationCases, getLuxonValidationGlobals } from './battery.js';
import { translateToFormat, translateToISODate } from './formatTokens.js';

function rewrite(
  usageSiteId: string,
  newText: string,
  requiresTemporalImport: boolean,
): MappingResult {
  return { type: 'rewrite', usageSiteId, newText, requiresTemporalImport };
}

function manualReview(usageSiteId: string, reason: string): MappingResult {
  return { type: 'manual-review', usageSiteId, reason };
}

const NOW_CONSTRUCTOR: Partial<Record<TemporalType, string>> = {
  Instant: 'Temporal.Now.instant()',
  ZonedDateTime: 'Temporal.Now.zonedDateTimeISO()',
  PlainDate: 'Temporal.Now.plainDateISO()',
  PlainDateTime: 'Temporal.Now.plainDateTimeISO()',
  PlainTime: 'Temporal.Now.plainTimeISO()',
};

const FROM_CONSTRUCTOR: Partial<Record<TemporalType, string>> = {
  Instant: 'Temporal.Instant.from',
  ZonedDateTime: 'Temporal.ZonedDateTime.from',
  PlainDate: 'Temporal.PlainDate.from',
  PlainDateTime: 'Temporal.PlainDateTime.from',
  PlainTime: 'Temporal.PlainTime.from',
};

// Bare property getters whose name is identical on Luxon's DateTime and on
// the various Temporal types — these never need rewriting, only the value
// they're read from does (that value's own origin call site is what gets
// rewritten, independently).
const PASSTHROUGH_GETTERS = new Set([
  'year',
  'month',
  'day',
  'hour',
  'minute',
  'second',
  'millisecond',
  'weekday',
]);

// Format/serialization methods with no safe mechanical Temporal equivalent
// (confirmed by running real luxon + temporal-polyfill side by side — see
// formatTokens.ts). `toFormat`/`toISODate` are deliberately absent: they're
// translated in buildRewrite via formatTokens.ts instead of blanket-flagged.
const UNSUPPORTED_FORMAT_METHODS = new Set([
  'toISO',
  'toISOTime',
  'toISOWeekDate',
  'toLocaleString',
  'toHTTP',
  'toRFC2822',
  'toSQL',
  'toString',
]);

const METHOD_MAP: Record<string, (args: string[]) => string> = {
  plus: (args) => `add(${args.join(', ')})`,
  minus: (args) => `subtract(${args.join(', ')})`,
  setZone: (args) => `withTimeZone(${args.join(', ')})`,
};

function stripQuotes(text: string): string {
  return text.replace(/^['"]|['"]$/g, '');
}

/**
 * METHOD_MAP is a plain object literal keyed by a method name scanned out
 * of real source — never a closed enum this adapter controls. Plain
 * objects inherit `Object.prototype`, so a bare `METHOD_MAP[link.method]`
 * for a method like `.valueOf()`/`.toString()` (both callable on any
 * Luxon value, and extremely common in real code) silently returns the
 * INHERITED built-in function instead of `undefined` (confirmed:
 * `({}).valueOf` is `[Function: valueOf]`, not `undefined`), which would
 * splice that function's stringified source directly into the rewritten
 * output. `Object.hasOwn` guards the whole prototype-chain class of key.
 */
function safeLookup<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

function buildRewrite(
  usageSiteId: string,
  rootText: string,
  links: CallChainLink[],
  guess: TemporalType,
): MappingResult {
  let text = rootText;
  let i = 0;

  while (i < links.length) {
    const link = links[i];

    if (link.method === 'toFormat' || link.method === 'toISODate') {
      if (i !== links.length - 1) {
        return manualReview(
          usageSiteId,
          `.${link.method}(...) must be the final call in the chain to translate`,
        );
      }
      if (link.method === 'toFormat' && link.args.length > 1) {
        return manualReview(
          usageSiteId,
          '.toFormat(fmt, opts) with an options argument needs manual review',
        );
      }
      const result =
        link.method === 'toFormat'
          ? translateToFormat(text, link.args[0], guess)
          : translateToISODate(text, guess);
      if (!result.ok) return manualReview(usageSiteId, result.reason);
      text = result.expr;
      i += 1;
      continue;
    }

    if (link.method === 'diff') {
      const [target, unitArgRaw] = link.args;
      const unit = unitArgRaw ? stripQuotes(unitArgRaw) : undefined;
      const next = links[i + 1];
      if (target && unit && next && next.args.length === 0 && next.method === unit) {
        text += `.since(${target}).total(${unitArgRaw})`;
        i += 2;
        continue;
      }
      return manualReview(
        usageSiteId,
        '.diff(...) is not immediately followed by a matching bare unit accessor (e.g. .diff(x, "days").days) — needs manual review',
      );
    }

    if (link.args.length === 0 && PASSTHROUGH_GETTERS.has(link.method)) {
      text += `.${link.method}`;
      i += 1;
      continue;
    }

    const mapper = safeLookup(METHOD_MAP, link.method);
    if (!mapper) {
      return manualReview(usageSiteId, `.${link.method}(...) has no Luxon -> Temporal mapping yet`);
    }
    text += `.${mapper(link.args)}`;
    i += 1;
  }

  // Only the root constructor (Temporal.Now.xyz()/Temporal.Xyz.from(...))
  // ever introduces a `Temporal.` reference; the method links appended
  // above (add/subtract/withTimeZone/since+total/passthrough getters)
  // never do, so a plain-variable rewrite like `first.year` or
  // `end.since(start).total('days')` correctly needs no import.
  return rewrite(usageSiteId, text, text.includes('Temporal.'));
}

export const luxonAdapter: LibraryAdapter = {
  libraryName: 'luxon',
  mutatesInPlace: false,
  formatTokenDialect: 'luxon',
  validationCases: buildLuxonValidationCases(),
  getValidationGlobals: getLuxonValidationGlobals,

  mapUsageSite(chain: ParsedCallChain, classification: Classification): MappingResult {
    const guess = classification.guess;
    if (guess === 'AMBIGUOUS') {
      // Precondition violated: the Rewriter must filter AMBIGUOUS sites out
      // before ever calling an adapter.
      return manualReview(chain.usageSiteId, 'classifier marked this usage site AMBIGUOUS');
    }

    if (chain.rootText === 'Interval') {
      return manualReview(
        chain.usageSiteId,
        'Interval has no direct Temporal equivalent — needs manual review',
      );
    }

    const formatLink = chain.links.find((l) => UNSUPPORTED_FORMAT_METHODS.has(l.method));
    if (formatLink) {
      return manualReview(
        chain.usageSiteId,
        `.${formatLink.method}(...) has no exact Temporal equivalent — needs manual review`,
      );
    }

    if (chain.rootText === 'DateTime') {
      const [firstLink, ...rest] = chain.links;
      if (!firstLink) {
        return manualReview(chain.usageSiteId, 'DateTime referenced with no constructor call');
      }
      if (firstLink.method === 'now') {
        const ctor = NOW_CONSTRUCTOR[guess];
        if (!ctor) {
          return manualReview(chain.usageSiteId, `no Temporal.Now constructor mapped for ${guess}`);
        }
        return buildRewrite(chain.usageSiteId, ctor, rest, guess);
      }
      if (firstLink.method === 'fromISO') {
        // Milestone 11: when the chain is fromISO(...) immediately followed
        // by setZone(...) and classified ZonedDateTime, parse as an Instant
        // (only needs an offset, not a bracketed zone) and attach the zone
        // via toZonedDateTimeISO — not ZonedDateTime.from(...).withTimeZone(...),
        // which demands a bracketed zone the source string never has. See
        // this file's header comment for what's fixed vs. still unreachable.
        if (guess === 'ZonedDateTime' && rest[0]?.method === 'setZone') {
          const [zoneLink, ...afterZone] = rest;
          const newRoot = `Temporal.Instant.from(${firstLink.args.join(', ')}).toZonedDateTimeISO(${zoneLink!.args.join(', ')})`;
          return buildRewrite(chain.usageSiteId, newRoot, afterZone, guess);
        }
        const ctor = FROM_CONSTRUCTOR[guess];
        if (!ctor) {
          return manualReview(
            chain.usageSiteId,
            `no Temporal .from constructor mapped for ${guess}`,
          );
        }
        const newRoot = `${ctor}(${firstLink.args.join(', ')})`;
        return buildRewrite(chain.usageSiteId, newRoot, rest, guess);
      }
      return manualReview(
        chain.usageSiteId,
        `DateTime.${firstLink.method}(...) has no seed mapping yet`,
      );
    }

    // A plain variable/expression: assume it already holds a Temporal value
    // from its own (independently rewritten) origin site, and translate
    // only the remaining method links.
    return buildRewrite(chain.usageSiteId, chain.rootText, chain.links, guess);
  },
};
