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
 *  - Milestone 15: `DateTime.fromJSDate`/`fromMillis`/`fromHTTP`/`fromRFC2822` are all
 *    **instant-preserving** (confirmed by direct probing against real luxon +
 *    temporal-polyfill): an explicit `{ zone }` option only changes how the
 *    same instant is *displayed*, so they route through
 *    `Temporal.Instant.fromEpochMilliseconds(...).toZonedDateTimeISO(zone)`
 *    — the same pattern Milestone 11 established for `fromISO(...).setZone(...)`.
 *    `fromHTTP`/`fromRFC2822` have no Temporal-native parser for their formats,
 *    so the epoch milliseconds come from `new Date(s).getTime()` — reliable
 *    for both formats on Node/V8 (confirmed), though relying on `Date`'s
 *    legacy string parsing is an engine-dependent assumption future adapters
 *    should keep probing if this tool ever targets non-Node runtimes.
 *    `fromSQL`, by contrast, is **wall-clock-reinterpreting** ONLY when `s`
 *    has no offset of its own (confirmed: a `{ zone }` option then changes
 *    the resulting instant, not just its display) — it routes through
 *    `Temporal.PlainDateTime.from(s)` (confirmed: Temporal's parser accepts
 *    the SQL space separator directly, no `'T'` substitution needed) and
 *    `.toZonedDateTime(zone)` rather than `toZonedDateTimeISO`. FIXED
 *    (Milestone 19): when `s` DOES carry its own offset, `fromSQL` is
 *    actually instant-preserving instead (same as `fromISO`), but this
 *    adapter used to route through the wall-clock-reinterpreting path
 *    unconditionally — silently discarding `s`'s real offset and computing
 *    a genuinely different instant (confirmed: a 7-hour discrepancy for a
 *    real `+02`-offset seed). Since this tool can't inspect a variable's
 *    runtime content, only a literal `s` with a confirmed offset/`Z` suffix
 *    now routes through `Temporal.Instant.from(s).toZonedDateTimeISO(zone)`
 *    instead; a literal with none keeps the original rewrite; anything
 *    else (a variable/expression — the common real-world shape) declines
 *    rather than guess which case applies (see `isQuotedStringLiteral` +
 *    `OFFSET_SUFFIX_PATTERN`, the same pattern adapter-dayjs's
 *    `mapStaticTz` already established for an analogous risk).
 *    Every one of these needs an *explicit* `{ zone }` option to produce a
 *    `ZonedDateTime` — with none given, that's the same unscoped "guess the
 *    system timezone" risk as `fromISO`/`.local()`, left as manual review.
 *    `DateTime.local()` (zero args) is mapped exactly like `DateTime.now()` —
 *    confirmed to be an alias for it; the positional-argument form
 *    (`DateTime.local(year, month, day, ...)`) is not translated.
 *  - FIXED (Milestone 18): `DateTime.fromISO(s, { zone, setZone })` — an
 *    inline options object passed directly as `fromISO`'s own second
 *    argument — used to be blindly joined into whatever constructor the
 *    overall guess picked (e.g. `Temporal.ZonedDateTime.from(s, { zone,
 *    setZone })`), where that second argument means something unrelated
 *    (overflow behavior). Only the *chained* `.setZone(tz)` form (no inline
 *    options) was ever actually handled. Confirmed by direct probing
 *    against real Luxon: a bare `{ zone }` (no `setZone`, or `setZone:
 *    false`) always ends up displaying in `zone` regardless of whether `s`
 *    carries its own offset — the same `Temporal.Instant.from(s)
 *    .toZonedDateTimeISO(zone)` pattern Milestone 11 already established.
 *    But `{ zone, setZone: true }` is genuinely runtime-dependent: if `s`
 *    itself carries an offset, Luxon uses a *fixed-offset zone derived from
 *    `s`* and ignores `zone` entirely; if `s` has no offset, `zone` is used
 *    after all — a branch this tool cannot resolve statically (same
 *    "offset-less string" class of risk already documented elsewhere).
 *    `extractSafeZoneOption` only recognizes the unambiguous `{ zone }` /
 *    `{ zone, setZone: false }` shape; `setZone: true`, or any
 *    other/unexpected key, now correctly declines instead of guessing.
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

function isQuotedStringLiteral(argText: string): boolean {
  return /^'[^']*'$/.test(argText) || /^"[^"]*"$/.test(argText);
}

// Same idea as adapter-dayjs's mapStaticTz: a trailing `Z`/`z`, or a
// `+HH`/`+HH:MM`/`+HHMM` offset, confirms the string carries its own
// offset/zone. Confirmed by direct probing that both real Luxon and
// Temporal accept the HOUR-ONLY form (e.g. `+02`, no minutes) too, so the
// minute part must be optional here — Day.js's own pattern requires it,
// a narrower (but so far untriggered) version of the same gap.
const OFFSET_SUFFIX_PATTERN = /[zZ]$|[+-]\d{2}(?::?\d{2})?$/;

/**
 * Pulls the `zone` property's value out of an options-object argument's raw
 * source text, e.g. `{ zone: 'America/New_York' }` -> `'America/New_York'`.
 * Text-based, not an AST walk (this adapter never touches ts-morph) — good
 * enough for the simple object-literal shape every `fromJSDate`/`fromMillis`/
 * `fromHTTP`/`fromRFC2822`/`fromSQL` call in practice uses; anything odder
 * (a spread, a computed key) just won't match and falls through to manual
 * review via the `undefined` return, never a wrong guess.
 */
function extractZoneOption(optsArgText: string | undefined): string | undefined {
  if (!optsArgText) return undefined;
  const match = /\bzone\s*:\s*([^,}]+)/.exec(optsArgText);
  return match?.[1]?.trim();
}

const SET_ZONE_TRUE_PATTERN = /\bsetZone\s*:\s*true\b/;

/**
 * Used wherever the source string itself can carry its own offset/zone
 * info — `fromISO` and `fromRFC2822`/`fromHTTP` (RFC2822 dates always
 * carry an offset; HTTP dates are always GMT) — unlike `fromJSDate`/
 * `fromMillis`, which take a JS Date/epoch-ms input that never has an
 * "own offset" for `setZone` to mean anything, and so keep using the
 * plain `extractZoneOption` instead. Confirmed by direct probing (for
 * both `fromISO` and `fromRFC2822`): `setZone: true` makes Luxon IGNORE
 * the `zone` option entirely whenever the string itself carries an offset
 * (using a fixed-offset zone derived from the string instead) — a branch
 * this tool cannot resolve statically for an arbitrary runtime string, so
 * this declines (returns undefined) whenever `setZone: true` appears,
 * rather than risk silently picking the wrong ZONE identity (the Instant
 * itself would still be correct either way, but downstream
 * `.zoneName`/`.offset` reads would not be).
 */
function extractSafeZoneOption(optsArgText: string | undefined): string | undefined {
  if (!optsArgText) return undefined;
  if (SET_ZONE_TRUE_PATTERN.test(optsArgText)) return undefined;
  return extractZoneOption(optsArgText);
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
        // Milestone 18: fromISO's own SECOND argument (an inline options
        // object, as opposed to the chained .setZone(...) form above) used
        // to be blindly joined into FROM_CONSTRUCTOR[guess] below — wrong
        // whenever that argument carries `{ zone, setZone }` (which means
        // something unrelated to any Temporal "from" constructor's second
        // parameter). See extractSafeZoneOption's own comment for exactly
        // which shapes are safe to translate vs. must decline.
        if (firstLink.args.length === 2) {
          if (guess === 'ZonedDateTime') {
            const zoneExpr = extractSafeZoneOption(firstLink.args[1]);
            if (zoneExpr !== undefined) {
              const newRoot = `Temporal.Instant.from(${firstLink.args[0]}).toZonedDateTimeISO(${zoneExpr})`;
              return buildRewrite(chain.usageSiteId, newRoot, rest, guess);
            }
          }
          return manualReview(
            chain.usageSiteId,
            'fromISO(str, { ... }) with an inline options object is only translated for a ' +
              '{ zone } (or { zone, setZone: false }) shape classified ZonedDateTime — needs manual review',
          );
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
      if (firstLink.method === 'local' && firstLink.args.length === 0) {
        // Confirmed an exact alias for DateTime.now() — same NOW_CONSTRUCTOR dispatch.
        const ctor = NOW_CONSTRUCTOR[guess];
        if (!ctor) {
          return manualReview(chain.usageSiteId, `no Temporal.Now constructor mapped for ${guess}`);
        }
        return buildRewrite(chain.usageSiteId, ctor, rest, guess);
      }
      if (firstLink.method === 'local') {
        return manualReview(
          chain.usageSiteId,
          'DateTime.local(year, month, ...) with positional date/time arguments is not translated — needs manual review',
        );
      }
      if (firstLink.method === 'fromJSDate' || firstLink.method === 'fromMillis') {
        const [valueArg, optsArg] = firstLink.args;
        if (valueArg === undefined) {
          return manualReview(
            chain.usageSiteId,
            `DateTime.${firstLink.method}(...) needs an argument`,
          );
        }
        const epochMsExpr = firstLink.method === 'fromJSDate' ? `${valueArg}.getTime()` : valueArg;
        if (guess === 'Instant') {
          return buildRewrite(
            chain.usageSiteId,
            `Temporal.Instant.fromEpochMilliseconds(${epochMsExpr})`,
            rest,
            guess,
          );
        }
        if (guess === 'ZonedDateTime') {
          const zone = extractZoneOption(optsArg);
          if (!zone) {
            return manualReview(
              chain.usageSiteId,
              `DateTime.${firstLink.method}(...) classified ZonedDateTime needs an explicit { zone: ... } option — this tool never guesses the system timezone`,
            );
          }
          return buildRewrite(
            chain.usageSiteId,
            `Temporal.Instant.fromEpochMilliseconds(${epochMsExpr}).toZonedDateTimeISO(${zone})`,
            rest,
            guess,
          );
        }
        return manualReview(
          chain.usageSiteId,
          `DateTime.${firstLink.method}(...) classified ${guess} has no mapping yet — only Instant/ZonedDateTime are supported`,
        );
      }
      if (firstLink.method === 'fromHTTP' || firstLink.method === 'fromRFC2822') {
        const [strArg, optsArg] = firstLink.args;
        if (strArg === undefined) {
          return manualReview(
            chain.usageSiteId,
            `DateTime.${firstLink.method}(...) needs an argument`,
          );
        }
        // Temporal has no native parser for either format; new Date(...)'s
        // legacy string parsing handles both reliably on Node/V8 (confirmed
        // — see this file's header comment for the engine-dependence caveat).
        const epochMsExpr = `new Date(${strArg}).getTime()`;
        if (guess === 'Instant') {
          return buildRewrite(
            chain.usageSiteId,
            `Temporal.Instant.fromEpochMilliseconds(${epochMsExpr})`,
            rest,
            guess,
          );
        }
        if (guess === 'ZonedDateTime') {
          // Milestone 18: both formats can carry their own offset (RFC2822
          // dates always have one; HTTP dates are always GMT) — same
          // `setZone: true` risk as fromISO, confirmed by direct probing
          // against real fromRFC2822. extractSafeZoneOption declines rather
          // than guess when it's present.
          const zone = extractSafeZoneOption(optsArg);
          if (!zone) {
            return manualReview(
              chain.usageSiteId,
              `DateTime.${firstLink.method}(...) classified ZonedDateTime needs an explicit { zone: ... } option (without setZone: true, which this tool cannot resolve statically) — this tool never guesses the system timezone`,
            );
          }
          return buildRewrite(
            chain.usageSiteId,
            `Temporal.Instant.fromEpochMilliseconds(${epochMsExpr}).toZonedDateTimeISO(${zone})`,
            rest,
            guess,
          );
        }
        return manualReview(
          chain.usageSiteId,
          `DateTime.${firstLink.method}(...) classified ${guess} has no mapping yet — only Instant/ZonedDateTime are supported`,
        );
      }
      if (firstLink.method === 'fromSQL') {
        const [strArg, optsArg] = firstLink.args;
        if (strArg === undefined) {
          return manualReview(chain.usageSiteId, 'DateTime.fromSQL(...) needs an argument');
        }
        // PlainDate/PlainDateTime: no zone involved at all, so the
        // offset-vs-offset-less question below never applies — Temporal's
        // parser accepts the SQL space separator directly either way.
        if (guess === 'PlainDate' || guess === 'PlainDateTime') {
          const ctor = FROM_CONSTRUCTOR[guess]!;
          return buildRewrite(chain.usageSiteId, `${ctor}(${strArg})`, rest, guess);
        }
        if (guess === 'ZonedDateTime') {
          const zone = extractSafeZoneOption(optsArg);
          if (!zone) {
            return manualReview(
              chain.usageSiteId,
              'DateTime.fromSQL(...) classified ZonedDateTime needs an explicit { zone: ... } option (without setZone: true, which this tool cannot resolve statically) — this tool never guesses the system timezone',
            );
          }
          // Milestone 19: FIXED a silently-wrong-instant bug, found while
          // auditing the setZone risk class for fromISO/fromHTTP/
          // fromRFC2822. `fromSQL(str, { zone })` (no setZone) is
          // INSTANT-PRESERVING whenever `str` itself carries its own
          // offset — Luxon parses that offset first, then redisplays in
          // `zone` — confirmed by direct probing to disagree with the OLD
          // unconditional `PlainDateTime.from(str).toZonedDateTime(zone)`
          // rewrite by a full 7 hours for a real `+02`-offset seed (that
          // rewrite silently DISCARDS any offset `str` carries and
          // wall-clock-reinterprets the rest as being in `zone` instead —
          // only correct when `str` truly has no offset of its own).
          // Since this tool can't inspect a variable's runtime content,
          // only a literal seed is safe to branch on (same
          // isQuotedStringLiteral + offset-suffix pattern
          // adapter-dayjs's mapStaticTz already established for an
          // analogous risk): a literal WITH an offset/Z routes through
          // `Temporal.Instant.from(...).toZonedDateTimeISO(...)` instead
          // (confirmed: Temporal's parser accepts the SQL space separator
          // here too); a literal with NO offset keeps the existing,
          // already-correct wall-clock-reinterpreting rewrite; anything
          // else (a variable/expression — the common real-world shape)
          // declines rather than guess which case applies.
          if (!isQuotedStringLiteral(strArg)) {
            return manualReview(
              chain.usageSiteId,
              'DateTime.fromSQL(...) classified ZonedDateTime needs a literal string argument ' +
                'to confirm whether it carries its own offset — a variable/expression could be ' +
                'either, and guessing risks a silently wrong instant',
            );
          }
          const raw = stripQuotes(strArg);
          if (OFFSET_SUFFIX_PATTERN.test(raw)) {
            return buildRewrite(
              chain.usageSiteId,
              `Temporal.Instant.from(${strArg}).toZonedDateTimeISO(${zone})`,
              rest,
              guess,
            );
          }
          return buildRewrite(
            chain.usageSiteId,
            `Temporal.PlainDateTime.from(${strArg}).toZonedDateTime(${zone})`,
            rest,
            guess,
          );
        }
        return manualReview(
          chain.usageSiteId,
          `DateTime.fromSQL(...) classified ${guess} has no mapping yet — only PlainDate/PlainDateTime/ZonedDateTime are supported`,
        );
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
