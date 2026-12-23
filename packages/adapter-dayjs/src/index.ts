/**
 * Module 3-for-Day.js — Day.js adapter (Milestone 6 scope).
 *
 * Mirrors adapter-luxon's shape (pure lookup-table logic, no ts-morph/AST
 * access), but Day.js's API differs from Luxon's in ways that are easy to
 * get silently wrong if ported by analogy rather than verified. All of the
 * following were confirmed by running real `dayjs` + `temporal-polyfill`
 * side by side (not assumed):
 *
 *  - `dayjs(...)` itself is the constructor call — there's no separate
 *    `.now()`/`.fromISO()` static method pair like Luxon's `DateTime`.
 *    `parseCallChain` represents a bare `dayjs()`/`dayjs(iso)` root as a
 *    first link with an EMPTY method name (`{ method: '', args }`); we
 *    dispatch on `firstLink.args.length` instead of a method name.
 *  - `.month()` is zero-indexed (0 = January); Temporal's `.month` is
 *    one-indexed. Reading it needs `(x.month - 1)`, not a bare rename.
 *  - `.date()` (day of month, 1-indexed) is Temporal's `.day` — a rename.
 *    `.day()` is the WEEKDAY (0 = Sunday .. 6 = Saturday) — a completely
 *    different field. It is NOT a different numbering scheme from
 *    Temporal's `.dayOfWeek` (1 = Monday .. 7 = Sunday) the way it first
 *    looks: Mon–Sat are numerically identical (1..6 both ways) and only
 *    Sunday differs (0 vs 7), so `(x.dayOfWeek % 7)` is an exact,
 *    confidently-correct translation, not a guess.
 *  - `.add(n, unit)`/`.subtract(n, unit)` take a (number, unit-string) pair;
 *    Temporal's `.add`/`.subtract` take a Duration-like object. The unit
 *    string must be normalized (dayjs accepts singular/plural/shorthand,
 *    case-sensitively — lowercase `m` is minute, uppercase `M` is month) to
 *    Temporal's plural duration-key form.
 *  - `.diff(other, unit)` returns a plain number, TRUNCATED toward zero by
 *    default (confirmed: matches `Math.trunc`, not `Math.floor`, including
 *    for negative differences) — unlike Luxon's `.diff(...).unit`, which is
 *    a float. `.since(other).total(unit)` alone would silently change the
 *    value for any non-whole-unit span; `Math.trunc(...)` around it is
 *    required to preserve behavior. A `.diff(other)` call with no unit
 *    argument defaults to milliseconds (dayjs's own default) — confirmed,
 *    not assumed.
 *  - Day.js has no core-library timezone type without the `dayjs/plugin/timezone`
 *    plugin. FIXED (Milestone 11): `dayjs(seed).tz(zone)` used to rewrite
 *    through `Temporal.ZonedDateTime.from(seed).withTimeZone(zone)` (same
 *    bracketed-zone gap documented for Luxon's `.setZone`), which threw for
 *    essentially any realistic seed. Now rewrites through
 *    `Temporal.Instant.from(seed).toZonedDateTimeISO(zone)` instead, which
 *    only needs an offset — fixing every offset-bearing seed; an offset-less
 *    seed still throws (same reasoning as Moment's unmapped `.local()`: this
 *    tool never guesses the system timezone). Bare `.utc()` has
 *    no mapping attempted (falls through to the generic "no mapping yet"
 *    manual-review message): unlike `.tz(zone)`, mapping it correctly would
 *    need to pick between an Instant- or ZonedDateTime-shaped result
 *    depending on what the classifier guessed, which isn't a single rename.
 *  - `.toISOString()`/`.toJSON()`/`.toString()`/`.toDate()`/`.calendar(...)`
 *    (and any `.add`/`.subtract`/`.diff` unit this adapter doesn't
 *    recognize, e.g. `quarter` — Temporal's Duration has no quarter unit)
 *    all fall through to the generic "no mapping yet" manual-review
 *    message rather than being guessed at.
 *  - Milestone 15: `.startOf('day'|'month'|'year')` is now gated and translated
 *    via `.with({...})` — confirmed to zero fields exactly like Moment's
 *    `.startOf`, same scope (day/month/year only; `'week'` is
 *    locale-dependent, deliberately out of scope). `.endOf(...)` is still
 *    never translated, for the same reason Moment's/date-fns's adapters
 *    don't attempt it either (see their own header comments).
 *  - Milestone 15: `dayjs.tz(date, zone)` (the STATIC two-argument form,
 *    found via `examples/dayjs-zenith-admin`) is recognized as its own
 *    shape, not misreported as "no constructor call." Confirmed by direct
 *    probing to have DIFFERENT semantics from the chained
 *    `dayjs(date).tz(zone)` form above — it's wall-clock-*reinterpreting*
 *    (treats `date`'s naive fields as local time in `zone`, discarding any
 *    offset/`Z` of its own), not instant-preserving. Only mapped when
 *    `date` is a string literal with no offset/`Z` of its own (the one case
 *    confirmed statically safe); a non-literal `date` (the common
 *    real-world case) or a literal that does carry an offset/`Z` stays
 *    manual review rather than risk a silently wrong or throwing rewrite.
 *    Only the two-argument form is mapped: `dayjs.tz(date, format, zone)`
 *    (a THIRD argument, an explicit parse format) is explicitly rejected by
 *    an `args.length !== 2` check — found via `examples/dayjs-zenith-admin`
 *    that a naive two-element destructure would silently treat the middle
 *    `format` argument as if it were `zone`, a real bug caught before
 *    shipping, not a hypothetical one.
 *  - Milestone 16: `.isBefore`/`.isAfter`/`.isSame` (non-mutating comparisons —
 *    confirmed identical semantics to Moment's, which already had this
 *    mapping) translate through the relevant Temporal type's static
 *    `.compare(...)` method, never a bare operator — Temporal throws on
 *    implicit `<`/`>` (the Milestone 10 cross-cutting fix). `.isSame(other,
 *    unit)`'s 2-arg granularity form has different semantics than equality
 *    and isn't translated. The Classifier (Milestone 16) now recognizes a
 *    trailing `.isBefore`/`.isAfter`/`.isSame` as the same kind of signal a
 *    bare `<`/`>` comparison already was — found by auditing real AMBIGUOUS
 *    sites in `examples/dayjs-zenith-admin` (11 `.isBefore`/11 `.isAfter`
 *    sites, none of which this adapter could map before this).
 */
import type {
  CallChainLink,
  Classification,
  LibraryAdapter,
  MappingResult,
  ParsedCallChain,
  TemporalType,
} from '@temporal-migrate/core';
import { buildDayjsValidationCases, getDayjsValidationGlobals } from './battery.js';
import { translateFormat } from './formatTokens.js';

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

const COMPARE_CONSTRUCTOR: Partial<Record<TemporalType, string>> = {
  Instant: 'Temporal.Instant.compare',
  ZonedDateTime: 'Temporal.ZonedDateTime.compare',
  PlainDate: 'Temporal.PlainDate.compare',
  PlainDateTime: 'Temporal.PlainDateTime.compare',
  PlainTime: 'Temporal.PlainTime.compare',
};

// Zero-arg method calls that rename directly to a same-meaning Temporal
// property. Deliberately excludes 'date' and 'day' — see buildRewrite,
// which wraps those two instead of a bare rename (index-base/field shift).
const FIELD_GETTER_RENAME: Record<string, string> = {
  year: 'year',
  hour: 'hour',
  minute: 'minute',
  second: 'second',
  millisecond: 'millisecond',
};

// dayjs's unit strings, normalized to Temporal's Duration-like plural keys.
// Case-sensitive on purpose: lowercase 'm' is minute, uppercase 'M' is month.
// 'quarter'/'quarters'/'Q' is deliberately absent — Temporal's Duration has
// no quarter unit, and quarter = 3 months isn't a safe mechanical rename.
const UNIT_TO_DURATION_KEY: Record<string, string> = {
  year: 'years',
  years: 'years',
  y: 'years',
  month: 'months',
  months: 'months',
  M: 'months',
  week: 'weeks',
  weeks: 'weeks',
  w: 'weeks',
  day: 'days',
  days: 'days',
  d: 'days',
  hour: 'hours',
  hours: 'hours',
  h: 'hours',
  minute: 'minutes',
  minutes: 'minutes',
  m: 'minutes',
  second: 'seconds',
  seconds: 'seconds',
  s: 'seconds',
  millisecond: 'milliseconds',
  milliseconds: 'milliseconds',
  ms: 'milliseconds',
};

const METHOD_MAP: Record<string, (args: string[]) => string> = {
  tz: (args) => `withTimeZone(${args.join(', ')})`,
};

function stripQuotes(text: string): string {
  return text.replace(/^['"]|['"]$/g, '');
}

/**
 * Every lookup table above is a plain object literal keyed by text scanned
 * out of real source (a method name, a unit string) — never a closed enum
 * this adapter controls. Plain objects inherit `Object.prototype`, so a
 * bare `table[key]` for a key like `'valueOf'`/`'toString'`/`'constructor'`
 * silently returns the INHERITED built-in function instead of `undefined`
 * (confirmed: `({}).valueOf` is `[Function: valueOf]`, not `undefined`) —
 * real code calling `.valueOf()`/`.toString()` on a dayjs value (both
 * extremely common) would otherwise splice that function's stringified
 * source directly into the rewritten output. `Object.hasOwn` guards
 * against the whole prototype-chain class of key, not just those two.
 */
function safeLookup<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

// Milestone 17: .diff(...)'s calendar-based units (years/months/weeks/days)
// need a real calendar anchor (a PlainDate/PlainDateTime/ZonedDateTime) as
// Duration's `relativeTo` — confirmed directly (against adapter-moment's
// identical shape): passing an Instant as `relativeTo` throws ("Missing
// year"), so the Instant-anchored .diff(...) rewrite below can only ever
// safely cover the exact-time units, where `relativeTo` isn't needed at
// all — same restriction as adapter-moment's EXACT_TIME_DURATION_KEYS.
const EXACT_TIME_DURATION_KEYS = new Set(['hours', 'minutes', 'seconds', 'milliseconds']);

/**
 * Resolves .diff(...)'s own argument into a Temporal.Instant-typed
 * expression, without any cross-site lookup — see adapter-moment's
 * identically-shaped resolveDiffOperand for the full reasoning (recognizes
 * `Date.now()`/`new Date()`, and an inline `dayjs()`/`dayjs(<arg>)` call
 * whose own argument contains no nested parentheses; declines everything
 * else, including bare identifiers, pending a real cross-site resolution
 * pass).
 */
function resolveDiffOperand(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === 'Date.now()' || trimmed === 'new Date()') {
    return 'Temporal.Now.instant()';
  }
  const inlineMatch = /^dayjs\(([^()]*)\)$/.exec(trimmed);
  if (inlineMatch) {
    const arg = inlineMatch[1]!.trim();
    return arg.length === 0 ? 'Temporal.Now.instant()' : `Temporal.Instant.from(${arg})`;
  }
  return undefined;
}

// Milestone 15: confirmed by direct probing that dayjs's .startOf(unit)
// zeroes fields exactly like Moment's — the same STARTOF_SUPPORTED_UNITS
// scope (day/month/year only; 'week' is locale-dependent, deliberately out
// of scope here too) and the same .with({...}) translation adapter-moment
// already validated.
const STARTOF_SUPPORTED_UNITS: Record<string, string> = {
  day: 'day',
  month: 'month',
  year: 'year',
};

/** `.startOf('day'|'month'|'year')` -> `.with({...})`, zeroing every field below the given unit. */
function translateStartOf(
  usageSiteId: string,
  receiverExpr: string,
  args: string[],
  guess: TemporalType,
): { ok: true; expr: string } | { ok: false; result: MappingResult } {
  const [unitArgRaw] = args;
  if (unitArgRaw === undefined) {
    return { ok: false, result: manualReview(usageSiteId, '.startOf(...) needs a unit argument') };
  }
  const unit = stripQuotes(unitArgRaw);
  if (!safeLookup(STARTOF_SUPPORTED_UNITS, unit)) {
    return {
      ok: false,
      result: manualReview(
        usageSiteId,
        `.startOf('${unit}') is not supported — only 'day', 'month', and 'year' are translated`,
      ),
    };
  }
  const hasTime = guess === 'PlainDateTime' || guess === 'ZonedDateTime';
  const timeFields = hasTime ? ', hour: 0, minute: 0, second: 0, millisecond: 0' : '';
  if (unit === 'day') {
    if (!hasTime) {
      return {
        ok: false,
        result: manualReview(
          usageSiteId,
          `.startOf('day') on a ${guess} value has no time fields to zero`,
        ),
      };
    }
    return {
      ok: true,
      expr: `${receiverExpr}.with({ hour: 0, minute: 0, second: 0, millisecond: 0 })`,
    };
  }
  if (unit === 'month') {
    return { ok: true, expr: `${receiverExpr}.with({ day: 1${timeFields} })` };
  }
  return { ok: true, expr: `${receiverExpr}.with({ month: 1, day: 1${timeFields} })` };
}

/** `.add(amount, unit)` / `.subtract(amount, unit)` -> `.add({ <plural-unit>: amount })`. */
function translateAddSubtract(
  usageSiteId: string,
  temporalMethod: 'add' | 'subtract',
  args: string[],
): { ok: true; suffix: string } | { ok: false; result: MappingResult } {
  const [amount, unitArgRaw] = args;
  if (amount === undefined || unitArgRaw === undefined) {
    return {
      ok: false,
      result: manualReview(usageSiteId, `.${temporalMethod}(...) needs both an amount and a unit`),
    };
  }
  const unit = stripQuotes(unitArgRaw);
  const key = safeLookup(UNIT_TO_DURATION_KEY, unit);
  if (!key) {
    return {
      ok: false,
      result: manualReview(usageSiteId, `unsupported .${temporalMethod}(...) unit '${unit}'`),
    };
  }
  return { ok: true, suffix: `${temporalMethod}({ ${key}: ${amount} })` };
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

    if (link.method === 'format') {
      if (i !== links.length - 1) {
        return manualReview(
          usageSiteId,
          '.format(...) must be the final call in the chain to translate',
        );
      }
      const result = translateFormat(text, link.args[0], guess);
      if (!result.ok) return manualReview(usageSiteId, result.reason);
      text = result.expr;
      i += 1;
      continue;
    }

    if ((link.method === 'isBefore' || link.method === 'isAfter') && link.args.length === 1) {
      const compareFn = COMPARE_CONSTRUCTOR[guess];
      if (!compareFn) {
        return manualReview(
          usageSiteId,
          `.${link.method}(...) has no Temporal.compare mapped for ${guess}`,
        );
      }
      const op = link.method === 'isBefore' ? '<' : '>';
      // Parenthesized defensively: this replaces a CallExpression (binds as
      // tightly as any operand, e.g. under a surrounding `!`), but the
      // replacement text is a bare BinaryExpression — unparenthesized, a
      // caller writing `!dt.isBefore(x)` would get `!compareFn(...) < 0`,
      // which parses as `(!compareFn(...)) < 0`, not `!(compareFn(...) < 0)`
      // (ts-morph confirmed this as a genuine, not hypothetical, tree
      // -corruption risk — found via a real `!parsed.isBefore(threshold)`
      // in examples/dayjs-zenith-admin, which crashed before this fix).
      text = `(${compareFn}(${text}, ${link.args[0]}) ${op} 0)`;
      i += 1;
      continue;
    }

    if (link.method === 'isSame') {
      if (link.args.length !== 1) {
        return manualReview(
          usageSiteId,
          '.isSame(other, unit) with a granularity argument has different semantics than equality — needs manual review',
        );
      }
      const compareFn = COMPARE_CONSTRUCTOR[guess];
      if (!compareFn) {
        return manualReview(
          usageSiteId,
          `.isSame(...) has no Temporal.compare mapped for ${guess}`,
        );
      }
      text = `(${compareFn}(${text}, ${link.args[0]}) === 0)`;
      i += 1;
      continue;
    }

    if (link.method === 'month' && link.args.length === 0) {
      text = `(${text}.month - 1)`;
      i += 1;
      continue;
    }

    if (link.method === 'day' && link.args.length === 0) {
      text = `(${text}.dayOfWeek % 7)`;
      i += 1;
      continue;
    }

    if (link.method === 'date' && link.args.length === 0) {
      text += '.day';
      i += 1;
      continue;
    }

    if (link.method === 'add' || link.method === 'subtract') {
      const translated = translateAddSubtract(usageSiteId, link.method, link.args);
      if (!translated.ok) return translated.result;
      text += `.${translated.suffix}`;
      i += 1;
      continue;
    }

    if (link.method === 'diff') {
      const [other, unitArgRaw, floatArgRaw] = link.args;
      if (other === undefined) {
        return manualReview(usageSiteId, '.diff(...) needs at least one argument');
      }
      const unit = unitArgRaw ? stripQuotes(unitArgRaw) : 'millisecond';
      const key = safeLookup(UNIT_TO_DURATION_KEY, unit);
      if (!key) {
        return manualReview(usageSiteId, `unsupported .diff(...) unit '${unit}'`);
      }
      if (!EXACT_TIME_DURATION_KEYS.has(key)) {
        return manualReview(
          usageSiteId,
          `.diff(..., '${unit}') needs a calendar anchor this tool can't safely supply — only exact-time units (hours/minutes/seconds/milliseconds) are translated`,
        );
      }
      const otherExpr = resolveDiffOperand(other);
      if (otherExpr === undefined) {
        return manualReview(
          usageSiteId,
          `.diff(...)'s argument '${other}' isn't a recognized literal ('Date.now()'/'new Date()') or an inline dayjs(...) call — needs manual review`,
        );
      }
      // No relativeTo: confirmed unneeded (and invalid — an Instant can't
      // serve as relativeTo) for exact-time units on an Instant-based
      // Duration (see EXACT_TIME_DURATION_KEYS's comment).
      const totalExpr = `${text}.since(${otherExpr}).total({ unit: '${key}' })`;
      text = floatArgRaw === 'true' ? totalExpr : `Math.trunc(${totalExpr})`;
      i += 1;
      continue;
    }

    const fieldGetterRename =
      link.args.length === 0 ? safeLookup(FIELD_GETTER_RENAME, link.method) : undefined;
    if (fieldGetterRename) {
      text += `.${fieldGetterRename}`;
      i += 1;
      continue;
    }

    if (link.method === 'startOf') {
      const translated = translateStartOf(usageSiteId, text, link.args, guess);
      if (!translated.ok) return translated.result;
      text = translated.expr;
      i += 1;
      continue;
    }

    if (link.method === 'endOf') {
      return manualReview(
        usageSiteId,
        ".endOf(...) is not translated — computing the exact last instant of a period isn't validated with enough confidence to ship yet",
      );
    }

    const mapper = safeLookup(METHOD_MAP, link.method);
    if (!mapper) {
      return manualReview(usageSiteId, `.${link.method}(...) has no dayjs -> Temporal mapping yet`);
    }
    text += `.${mapper(link.args)}`;
    i += 1;
  }

  // Only the root constructor (Temporal.Now.xyz()/Temporal.Xyz.from(...))
  // ever introduces a `Temporal.` reference on its own; isBefore/isAfter/
  // isSame also introduce one via Temporal.<Type>.compare, independent of
  // the root.
  return rewrite(usageSiteId, text, text.includes('Temporal.'));
}

function isQuotedStringLiteral(argText: string): boolean {
  return /^'[^']*'$/.test(argText) || /^"[^"]*"$/.test(argText);
}

/**
 * Milestone 15: confirmed by direct probing that `dayjs.tz(dateStr, zone)`
 * (the STATIC two-argument form) has DIFFERENT semantics from the chained
 * `dayjs(date).tz(zone)` form Milestone 11 already maps — it's wall-clock
 * *reinterpreting* (treats `dateStr`'s naive date-time fields as local time
 * in `zone`, discarding any offset/`Z` the string itself carries), not
 * instant-preserving. Only mapped when the date argument is a string
 * literal with no offset/`Z` of its own — the one case this tool can
 * statically confirm is safe: `Temporal.PlainDateTime.from` throws on a
 * bare `Z` suffix (confirmed), so a literal that DOES carry one, or any
 * non-literal expression this tool can't inspect (the common real-world
 * case — see `examples/dayjs-zenith-admin`), is left for manual review
 * rather than risking a silently wrong or throwing rewrite.
 */
function mapStaticTz(
  usageSiteId: string,
  tzLink: CallChainLink,
  rest: CallChainLink[],
  guess: TemporalType,
): MappingResult {
  // dayjs.tz also has a THREE-argument static form, dayjs.tz(date, format,
  // zone), where the middle argument is an explicit parse format, not the
  // zone — confirmed as a genuinely different call shape this adapter does
  // NOT attempt (parsing `date` against an arbitrary custom format string
  // safely would need its own dedicated translation, the same scope cut
  // already made for dayjs(input, format) and moment(input, format)).
  // Found via examples/dayjs-zenith-admin: a naive `const [dateArg,
  // zoneArg] = tzLink.args` here would silently treat the FORMAT string as
  // the zone argument for this shape — a real, confirmed bug, not
  // hypothetical, caught before shipping by checking args.length first.
  if (tzLink.args.length !== 2) {
    return manualReview(
      usageSiteId,
      tzLink.args.length === 3
        ? 'dayjs.tz(date, format, zone) — the three-argument form with an explicit parse format — is not translated'
        : 'dayjs.tz(date, zone) needs exactly two arguments',
    );
  }
  const [dateArg, zoneArg] = tzLink.args;
  if (dateArg === undefined || zoneArg === undefined) {
    return manualReview(usageSiteId, 'dayjs.tz(date, zone) needs both arguments');
  }
  if (guess !== 'ZonedDateTime') {
    return manualReview(
      usageSiteId,
      `dayjs.tz(date, zone) classified ${guess} has no mapping yet — only ZonedDateTime is supported`,
    );
  }
  if (!isQuotedStringLiteral(dateArg)) {
    return manualReview(
      usageSiteId,
      'dayjs.tz(date, zone) reinterprets the wall-clock fields of `date` as local time in `zone` — a different, non-instant-preserving semantics than dayjs(date).tz(zone) — and this tool can only confirm that is safe for a literal string with no offset/Z of its own, not a variable or expression it cannot inspect',
    );
  }
  const raw = stripQuotes(dateArg);
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(raw)) {
    return manualReview(
      usageSiteId,
      "dayjs.tz(date, zone) discards date's own offset/Z and reinterprets its wall-clock fields as local time in `zone` instead — confirmed surprising behavior this tool won't silently reproduce for a string that carries its own offset",
    );
  }
  return buildRewrite(
    usageSiteId,
    `Temporal.PlainDateTime.from(${dateArg}).toZonedDateTime(${zoneArg})`,
    rest,
    guess,
  );
}

export const dayjsAdapter: LibraryAdapter = {
  libraryName: 'dayjs',
  mutatesInPlace: false,
  formatTokenDialect: 'moment',
  validationCases: buildDayjsValidationCases(),
  getValidationGlobals: getDayjsValidationGlobals,

  mapUsageSite(chain: ParsedCallChain, classification: Classification): MappingResult {
    const guess = classification.guess;
    if (guess === 'AMBIGUOUS') {
      // Precondition violated: the Rewriter must filter AMBIGUOUS sites out
      // before ever calling an adapter.
      return manualReview(chain.usageSiteId, 'classifier marked this usage site AMBIGUOUS');
    }

    if (chain.rootText === 'dayjs') {
      const [firstLink, ...rest] = chain.links;
      if (firstLink?.method === 'tz' && firstLink.args.length >= 1) {
        return mapStaticTz(chain.usageSiteId, firstLink, rest, guess);
      }
      if (!firstLink || firstLink.method !== '') {
        return manualReview(chain.usageSiteId, 'dayjs referenced with no constructor call');
      }
      // Milestone 17: a chain classified Duration purely because it's
      // terminated by .diff(...) has no Temporal "Duration" constructor to
      // build the ROOT from — .diff(...) itself produces the Duration, but
      // the receiver being diffed needs its own anchor type. .diff(...) is
      // fundamentally an epoch-based operation in dayjs (same reasoning,
      // confirmed the same way, as adapter-moment's identical fix), so the
      // root is anchored as an Instant regardless of the overall Duration
      // guess, and the .diff(...) link handler below produces the actual
      // Duration from there.
      const rootGuess: TemporalType =
        guess === 'Duration' && rest[0]?.method === 'diff' ? 'Instant' : guess;
      if (firstLink.args.length === 0) {
        const ctor = NOW_CONSTRUCTOR[rootGuess];
        if (!ctor) {
          return manualReview(
            chain.usageSiteId,
            `no Temporal.Now constructor mapped for ${rootGuess}`,
          );
        }
        return buildRewrite(chain.usageSiteId, ctor, rest, rootGuess);
      }
      if (firstLink.args.length === 1) {
        // Milestone 11: dayjs(seed).tz(zone), classified ZonedDateTime, no
        // longer rewrites through ZonedDateTime.from(seed).withTimeZone(zone)
        // (which demands a bracketed zone the seed never has) — parse as an
        // Instant (only needs an offset) and attach the zone via
        // toZonedDateTimeISO instead. See this file's header comment.
        if (rootGuess === 'ZonedDateTime' && rest[0]?.method === 'tz') {
          const [zoneLink, ...afterZone] = rest;
          const newRoot = `Temporal.Instant.from(${firstLink.args[0]}).toZonedDateTimeISO(${zoneLink!.args.join(', ')})`;
          return buildRewrite(chain.usageSiteId, newRoot, afterZone, rootGuess);
        }
        const ctor = FROM_CONSTRUCTOR[rootGuess];
        if (!ctor) {
          return manualReview(
            chain.usageSiteId,
            `no Temporal .from constructor mapped for ${rootGuess}`,
          );
        }
        const newRoot = `${ctor}(${firstLink.args[0]})`;
        return buildRewrite(chain.usageSiteId, newRoot, rest, rootGuess);
      }
      return manualReview(
        chain.usageSiteId,
        'dayjs(...) called with a custom format/locale/strict argument — needs manual review',
      );
    }

    // A plain variable/expression: assume it already holds a Temporal value
    // from its own (independently rewritten) origin site, and translate
    // only the remaining method links.
    return buildRewrite(chain.usageSiteId, chain.rootText, chain.links, guess);
  },
};
