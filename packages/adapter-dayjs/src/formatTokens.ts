/**
 * Milestone 6 — dayjs format-token translation.
 *
 * dayjs's `.format(tokenString)` uses the Moment-compatible token dialect
 * (`YYYY`/`MM`/`DD`/`HH`/`mm`/`ss`/`SSS`), a different letter-casing and
 * escaping syntax than Luxon's (`yyyy`/`MM`/`dd`/...; see adapter-luxon's
 * formatTokens.ts for that dialect). Two things confirmed by running real
 * `dayjs` (not assumed), both easy to get backwards by analogy with Luxon:
 *
 *  - Literal text is escaped with `[brackets]`, not `'single quotes'`.
 *  - Uppercase `D`/`DD` is the day of month; lowercase `d`/`dd`/`ddd`/`dddd`
 *    is the WEEKDAY (number or locale name) — a different field entirely,
 *    deliberately excluded rather than guessed at.
 *  - Unlike the `.month()` *accessor* (zero-indexed, see index.ts), the
 *    `MM`/`M` *format tokens* display the 1-indexed calendar month directly
 *    — confirmed `format('MM')` on a March date prints "03", matching
 *    Temporal's `.month` with no adjustment needed.
 *
 * Only a safelisted set of numeric tokens is supported — anything else
 * (locale-dependent weekday/month names, 2-digit year, 12-hour clock,
 * AM/PM) is flagged for manual review by name rather than guessed at.
 */
import type { TemporalType } from '@temporal-migrate/core';

type TemporalField = 'year' | 'month' | 'day' | 'hour' | 'minute' | 'second' | 'millisecond';

interface TokenSpec {
  field: TemporalField;
  /** Zero-pad the field's string form to this width; 0 means no padding. */
  pad: number;
}

// Deliberately excludes 'YY' (2-digit year is year % 100, not a left-pad of
// the full year) and any locale-dependent/weekday/12-hour-clock token.
const SUPPORTED_TOKENS: Record<string, TokenSpec> = {
  YYYY: { field: 'year', pad: 4 },
  Y: { field: 'year', pad: 0 },
  MM: { field: 'month', pad: 2 },
  M: { field: 'month', pad: 0 },
  DD: { field: 'day', pad: 2 },
  D: { field: 'day', pad: 0 },
  HH: { field: 'hour', pad: 2 },
  H: { field: 'hour', pad: 0 },
  mm: { field: 'minute', pad: 2 },
  m: { field: 'minute', pad: 0 },
  ss: { field: 'second', pad: 2 },
  s: { field: 'second', pad: 0 },
  SSS: { field: 'millisecond', pad: 3 },
};

const FIELDS_BY_TYPE: Partial<Record<TemporalType, Set<TemporalField>>> = {
  PlainDate: new Set(['year', 'month', 'day']),
  PlainDateTime: new Set(['year', 'month', 'day', 'hour', 'minute', 'second', 'millisecond']),
  ZonedDateTime: new Set(['year', 'month', 'day', 'hour', 'minute', 'second', 'millisecond']),
  PlainTime: new Set(['hour', 'minute', 'second', 'millisecond']),
};

type FormatSegment = { kind: 'literal'; text: string } | { kind: 'token'; text: string };

/** Mirrors dayjs's own tokenizer: '[bracketed text]' is literal, runs of one repeated letter are a token. */
function tokenizeFormatString(raw: string): FormatSegment[] {
  const segments: FormatSegment[] = [];
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i]!;
    if (ch === '[') {
      const close = raw.indexOf(']', i + 1);
      const end = close === -1 ? raw.length : close;
      segments.push({ kind: 'literal', text: raw.slice(i + 1, end) });
      i = close === -1 ? raw.length : close + 1;
      continue;
    }
    if (/[A-Za-z]/.test(ch)) {
      let j = i + 1;
      while (j < raw.length && raw[j] === ch) j++;
      segments.push({ kind: 'token', text: raw.slice(i, j) });
      i = j;
      continue;
    }
    let j = i + 1;
    while (j < raw.length && raw[j] !== '[' && !/[A-Za-z]/.test(raw[j]!)) j++;
    segments.push({ kind: 'literal', text: raw.slice(i, j) });
    i = j;
  }
  return segments;
}

function escapeForTemplateLiteral(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
}

export type TranslationResult = { ok: true; expr: string } | { ok: false; reason: string };

export function translateFormat(
  receiverExpr: string,
  rawArg: string | undefined,
  guess: TemporalType,
): TranslationResult {
  const available = FIELDS_BY_TYPE[guess];
  if (!available) {
    return {
      ok: false,
      reason: `.format(...) has no field accessors available on a ${guess} value`,
    };
  }
  if (rawArg === undefined) {
    return { ok: false, reason: '.format() called with no format string needs manual review' };
  }

  const literalArg = rawArg.replace(/^['"]|['"]$/g, '');
  const segments = tokenizeFormatString(literalArg);
  const parts: string[] = [];

  for (const seg of segments) {
    if (seg.kind === 'literal') {
      parts.push(escapeForTemplateLiteral(seg.text));
      continue;
    }
    const spec = SUPPORTED_TOKENS[seg.text];
    if (!spec) {
      return { ok: false, reason: `unsupported .format(...) token '${seg.text}'` };
    }
    if (!available.has(spec.field)) {
      return {
        ok: false,
        reason: `.format(...) token '${seg.text}' needs .${spec.field}, not available on a ${guess} value`,
      };
    }
    const access = `${receiverExpr}.${spec.field}`;
    parts.push(spec.pad > 0 ? `\${String(${access}).padStart(${spec.pad}, '0')}` : `\${${access}}`);
  }

  return { ok: true, expr: '`' + parts.join('') + '`' };
}
