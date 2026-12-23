/**
 * Module 2 — Classifier.
 *
 * Pure function of UsageSite[] (as produced by the Scanner) -> Classification[].
 * No ts-morph/AST access here by design: the scanner's chainText + flowContext
 * already carry every signal these heuristics need, which keeps this module
 * trivially testable and keeps the "first confident match wins" rule order
 * front and center.
 *
 * Rule order (first match wins), per the plan:
 *   1. timezone signal                                -> ZonedDateTime, high
 *   2. .diff(...) / duration(...) in the chain itself  -> Duration, high
 *   3. Instant-like origin, or </>/.isBefore/.isAfter/  -> Instant, medium
 *      .isSame comparison w/o calendar/time-field access
 *   4. calendar-field access, no time/timezone         -> PlainDate, medium
 *   5. time-of-day field access, no timezone           -> PlainDateTime, medium
 *   6. trailing .format(...)/.toFormat(...) call with a -> PlainDate or
 *      literal, safelist-tokenizable format string        PlainDateTime, medium
 *   7. none of the above                               -> AMBIGUOUS, low
 *
 * Milestone 16 added rules 3's `.isBefore`/`.isAfter`/`.isSame` extension and
 * rule 6 in full — both found by auditing real AMBIGUOUS sites from
 * `examples/` (see each rule's own comment for what was confirmed and why).
 * Rule 6 in particular was flagged as a deliberately-deferred gap as far back
 * as Milestone 5's own scope note (each library's own fixtures/03 file's
 * `.plus({days:7}).toFormat('yyyy-MM-dd')`/equivalent, by far the single
 * biggest AMBIGUOUS bucket found in `examples/dayjs-zenith-admin`: 145 of
 * 429 sites). Both rules are safe even if the type guess turns out wrong:
 * every adapter's own format-token translator independently re-verifies a
 * token is actually available on the guessed type before rewriting (see
 * e.g. `adapter-luxon/formatTokens.ts`'s `FIELDS_BY_TYPE` check) and
 * downgrades to manual review otherwise — a classifier mis-guess here can
 * never produce a silently-wrong rewrite, only a missed one, exactly as
 * safe as staying AMBIGUOUS would have been.
 *
 * Known gap (documented, not silently guessed around): the plan's Duration
 * rule also covers "the result is used in arithmetic with another date-like
 * value" (e.g. `end - start`). The Scanner does not currently tag arithmetic
 * operators (+/-) in flowContext, only relational/equality comparisons, so
 * that sub-case isn't detected yet — such sites fall through to AMBIGUOUS
 * rather than being misclassified.
 */
import type { Classification, FlowUse, SourceLibrary, TemporalType, UsageSite } from './types.js';

const CALENDAR_FIELD_NAMES = new Set(['year', 'month', 'day']);
const TIME_FIELD_NAMES = new Set(['hour', 'minute', 'second']);

const CALENDAR_FIELD_PATTERN = /\.(year|month|day)\b/;
const TIME_FIELD_PATTERN = /\.(hour|minute|second)\b/;
const DURATION_PATTERN = /\.diff\(|\bDuration\.|\bduration\(/;
const INSTANT_ORIGIN_PATTERN = /\bDate\.now\(\)|\.valueOf\(\)|\.toMillis\(\)|^\+new Date\(/;

function hasTimezoneSignal(chainText: string, flowContext: FlowUse[]): boolean {
  return (
    flowContext.includes('timezone-arg:present') || /\.setZone\(|\.tz\(|\.toUTC\(/.test(chainText)
  );
}

function chainedCallFieldNames(flowContext: FlowUse[]): string[] {
  return flowContext
    .filter((f) => f.startsWith('chained-call:'))
    .map((f) => f.slice('chained-call:'.length));
}

/**
 * A calendar/time field access "on" this usage site either appears directly
 * in its own chainText (e.g. `dt.year`), or is inferred by looking through a
 * variable assignment at a later chained-call reading that field (e.g.
 * `const dt = DateTime.fromISO(x); dt.year` — the origin call's usage site
 * gets 'chained-call:year' and should be classified the same way).
 *
 * This lookahead is intentionally restricted to bare field-getter names —
 * it must NOT be extended to transformational methods like .diff()/.plus(),
 * since e.g. `dt.diff(...)` reveals nothing about dt's own type, only about
 * the (different) type of its result.
 */
function accessesField(chainText: string, flowContext: FlowUse[], names: Set<string>): boolean {
  const directMatch = chainText.match(
    names === CALENDAR_FIELD_NAMES ? CALENDAR_FIELD_PATTERN : TIME_FIELD_PATTERN,
  );
  if (directMatch && names.has(directMatch[1])) return true;
  return chainedCallFieldNames(flowContext).some((name) => names.has(name));
}

function comparedWithRelationalOperator(flowContext: FlowUse[]): boolean {
  return flowContext.some((f) => {
    const parts = f.split(':');
    return parts[0] === 'compared-to' && (parts[2] === '<' || parts[2] === '>');
  });
}

/**
 * `.isBefore(...)`/`.isAfter(...)`/`.isSame(...)` (Moment/Day.js/date-fns'
 * `isEqual`) reveal exactly the same thing a bare `<`/`>` comparison does —
 * this chain is one side of a relational comparison against another
 * date-like value — just spelled as a method call instead of an operator.
 * Found by auditing real AMBIGUOUS sites in `examples/dayjs-zenith-admin`
 * (11 `.isBefore`/11 `.isAfter` sites, none recognized before). Deliberately
 * checked on the chain's OWN trailing call, not via flowContext: unlike a
 * bare operator (which the Scanner can only see from the *other* side via a
 * reference lookup), `.isBefore(...)` already appears directly in this
 * site's own chainText.
 */
const TRAILING_COMPARISON_METHOD_PATTERN = /\.(?:isBefore|isAfter|isSame)\([^()]*\)$/;

function endsWithComparisonMethod(chainText: string): boolean {
  return TRAILING_COMPARISON_METHOD_PATTERN.test(chainText);
}

type FormatCategory = 'date' | 'time';

/**
 * Deliberately coarser than each adapter's own formatTokens.ts (which needs
 * exact field+pad specs to actually rewrite a call) — this only needs to
 * know whether a token reveals calendar info, time-of-day info, or neither,
 * to guess a Temporal type. Getting a token's category wrong here can never
 * produce a silently-wrong rewrite (see this file's header comment for why);
 * at worst it's as safe as staying AMBIGUOUS would have been. Two real
 * token dialects exist (confirmed against each adapter's own formatTokens.ts
 * header comment, not re-derived): Moment/Day.js share one (`YYYY`/`DD`
 * uppercase date tokens, `[bracket]`-escaped literals, lowercase `d` is the
 * WEEKDAY not day-of-month); Luxon/date-fns share the other (`yyyy`/`dd`
 * lowercase date tokens, `'quote'`-escaped literals, lowercase `d` IS
 * day-of-month, no weekday ambiguity). Month/hour/minute/second/millisecond
 * tokens use identical spelling and case in both dialects.
 */
const MOMENT_DIALECT_CATEGORY: Record<string, FormatCategory> = {
  YYYY: 'date',
  YY: 'date',
  Y: 'date',
  MM: 'date',
  M: 'date',
  DD: 'date',
  D: 'date',
  HH: 'time',
  H: 'time',
  hh: 'time',
  h: 'time',
  mm: 'time',
  m: 'time',
  ss: 'time',
  s: 'time',
  SSS: 'time',
  SS: 'time',
  S: 'time',
  A: 'time',
  a: 'time',
};

const LUXON_DIALECT_CATEGORY: Record<string, FormatCategory> = {
  yyyy: 'date',
  yy: 'date',
  y: 'date',
  MM: 'date',
  M: 'date',
  dd: 'date',
  d: 'date',
  HH: 'time',
  H: 'time',
  hh: 'time',
  h: 'time',
  mm: 'time',
  m: 'time',
  ss: 'time',
  s: 'time',
  SSS: 'time',
  SS: 'time',
  S: 'time',
  a: 'time',
};

/**
 * Mirrors each adapter's own tokenizer shape exactly (run of one repeated
 * letter = a token; bracket/quote-delimited text = literal, skipped
 * entirely) — just without building the literal/token text back up, since
 * the classifier only needs each token's category, never the surrounding
 * literal text.
 */
function tokenizeFormatString(raw: string, escapeChar: '[' | "'"): string[] {
  const tokens: string[] = [];
  const closeChar = escapeChar === '[' ? ']' : "'";
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i]!;
    if (ch === escapeChar) {
      const close = raw.indexOf(closeChar, i + 1);
      i = close === -1 ? raw.length : close + 1;
      continue;
    }
    if (/[A-Za-z]/.test(ch)) {
      let j = i + 1;
      while (j < raw.length && raw[j] === ch) j++;
      tokens.push(raw.slice(i, j));
      i = j;
      continue;
    }
    i += 1;
  }
  return tokens;
}

/** A plain single- or double-quoted string literal, no interpolation/escaping to worry about. */
function matchStringLiteral(text: string): string | undefined {
  const match = /^'([^'\\]*)'$|^"([^"\\]*)"$/.exec(text.trim());
  return match ? (match[1] ?? match[2]) : undefined;
}

/**
 * Finds a trailing `.format(...)`/`.toFormat(...)` call (Luxon/Day.js/
 * Moment) or a bare `format(..., fmt)` call (date-fns's functional style —
 * the scanner's chain root itself) with a plain string-literal format
 * argument, and categorizes its tokens. Returns `undefined` (decline,
 * stay AMBIGUOUS) whenever the format argument isn't a literal this tool
 * can safely inspect, or isn't present at all — never a guess.
 */
function formatStringCategories(
  library: SourceLibrary,
  chainText: string,
): Set<FormatCategory> | undefined {
  const isMomentDialect = library === 'moment' || library === 'dayjs';
  const isLuxonDialect = library === 'luxon' || library === 'date-fns';
  if (!isMomentDialect && !isLuxonDialect) return undefined;

  let literalText: string | undefined;
  if (library === 'date-fns') {
    // date-fns's own `format(date, fmt)` has no leading dot — the chain's
    // root IS the call, and `date` (the first argument) is a SEPARATE
    // expression `parseCallChain` never walks into (confirmed: date-fns's
    // nesting produces independent usage sites — see adapter-date-fns's
    // own header comment). If `date` is itself a call (e.g.
    // `format(addDays(parseISO(iso), 7), fmt)`, however deeply nested),
    // it's a different, independently-scanned usage site whose own type
    // this rule can't confirm — rewriting `.year`/`.month`/`.day` onto it
    // would silently read those properties off whatever `date` STILL
    // evaluates to at runtime if its own origin never gets rewritten
    // (confirmed: a plain `Date`'s `.year` is `undefined`, not a throw —
    // a real bug this exact check exists to prevent, found while building
    // it, not assumed safe). Only a receiver with no parentheses at all
    // (a bare identifier or property access, never a call) is safe here —
    // the same "variable reference" shape the Coherence checker already
    // knows how to flag if ITS OWN origin is left unrewritten.
    if (!chainText.startsWith('format(')) return undefined;
    // `$`-anchored, so this finds the TRUE trailing `, '<fmt>')` regardless
    // of however many commas the (possibly deeply nested) receiver contains.
    const tail = /,\s*('[^'\\]*'|"[^"\\]*")\)$/.exec(chainText);
    if (!tail) return undefined;
    const receiver = chainText.slice('format('.length, tail.index).trim();
    if (receiver.length === 0 || /[()]/.test(receiver)) return undefined;
    literalText = matchStringLiteral(tail[1]!);
  } else {
    const method = library === 'luxon' ? 'toFormat' : 'format';
    const match = new RegExp(`\\.${method}\\(\\s*('[^'\\\\]*'|"[^"\\\\]*")\\s*\\)$`).exec(
      chainText,
    );
    literalText = match ? matchStringLiteral(match[1]!) : undefined;
  }
  if (literalText === undefined) return undefined;

  const table = isMomentDialect ? MOMENT_DIALECT_CATEGORY : LUXON_DIALECT_CATEGORY;
  const escapeChar = isMomentDialect ? '[' : "'";
  const categories = new Set<FormatCategory>();
  for (const token of tokenizeFormatString(literalText, escapeChar)) {
    // Every token is a single character repeated N times (the tokenizer's
    // own run-length design), so it can never collide with an inherited
    // Object.prototype key ('constructor', 'valueOf', ...) — none of those
    // are a single repeated character — but guarded anyway, consistent
    // with every other scanned-text lookup table in this project
    // (Milestone 14 found this exact class of bug in the four adapters).
    const category = Object.hasOwn(table, token) ? table[token] : undefined;
    if (category) categories.add(category);
  }
  return categories;
}

function classifyUsageSite(site: UsageSite): Classification {
  const { chainText, flowContext } = site;

  if (hasTimezoneSignal(chainText, flowContext)) {
    return {
      usageSiteId: site.id,
      guess: 'ZonedDateTime',
      confidence: 'high',
      reason: 'chain sets or carries a timezone (setZone/tz/toUTC or a zone argument)',
    };
  }

  if (DURATION_PATTERN.test(chainText)) {
    return {
      usageSiteId: site.id,
      guess: 'Duration',
      confidence: 'high',
      reason: 'chain includes a .diff(...)/duration(...) call, producing a Duration',
    };
  }

  const calendarAccess = accessesField(chainText, flowContext, CALENDAR_FIELD_NAMES);
  const timeAccess = accessesField(chainText, flowContext, TIME_FIELD_NAMES);

  const comparedByMethod = endsWithComparisonMethod(chainText);
  if (
    INSTANT_ORIGIN_PATTERN.test(chainText) ||
    ((comparedWithRelationalOperator(flowContext) || comparedByMethod) &&
      !calendarAccess &&
      !timeAccess)
  ) {
    const reason = INSTANT_ORIGIN_PATTERN.test(chainText)
      ? 'chain originates from a timestamp-producing call (Date.now()/valueOf()/toMillis())'
      : comparedByMethod
        ? 'chain ends with a relational comparison method (.isBefore/.isAfter/.isSame) against another date-like value, with no calendar/time-field access'
        : 'value is compared with a relational operator (</>)  against another date-like value, with no calendar/time-field access';
    return { usageSiteId: site.id, guess: 'Instant', confidence: 'medium', reason };
  }

  if (calendarAccess && !timeAccess) {
    return {
      usageSiteId: site.id,
      guess: 'PlainDate',
      confidence: 'medium',
      reason: 'chain accesses only calendar field(s) (year/month/day), never a time-of-day field',
    };
  }

  if (timeAccess) {
    return {
      usageSiteId: site.id,
      guess: 'PlainDateTime',
      confidence: 'medium',
      reason: 'chain accesses time-of-day field(s) (hour/minute/second) with no timezone signal',
    };
  }

  const formatCategories = formatStringCategories(site.library, chainText);
  if (formatCategories && formatCategories.size > 0) {
    if (formatCategories.has('time')) {
      return {
        usageSiteId: site.id,
        guess: 'PlainDateTime',
        confidence: 'medium',
        reason:
          'trailing format call reveals both calendar and time-of-day tokens (e.g. HH/mm/ss), with no timezone signal',
      };
    }
    return {
      usageSiteId: site.id,
      guess: 'PlainDate',
      confidence: 'medium',
      reason: 'trailing format call reveals only calendar (year/month/day) tokens',
    };
  }

  return {
    usageSiteId: site.id,
    guess: 'AMBIGUOUS',
    confidence: 'low',
    reason:
      'no calendar/time-field access, no duration or timezone signal, and no timestamp-like comparison detected from usage alone — needs manual review',
  };
}

export function classifyUsageSites(sites: UsageSite[]): Classification[] {
  return sites.map(classifyUsageSite);
}

export const TEMPORAL_TYPES: TemporalType[] = [
  'PlainDate',
  'PlainDateTime',
  'PlainTime',
  'ZonedDateTime',
  'Instant',
  'Duration',
];
