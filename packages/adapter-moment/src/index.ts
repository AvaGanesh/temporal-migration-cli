/**
 * Module 3-for-Moment — Moment adapter (Milestone 7 scope).
 *
 * Mirrors adapter-dayjs's shape, but Moment's defining characteristic is
 * what the other two adapters never had to deal with: almost every
 * date-manipulation method MUTATES the receiver in place and returns the
 * SAME object (confirmed by running real `moment`, not assumed — `a.add(1,
 * 'day') === a`). Temporal has no mutating equivalent at all, so faithfully
 * preserving behavior depends on how a mutating call's result is used:
 *
 *  - `a.add(1, 'day');` as a bare statement (result discarded) — rewriting
 *    to Temporal's immutable `.add()` and dropping the result would
 *    silently lose the mutation entirely.
 *  - `a = a.add(1, 'day');` — Moment's own idiom for "I know this
 *    mutates." Maps cleanly onto Temporal's immutable style.
 *  - Assigned to a different variable, returned, or chained further — the
 *    original receiver could still be read elsewhere expecting the
 *    mutation's effect (moment's real aliasing semantics). Detecting that
 *    needs real dataflow analysis, which this project has deliberately
 *    never built (see core's `ResultUsage` type and the Coherence
 *    checker's own docs, which make the same call for a different reason).
 *
 * `ParsedCallChain.resultUsage` (Milestone 7, core) captures exactly the
 * first two cases from the AST alone; `MUTATING_METHODS` membership + that
 * flag together gate every mutating method below. Everything else (reads:
 * `.format`, `.diff`, `.isBefore`/`.isAfter`/`.isSame`, getter-form
 * `.year()` etc.) is unconditionally safe, exactly like adapter-dayjs.
 *
 * Other things confirmed by probing real `moment`, not assumed:
 *  - `.year()`/`.month()`/`.date()`/`.day()`/`.hour()`/etc. are the exact
 *    same overloaded getter-when-called-with-no-args /
 *    setter-when-called-with-one-arg methods as Day.js (Day.js's API was
 *    explicitly modeled on Moment's) — same zero-indexed `.month()`, same
 *    `.date()` (day of month) vs `.day()` (weekday) distinction, same
 *    `(x.dayOfWeek % 7)` translation. See adapter-dayjs's index.ts for why
 *    that's an exact translation, not a guess.
 *  - `.diff(other, unit, float?)` truncates toward zero by default, exactly
 *    like Day.js's `.diff` — same `Math.trunc(...)` + explicit `relativeTo`
 *    treatment (Luxon's adapter never needed `relativeTo`; Day.js's battery
 *    caught that bug before it shipped — same fix applies here).
 *  - `.clone()` (no args) is Moment's own workaround for its mutation —
 *    `a.clone().add(1, 'day')` operates on an independent copy. Temporal
 *    values are already immutable, so `.clone()` is simply dropped: it
 *    contributes nothing to the rewritten text.
 *  - `.utc()`/`.local()` MUTATE (unlike Day.js's immutable `.tz()`) —
 *    confirmed, not assumed. `.utc()` is gated the same way as `.add`;
 *    `.local()` has no mapping attempted (dynamic "system timezone" is a
 *    different, unscoped risk).
 *  - `.startOf(unit)`/`.endOf(unit)` mutate too. Only `.startOf('day'
 *    |'month'|'year')` is translated (via `.with({...})`, gated); `.endOf`
 *    is never translated — computing the exact last instant of a period
 *    (month-length, leap years, the `.999` millisecond boundary) is a
 *    harder, separately-riskier translation problem than the mutation
 *    question this milestone is about, and wasn't validated enough here to
 *    ship with confidence.
 *  - `.isBefore`/`.isAfter`/`.isSame` are non-mutating comparisons.
 *    Temporal objects throw on implicit `<`/`>` (`valueOf` is disallowed by
 *    design) — confirmed for Instant, PlainDate, and ZonedDateTime alike —
 *    so these translate through the type's static `.compare(...)` method,
 *    never a bare operator. `.isSame(other, unit)` (2-arg granularity
 *    form) has different semantics than equality and isn't translated.
 *  - `.set(unit, value)` single-field form is gated and translated via
 *    `.with({...})`; the unit `'day'`/`'days'` (ambiguous with weekday) and
 *    the object-literal multi-field form are both left as manual review.
 *  - `.toDate`/`.valueOf`/`.unix`/`.toISOString`/`.toJSON`/`.toString`/
 *    `.calendar(...)` all fall through to the generic "no mapping yet"
 *    message — same scope cut adapter-dayjs made for its equivalents.
 *
 * Known, NOT NEW, inherited gap: a bare `a < b` comparison (as opposed to
 * `.isBefore`/`.isAfter`) is classified via the Classifier's existing
 * relational-operator heuristic and left as a bare `<`/`>` operator around
 * the rewritten operands — which throws at runtime on Temporal values for
 * the same reason `.isBefore` needs `.compare(...)` instead. This already
 * affects adapter-luxon's and adapter-dayjs's shipped Instant fixtures too;
 * it's a Rewriter-level limitation (it has never rewritten a *surrounding*
 * operator, only the matched chain node itself), not something new here,
 * and deliberately left for its own dedicated fix across all three
 * adapters at once rather than patched piecemeal.
 */
import type {
  CallChainLink,
  Classification,
  LibraryAdapter,
  MappingResult,
  ParsedCallChain,
  ResultUsage,
  TemporalType,
} from '@temporal-migrate/core';
import { buildMomentValidationCases, getMomentValidationGlobals } from './battery.js';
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

// Zero-arg GETTER-form calls (no args) that rename directly to a
// same-meaning Temporal property. 'date' and 'day' are excluded — see
// buildRewrite, which wraps those two instead of a bare rename.
const FIELD_GETTER_RENAME: Record<string, string> = {
  year: 'year',
  hour: 'hour',
  minute: 'minute',
  second: 'second',
  millisecond: 'millisecond',
};

// Moment's unit strings, normalized to Temporal's Duration-like plural
// keys — used by .add/.subtract/.diff. Case-sensitive on purpose:
// lowercase 'm' is minute, uppercase 'M' is month. 'quarter'/'quarters'/'Q'
// is deliberately absent — same reasoning as adapter-dayjs.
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

// Moment's unit strings as used by .set(unit, value) — a single CALENDAR
// FIELD name, not a duration. Deliberately excludes 'day'/'days' (weekday,
// ambiguous with day-of-month — same reasoning as the .day(n) setter
// below) and any plugin-only/less-common alias.
const SET_UNIT_TO_FIELD: Record<
  string,
  'year' | 'month' | 'day' | 'hour' | 'minute' | 'second' | 'millisecond'
> = {
  year: 'year',
  years: 'year',
  y: 'year',
  month: 'month',
  months: 'month',
  M: 'month',
  date: 'day',
  dates: 'day',
  D: 'day',
  hour: 'hour',
  hours: 'hour',
  h: 'hour',
  minute: 'minute',
  minutes: 'minute',
  m: 'minute',
  second: 'second',
  seconds: 'second',
  s: 'second',
  millisecond: 'millisecond',
  milliseconds: 'millisecond',
  ms: 'millisecond',
};

// Every method that mutates the receiver in place. Read-only methods
// (format/diff/isBefore/isAfter/isSame/getter-form field reads) are never
// in this set, and are always safe regardless of resultUsage.
const MUTATING_METHODS = new Set(['add', 'subtract', 'set', 'startOf', 'endOf', 'utc', 'local']);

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
 * real code calling `.valueOf()`/`.toString()` on a moment value (both
 * extremely common) would otherwise splice that function's stringified
 * source directly into the rewritten output. `Object.hasOwn` guards
 * against the whole prototype-chain class of key, not just those two.
 */
function safeLookup<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

// .diff(...)'s calendar-based units (years/months/weeks/days) need a real
// calendar anchor (a PlainDate/PlainDateTime/ZonedDateTime) as Duration's
// `relativeTo` — confirmed directly: passing an Instant as `relativeTo`
// throws ("Missing year"), so Milestone 17's Instant-anchored .diff(...)
// rewrite (see buildRewrite) can only ever safely cover the exact-time
// units below, where `relativeTo` isn't needed or valid at all.
const EXACT_TIME_DURATION_KEYS = new Set(['hours', 'minutes', 'seconds', 'milliseconds']);

/**
 * Resolves .diff(...)'s own argument into a Temporal.Instant-typed
 * expression, WITHOUT any cross-site lookup (this adapter only ever sees
 * one usage site at a time — see mapUsageSite's MappingResult signature).
 * Only recognizes shapes that need no information beyond their own text:
 *  - `Date.now()` / `new Date()` (bare, no-arg): both exactly mean "now",
 *    the same meaning as moment()'s own NOW_CONSTRUCTOR mapping.
 *  - `moment()` (bare) or `moment(<arg>)` where `<arg>` itself contains no
 *    parentheses: reuses the exact same FROM_CONSTRUCTOR/NOW_CONSTRUCTOR
 *    assumption already relied on for this chain's own root — not a new
 *    assumption. A nested-call argument (e.g. `moment(new Date(x))`) is
 *    deliberately excluded: `Temporal.Instant.from(new Date(x))` was never
 *    validated against a raw `Date` object argument, so this declines
 *    rather than guess (confirmed via examples/moment-rocketchat: real
 *    `moment(new Date(agentLastMessage.ts))` .diff(...) arguments exist).
 * Anything else (a bare identifier, any other expression) is left
 * unresolved — safely declining, exactly as every .diff(...) site already
 * did before this rule existed, pending a real cross-site resolution pass
 * (same heuristic resolveComparisonRewrites already uses for bare `<`/`>`).
 */
function resolveDiffOperand(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === 'Date.now()' || trimmed === 'new Date()') {
    return 'Temporal.Now.instant()';
  }
  const inlineMatch = /^moment\(([^()]*)\)$/.exec(trimmed);
  if (inlineMatch) {
    const arg = inlineMatch[1]!.trim();
    return arg.length === 0 ? 'Temporal.Now.instant()' : `Temporal.Instant.from(${arg})`;
  }
  return undefined;
}

function isMutationSafe(resultUsage: ResultUsage | undefined): boolean {
  return resultUsage === 'reassigned-same-name';
}

function mutationGuard(
  usageSiteId: string,
  method: string,
  resultUsage: ResultUsage | undefined,
): MappingResult | undefined {
  if (isMutationSafe(resultUsage)) return undefined;
  const reason =
    resultUsage === 'discarded'
      ? `.${method}(...) mutates in place and its result here is discarded as a bare statement — rewriting to Temporal's immutable equivalent would silently drop the mutation`
      : `.${method}(...) mutates in place, and its result isn't reassigned back to the same variable — the original receiver could still be read elsewhere expecting the mutation's effect, which needs manual review rather than a guess`;
  return manualReview(usageSiteId, reason);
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

function buildRewrite(
  usageSiteId: string,
  rootText: string,
  links: CallChainLink[],
  guess: TemporalType,
  resultUsage: ResultUsage | undefined,
): MappingResult {
  let text = rootText;
  let i = 0;

  while (i < links.length) {
    const link = links[i];
    const isLast = i === links.length - 1;

    if (link.method === 'clone' && link.args.length === 0) {
      // Temporal values are already immutable; cloning one is a no-op.
      i += 1;
      continue;
    }

    if (link.method === 'format') {
      if (!isLast) {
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
          `.diff(...)'s argument '${other}' isn't a recognized literal ('Date.now()'/'new Date()') or an inline moment(...) call — needs manual review`,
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

    const fieldGetterRename =
      link.args.length === 0 ? safeLookup(FIELD_GETTER_RENAME, link.method) : undefined;
    if (fieldGetterRename) {
      text += `.${fieldGetterRename}`;
      i += 1;
      continue;
    }

    // Everything past this point is a mutating method: gate on resultUsage first.
    if (MUTATING_METHODS.has(link.method)) {
      const blocked = mutationGuard(usageSiteId, link.method, resultUsage);
      if (blocked) return blocked;
    }

    if (link.method === 'add' || link.method === 'subtract') {
      const translated = translateAddSubtract(usageSiteId, link.method, link.args);
      if (!translated.ok) return translated.result;
      text += `.${translated.suffix}`;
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

    if (link.method === 'utc' && link.args.length === 0) {
      text += ".withTimeZone('UTC')";
      i += 1;
      continue;
    }

    if (link.method === 'local') {
      return manualReview(
        usageSiteId,
        '.local() is not translated — mapping to the dynamic system timezone is unscoped for this milestone',
      );
    }

    if (
      (link.method === 'year' ||
        link.method === 'month' ||
        link.method === 'date' ||
        link.method === 'hour' ||
        link.method === 'minute' ||
        link.method === 'second' ||
        link.method === 'millisecond') &&
      link.args.length === 1
    ) {
      const field = link.method === 'date' ? 'day' : link.method;
      const value = link.method === 'month' ? `${link.args[0]} + 1` : link.args[0]!;
      text += `.with({ ${field}: ${value} })`;
      i += 1;
      continue;
    }

    if (link.method === 'day' && link.args.length === 1) {
      return manualReview(
        usageSiteId,
        '.day(n) sets the weekday by shifting the date within the current week — not a simple field write, needs manual review',
      );
    }

    if (link.method === 'set') {
      const [unitArgRaw, value] = link.args;
      if (unitArgRaw === undefined || value === undefined) {
        return manualReview(
          usageSiteId,
          '.set({...}) object-literal form is not translated — only .set(unit, value) is',
        );
      }
      const unit = stripQuotes(unitArgRaw);
      const field = safeLookup(SET_UNIT_TO_FIELD, unit);
      if (!field) {
        return manualReview(
          usageSiteId,
          `.set('${unit}', ...) is not translated — unsupported or ambiguous unit`,
        );
      }
      const adjustedValue = field === 'month' ? `${value} + 1` : value;
      text += `.with({ ${field}: ${adjustedValue} })`;
      i += 1;
      continue;
    }

    return manualReview(usageSiteId, `.${link.method}(...) has no moment -> Temporal mapping yet`);
  }

  // Only the root constructor (Temporal.Now.xyz()/Temporal.Xyz.from(...))
  // ever introduces a `Temporal.` reference on its own; isBefore/isAfter/
  // isSame also introduce one via Temporal.<Type>.compare, independent of
  // the root.
  return rewrite(usageSiteId, text, text.includes('Temporal.'));
}

export const momentAdapter: LibraryAdapter = {
  libraryName: 'moment',
  mutatesInPlace: true,
  formatTokenDialect: 'moment',
  validationCases: buildMomentValidationCases(),
  getValidationGlobals: getMomentValidationGlobals,

  mapUsageSite(chain: ParsedCallChain, classification: Classification): MappingResult {
    const guess = classification.guess;
    if (guess === 'AMBIGUOUS') {
      // Precondition violated: the Rewriter must filter AMBIGUOUS sites out
      // before ever calling an adapter.
      return manualReview(chain.usageSiteId, 'classifier marked this usage site AMBIGUOUS');
    }

    if (chain.rootText === 'moment') {
      const [firstLink, ...rest] = chain.links;
      if (!firstLink || firstLink.method !== '') {
        return manualReview(chain.usageSiteId, 'moment referenced with no constructor call');
      }
      // Milestone 17: a chain classified Duration purely because it's
      // terminated by .diff(...) has no Temporal "Duration" constructor to
      // build the ROOT from — .diff(...) itself produces the Duration, but
      // the receiver being diffed needs its own anchor type. .diff(...) is
      // fundamentally an epoch-based operation in moment (confirmed:
      // moment(x).diff(y) depends only on each side's underlying instant,
      // never on timezone/display mode), so the root is anchored as an
      // Instant regardless of the overall Duration guess, and the .diff(
      // ...) link handler below produces the actual Duration from there.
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
        return buildRewrite(chain.usageSiteId, ctor, rest, rootGuess, chain.resultUsage);
      }
      if (firstLink.args.length === 1) {
        const ctor = FROM_CONSTRUCTOR[rootGuess];
        if (!ctor) {
          return manualReview(
            chain.usageSiteId,
            `no Temporal .from constructor mapped for ${rootGuess}`,
          );
        }
        const newRoot = `${ctor}(${firstLink.args[0]})`;
        return buildRewrite(chain.usageSiteId, newRoot, rest, rootGuess, chain.resultUsage);
      }
      return manualReview(
        chain.usageSiteId,
        'moment(...) called with a custom format/locale/strict argument — needs manual review',
      );
    }

    // A plain variable/expression: assume it already holds a Temporal value
    // from its own (independently rewritten) origin site, and translate
    // only the remaining method links.
    return buildRewrite(chain.usageSiteId, chain.rootText, chain.links, guess, chain.resultUsage);
  },
};
