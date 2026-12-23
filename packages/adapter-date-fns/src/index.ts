/**
 * Module 3-for-date-fns — date-fns adapter (Milestone 9 scope).
 *
 * date-fns is structurally different from every other adapter here: it's
 * **functional, not fluent** — `addDays(date, 7)`, never `date.addDays(7)`.
 * There is no object to chain methods off of; every operation is its own
 * top-level function, imported by name, with the date passed as an
 * argument. Confirmed by tracing `parseCallChain`'s actual behavior (not
 * assumed): a bare call like `addDays(d, 7)` decomposes to
 * `rootText: 'addDays'` with a single link `{ method: '', args: [d, 7] }`
 * — the exact same "bare call" shape `parseCallChain` already uses for
 * `dayjs()`/`moment()`'s own constructor calls. That meant dispatching on
 * the FUNCTION NAME itself (via `chain.rootText`) needed zero core changes
 * — the existing convention already fit.
 *
 * date-fns is also **fully immutable** — every function returns a new
 * `Date`, confirmed by running real `date-fns` (`addDays(d, 1) !== d` and
 * `d` itself is untouched). Unlike Moment, there is no mutation-safety
 * question here at all; `chain.resultUsage` is never consulted.
 *
 * The biggest real consequence of the functional style isn't in this
 * adapter, though — it's in the Classifier (deliberately left untouched,
 * same policy as every adapter since Milestone 5). The Classifier's rules
 * are all text patterns built around dot-chains: `.diff(`, `.setZone(`,
 * a literal `.year` substring, `variable.propertyName` for the
 * "chained-call" flow signal. None of those patterns can ever match
 * `differenceInDays(a, b)`, `getYear(d)`, or any other date-fns call —
 * there's no dot before the name. In practice this means almost the ONLY
 * way a date-fns usage site reaches a confident classification through
 * the real Scanner+Classifier pipeline is the relational-comparison path
 * (`a < b`) already used by every other adapter's fixture 02 — field
 * access and duration signals are structurally invisible to the
 * Classifier for this library. Everything this adapter maps below is
 * still verified via direct unit tests and the differential-execution
 * battery; it's the end-to-end *fixture* coverage that's necessarily
 * thinner, through no fault of the mapping table itself.
 *
 * Other things confirmed by probing real `date-fns` + `temporal-polyfill`,
 * not assumed:
 *  - `getMonth(d)` is zero-indexed (0 = January); `setMonth(d, n)` writes
 *    it the same way. Both need the same `+ 1` / `- 1` adjustment Day.js's
 *    and Moment's `.month()` need.
 *  - `getDate(d)` (day of month) is Temporal's `.day` — a rename.
 *    `getDay(d)` is the WEEKDAY (0=Sun..6=Sat) — translates via
 *    `(x.dayOfWeek % 7)`, the same exact (not approximate) relationship
 *    Day.js's and Moment's adapters already established.
 *  - `differenceInX` (exact, time-aware) truncates toward zero — same
 *    `Math.trunc(...)` + explicit `relativeTo` treatment already needed
 *    for Day.js/Moment. `differenceInCalendarX` is a DIFFERENT function
 *    with different semantics (ignores time-of-day entirely, counts
 *    calendar units directly): `differenceInCalendarMonths` is plain
 *    `(a.year - b.year) * 12 + (a.month - b.month)` arithmetic, not a
 *    `.since()` call at all — confirmed by a case where the two disagree
 *    (Jan 20 -> Mar 10 is 1 *exact* month but 2 *calendar* months).
 *  - `isBefore`/`isAfter`/`isEqual` translate through the relevant
 *    Temporal type's static `.compare(...)` method, never a bare operator
 *    — same reason as Moment's adapter (Temporal throws on implicit
 *    `<`/`>`; see adapter-moment's README gap for the cross-cutting
 *    detail). `isSameDay` compares calendar dates only, via `.equals(...)`
 *    on each side's `.toPlainDate()`.
 *  - `startOfDay`/`startOfMonth`/`startOfYear` translate via `.with({...})`,
 *    always safe (immutable, no gating needed). `endOf*` is never
 *    translated — same reasoning as Moment's adapter: computing the exact
 *    last instant of a period is a harder, separately-riskier problem
 *    than anything else in this milestone, and wasn't validated with
 *    enough confidence to ship.
 *  - `differenceInCalendarWeeks`, `setDay` (shifts the date within the
 *    week, not a simple field write), `parse` (custom format string,
 *    like Moment's/Day.js's multi-arg constructor), and anything else not
 *    explicitly listed fall through to the generic "no mapping yet"
 *    manual-review message.
 */
import type {
  CallChainLink,
  Classification,
  LibraryAdapter,
  MappingResult,
  ParsedCallChain,
  TemporalType,
} from '@temporal-migrate/core';
import { buildDateFnsValidationCases, getDateFnsValidationGlobals } from './battery.js';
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

type Field = 'year' | 'month' | 'day' | 'hour' | 'minute' | 'second' | 'millisecond';

// getX(d) -> a bare rename. getMonth/getDate/getDay are handled specially
// (index shift / key rename / weekday-%-7) and deliberately excluded here.
const GET_FUNCTIONS: Record<string, Field> = {
  getYear: 'year',
  getHours: 'hour',
  getMinutes: 'minute',
  getSeconds: 'second',
  getMilliseconds: 'millisecond',
};

// setX(d, v) -> .with({ field: v }). setMonth is handled specially (+1);
// setDate renames to 'day'; setDay (weekday) is deliberately excluded.
const SET_FUNCTIONS: Record<string, Field> = {
  setYear: 'year',
  setHours: 'hour',
  setMinutes: 'minute',
  setSeconds: 'second',
  setMilliseconds: 'millisecond',
};

const DURATION_KEY_BY_UNIT_SUFFIX: Record<string, string> = {
  Years: 'years',
  Months: 'months',
  Weeks: 'weeks',
  Days: 'days',
  Hours: 'hours',
  Minutes: 'minutes',
  Seconds: 'seconds',
  Milliseconds: 'milliseconds',
};

/**
 * GET_FUNCTIONS/SET_FUNCTIONS/DURATION_KEY_BY_UNIT_SUFFIX are plain object
 * literals keyed by text derived from a scanned function name — in
 * practice always a real date-fns export (the Scanner only ever captures
 * `fnName` from an identifier actually imported `from 'date-fns'`), unlike
 * the chaining adapters (Luxon/Day.js/Moment) where any JS built-in method
 * name is reachable. Still guarded here for the same reason and the same
 * fix cost: a plain object inherits `Object.prototype`, so a bare
 * `table[key]` for `'valueOf'`/`'toString'`/`'constructor'` would silently
 * return the INHERITED built-in function instead of `undefined`.
 */
function safeLookup<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

function addSubDurationKey(fnName: string, prefix: 'add' | 'sub'): string | undefined {
  if (!fnName.startsWith(prefix)) return undefined;
  return safeLookup(DURATION_KEY_BY_UNIT_SUFFIX, fnName.slice(prefix.length));
}

function differenceInDurationKey(fnName: string): string | undefined {
  if (!fnName.startsWith('differenceIn') || fnName.startsWith('differenceInCalendar')) {
    return undefined;
  }
  return safeLookup(DURATION_KEY_BY_UNIT_SUFFIX, fnName.slice('differenceIn'.length));
}

function translateStartOf(
  usageSiteId: string,
  fnName: string,
  receiverExpr: string,
  guess: TemporalType,
): MappingResult {
  const hasTime = guess === 'PlainDateTime' || guess === 'ZonedDateTime';
  const timeFields = hasTime ? ', hour: 0, minute: 0, second: 0, millisecond: 0' : '';
  if (fnName === 'startOfDay') {
    if (!hasTime)
      return manualReview(
        usageSiteId,
        `${fnName}(...) on a ${guess} value has no time fields to zero`,
      );
    return rewrite(
      usageSiteId,
      `${receiverExpr}.with({ hour: 0, minute: 0, second: 0, millisecond: 0 })`,
      false,
    );
  }
  if (fnName === 'startOfMonth') {
    return rewrite(usageSiteId, `${receiverExpr}.with({ day: 1${timeFields} })`, false);
  }
  return rewrite(usageSiteId, `${receiverExpr}.with({ month: 1, day: 1${timeFields} })`, false);
}

/** Convert a receiver expression to its calendar-date-only form, for calendar-unit comparisons. */
function toPlainDateExpr(
  usageSiteId: string,
  receiverExpr: string,
  guess: TemporalType,
): { ok: true; expr: string } | { ok: false; result: MappingResult } {
  if (guess === 'PlainDate') return { ok: true, expr: receiverExpr };
  if (guess === 'PlainDateTime' || guess === 'ZonedDateTime') {
    return { ok: true, expr: `${receiverExpr}.toPlainDate()` };
  }
  return {
    ok: false,
    result: manualReview(usageSiteId, `no calendar date to extract from a ${guess} value`),
  };
}

function buildRewrite(
  usageSiteId: string,
  fnName: string,
  args: string[],
  guess: TemporalType,
): MappingResult {
  if (fnName === 'format') {
    const result = translateFormat(args[0] ?? '', args[1], guess);
    if (!result.ok) return manualReview(usageSiteId, result.reason);
    return rewrite(usageSiteId, result.expr, result.expr.includes('Temporal.'));
  }

  const addKey = addSubDurationKey(fnName, 'add');
  if (addKey) {
    const [date, amount] = args;
    if (date === undefined || amount === undefined) {
      return manualReview(usageSiteId, `${fnName}(...) needs both a date and an amount`);
    }
    return rewrite(usageSiteId, `${date}.add({ ${addKey}: ${amount} })`, false);
  }
  const subKey = addSubDurationKey(fnName, 'sub');
  if (subKey) {
    const [date, amount] = args;
    if (date === undefined || amount === undefined) {
      return manualReview(usageSiteId, `${fnName}(...) needs both a date and an amount`);
    }
    return rewrite(usageSiteId, `${date}.subtract({ ${subKey}: ${amount} })`, false);
  }

  const diffKey = differenceInDurationKey(fnName);
  if (diffKey) {
    const [left, right] = args;
    if (left === undefined || right === undefined) {
      return manualReview(usageSiteId, `${fnName}(...) needs two date arguments`);
    }
    // relativeTo is required for calendar units (months/years/weeks); see
    // adapter-dayjs's/adapter-moment's identical note for why.
    return rewrite(
      usageSiteId,
      `Math.trunc(${left}.since(${right}).total({ unit: '${diffKey}', relativeTo: ${right} }))`,
      false,
    );
  }

  if (fnName === 'differenceInCalendarYears' || fnName === 'differenceInCalendarMonths') {
    const [left, right] = args;
    if (left === undefined || right === undefined) {
      return manualReview(usageSiteId, `${fnName}(...) needs two date arguments`);
    }
    const leftPd = toPlainDateExpr(usageSiteId, left, guess);
    if (!leftPd.ok) return leftPd.result;
    const rightPd = toPlainDateExpr(usageSiteId, right, guess);
    if (!rightPd.ok) return rightPd.result;
    const yearsExpr = `(${leftPd.expr}.year - ${rightPd.expr}.year)`;
    if (fnName === 'differenceInCalendarYears') return rewrite(usageSiteId, yearsExpr, false);
    return rewrite(
      usageSiteId,
      `(${yearsExpr} * 12 + (${leftPd.expr}.month - ${rightPd.expr}.month))`,
      false,
    );
  }
  if (fnName === 'differenceInCalendarDays') {
    const [left, right] = args;
    if (left === undefined || right === undefined) {
      return manualReview(usageSiteId, `${fnName}(...) needs two date arguments`);
    }
    const leftPd = toPlainDateExpr(usageSiteId, left, guess);
    if (!leftPd.ok) return leftPd.result;
    const rightPd = toPlainDateExpr(usageSiteId, right, guess);
    if (!rightPd.ok) return rightPd.result;
    return rewrite(usageSiteId, `${leftPd.expr}.since(${rightPd.expr}).total('days')`, false);
  }
  if (fnName === 'differenceInCalendarWeeks') {
    return manualReview(
      usageSiteId,
      `${fnName}(...) is not translated — ISO week alignment is not implemented`,
    );
  }

  if (fnName === 'getMonth') {
    const [date] = args;
    if (date === undefined)
      return manualReview(usageSiteId, `${fnName}(...) needs a date argument`);
    return rewrite(usageSiteId, `(${date}.month - 1)`, false);
  }
  if (fnName === 'getDate') {
    const [date] = args;
    if (date === undefined)
      return manualReview(usageSiteId, `${fnName}(...) needs a date argument`);
    return rewrite(usageSiteId, `${date}.day`, false);
  }
  if (fnName === 'getDay') {
    const [date] = args;
    if (date === undefined)
      return manualReview(usageSiteId, `${fnName}(...) needs a date argument`);
    return rewrite(usageSiteId, `(${date}.dayOfWeek % 7)`, false);
  }
  const getField = safeLookup(GET_FUNCTIONS, fnName);
  if (getField) {
    const [date] = args;
    if (date === undefined)
      return manualReview(usageSiteId, `${fnName}(...) needs a date argument`);
    return rewrite(usageSiteId, `${date}.${getField}`, false);
  }

  if (fnName === 'setMonth') {
    const [date, value] = args;
    if (date === undefined || value === undefined) {
      return manualReview(usageSiteId, `${fnName}(...) needs both a date and a value`);
    }
    return rewrite(usageSiteId, `${date}.with({ month: ${value} + 1 })`, false);
  }
  if (fnName === 'setDate') {
    const [date, value] = args;
    if (date === undefined || value === undefined) {
      return manualReview(usageSiteId, `${fnName}(...) needs both a date and a value`);
    }
    return rewrite(usageSiteId, `${date}.with({ day: ${value} })`, false);
  }
  if (fnName === 'setDay') {
    return manualReview(
      usageSiteId,
      'setDay(...) sets the weekday by shifting the date within the current week — not a simple field write, needs manual review',
    );
  }
  const setField = safeLookup(SET_FUNCTIONS, fnName);
  if (setField) {
    const [date, value] = args;
    if (date === undefined || value === undefined) {
      return manualReview(usageSiteId, `${fnName}(...) needs both a date and a value`);
    }
    return rewrite(usageSiteId, `${date}.with({ ${setField}: ${value} })`, false);
  }

  if (fnName === 'isBefore' || fnName === 'isAfter' || fnName === 'isEqual') {
    const [a, b] = args;
    if (a === undefined || b === undefined) {
      return manualReview(usageSiteId, `${fnName}(...) needs two date arguments`);
    }
    const compareFn = COMPARE_CONSTRUCTOR[guess];
    if (!compareFn)
      return manualReview(
        usageSiteId,
        `${fnName}(...) has no Temporal.compare mapped for ${guess}`,
      );
    const op = fnName === 'isBefore' ? '< 0' : fnName === 'isAfter' ? '> 0' : '=== 0';
    // Parenthesized defensively: this replaces a CallExpression (binds as
    // tightly as any operand, e.g. under a surrounding `!`), but the
    // replacement text is a bare BinaryExpression — unparenthesized, a
    // caller writing `!isBefore(a, b)` would get `!compareFn(...) < 0`,
    // which parses as `(!compareFn(...)) < 0`, not `!(compareFn(...) < 0)`
    // (confirmed a genuine, not hypothetical, tree-corruption risk — the
    // identical bug, same fix, found in adapter-dayjs/adapter-moment via a
    // real `!parsed.isBefore(threshold)` in examples/dayjs-zenith-admin).
    return rewrite(
      usageSiteId,
      `(${compareFn}(${a}, ${b}) ${op})`,
      compareFn.includes('Temporal.'),
    );
  }
  if (fnName === 'isSameDay') {
    const [a, b] = args;
    if (a === undefined || b === undefined) {
      return manualReview(usageSiteId, `${fnName}(...) needs two date arguments`);
    }
    const aPd = toPlainDateExpr(usageSiteId, a, guess);
    if (!aPd.ok) return aPd.result;
    const bPd = toPlainDateExpr(usageSiteId, b, guess);
    if (!bPd.ok) return bPd.result;
    return rewrite(usageSiteId, `${aPd.expr}.equals(${bPd.expr})`, false);
  }

  if (fnName === 'startOfDay' || fnName === 'startOfMonth' || fnName === 'startOfYear') {
    const [date] = args;
    if (date === undefined)
      return manualReview(usageSiteId, `${fnName}(...) needs a date argument`);
    return translateStartOf(usageSiteId, fnName, date, guess);
  }
  if (fnName.startsWith('endOf')) {
    return manualReview(
      usageSiteId,
      `${fnName}(...) is not translated — computing the exact last instant of a period isn't validated with enough confidence to ship yet`,
    );
  }

  return manualReview(usageSiteId, `${fnName}(...) has no date-fns -> Temporal mapping yet`);
}

export const dateFnsAdapter: LibraryAdapter = {
  libraryName: 'date-fns',
  mutatesInPlace: false,
  formatTokenDialect: 'date-fns',
  validationCases: buildDateFnsValidationCases(),
  getValidationGlobals: getDateFnsValidationGlobals,

  mapUsageSite(chain: ParsedCallChain, classification: Classification): MappingResult {
    const guess = classification.guess;
    if (guess === 'AMBIGUOUS') {
      // Precondition violated: the Rewriter must filter AMBIGUOUS sites out
      // before ever calling an adapter.
      return manualReview(chain.usageSiteId, 'classifier marked this usage site AMBIGUOUS');
    }

    const [firstLink, ...rest]: CallChainLink[] = chain.links;
    if (!firstLink || firstLink.method !== '') {
      return manualReview(
        chain.usageSiteId,
        `${chain.rootText} referenced with no call — date-fns functions are only recognized as direct calls`,
      );
    }
    if (rest.length > 0) {
      return manualReview(
        chain.usageSiteId,
        `a method chained directly onto ${chain.rootText}(...) — date-fns never chains, needs manual review`,
      );
    }

    const fnName = chain.rootText;
    if (fnName === 'parseISO') {
      const ctor = FROM_CONSTRUCTOR[guess];
      if (!ctor)
        return manualReview(chain.usageSiteId, `no Temporal .from constructor mapped for ${guess}`);
      return rewrite(chain.usageSiteId, `${ctor}(${firstLink.args[0]})`, true);
    }
    if (fnName === 'parse') {
      return manualReview(
        chain.usageSiteId,
        'parse(dateString, formatString, referenceDate) is a custom-format parse — needs manual review',
      );
    }

    return buildRewrite(chain.usageSiteId, fnName, firstLink.args, guess);
  },
};
