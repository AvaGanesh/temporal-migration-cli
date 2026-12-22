/**
 * Milestone 5 — Format-token translation.
 *
 * Luxon's `.toFormat(tokenString)` and `.toISODate()` are the only two
 * format/serialization methods with a mechanical, exact Temporal equivalent
 * (confirmed by running real `luxon` + `temporal-polyfill` side by side, not
 * assumed — see battery.ts for the differential-execution cases). The rest
 * of adapter-luxon's FORMAT_METHODS set (.toISO, .toISOTime, .toLocaleString,
 * .toHTTP, .toRFC2822, .toSQL, .toString) stay manual-review: Luxon always
 * embeds a UTC offset and milliseconds in those outputs, while Temporal's
 * .toString() variants never do (PlainDateTime/ZonedDateTime) or always
 * normalize to a different representation (Instant always 'Z', ZonedDateTime
 * always appends a bracketed zone) — a real, not hypothetical, format
 * mismatch, same spirit as the adapter's other documented gaps.
 *
 * Only a safelisted set of numeric .toFormat tokens is supported — anything
 * else (locale-dependent names, 12-hour clock, 2-digit year, etc.) is
 * flagged for manual review by name rather than guessed at.
 */
import type { TemporalType } from '@temporal-migrate/core';

type TemporalField = 'year' | 'month' | 'day' | 'hour' | 'minute' | 'second' | 'millisecond';

interface TokenSpec {
  field: TemporalField;
  /** Zero-pad the field's string form to this width; 0 means no padding. */
  pad: number;
}

// Only tokens whose output was confirmed byte-for-byte against real Luxon.
// Notably excludes 'yy' (2-digit year is `year % 100`, not a left-pad of the
// full year) and any locale-dependent/12-hour-clock token.
const SUPPORTED_TOKENS: Record<string, TokenSpec> = {
  yyyy: { field: 'year', pad: 4 },
  y: { field: 'year', pad: 0 },
  MM: { field: 'month', pad: 2 },
  M: { field: 'month', pad: 0 },
  dd: { field: 'day', pad: 2 },
  d: { field: 'day', pad: 0 },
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

/** Mirrors Luxon's own tokenizer: 'quoted text' is literal, runs of one repeated letter are a token. */
function tokenizeFormatString(raw: string): FormatSegment[] {
  const segments: FormatSegment[] = [];
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i]!;
    if (ch === "'") {
      const close = raw.indexOf("'", i + 1);
      const end = close === -1 ? raw.length : close;
      segments.push({ kind: 'literal', text: raw.slice(i + 1, end) });
      i = end + 1;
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
    while (j < raw.length && raw[j] !== "'" && !/[A-Za-z]/.test(raw[j]!)) j++;
    segments.push({ kind: 'literal', text: raw.slice(i, j) });
    i = j;
  }
  return segments;
}

function escapeForTemplateLiteral(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
}

export type TranslationResult = { ok: true; expr: string } | { ok: false; reason: string };

export function translateToFormat(
  receiverExpr: string,
  rawArg: string | undefined,
  guess: TemporalType,
): TranslationResult {
  const available = FIELDS_BY_TYPE[guess];
  if (!available) {
    return {
      ok: false,
      reason: `.toFormat(...) has no field accessors available on a ${guess} value`,
    };
  }
  if (rawArg === undefined) {
    return { ok: false, reason: '.toFormat() called with no format string' };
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
      return { ok: false, reason: `unsupported .toFormat(...) token '${seg.text}'` };
    }
    if (!available.has(spec.field)) {
      return {
        ok: false,
        reason: `.toFormat(...) token '${seg.text}' needs .${spec.field}, not available on a ${guess} value`,
      };
    }
    const access = `${receiverExpr}.${spec.field}`;
    parts.push(spec.pad > 0 ? `\${String(${access}).padStart(${spec.pad}, '0')}` : `\${${access}}`);
  }

  return { ok: true, expr: '`' + parts.join('') + '`' };
}

const TO_ISO_DATE_BY_TYPE: Partial<Record<TemporalType, (receiver: string) => string>> = {
  PlainDate: (r) => `${r}.toString()`,
  PlainDateTime: (r) => `${r}.toPlainDate().toString()`,
  ZonedDateTime: (r) => `${r}.toPlainDate().toString()`,
};

export function translateToISODate(receiverExpr: string, guess: TemporalType): TranslationResult {
  const build = TO_ISO_DATE_BY_TYPE[guess];
  if (!build) {
    return {
      ok: false,
      reason: `.toISODate() has no mapped Temporal equivalent for a ${guess} value`,
    };
  }
  return { ok: true, expr: build(receiverExpr) };
}
