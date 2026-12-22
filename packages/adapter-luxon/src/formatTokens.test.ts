import { describe, expect, it } from 'vitest';
import { translateToFormat, translateToISODate } from './formatTokens.js';

describe('translateToFormat', () => {
  it('translates a pure numeric date pattern on a PlainDate value', () => {
    const result = translateToFormat('d', "'yyyy-MM-dd'", 'PlainDate');
    expect(result).toEqual({
      ok: true,
      expr: "`${String(d.year).padStart(4, '0')}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`",
    });
  });

  it('translates unpadded tokens without a padStart wrapper', () => {
    const result = translateToFormat('d', "'M/d/y'", 'PlainDate');
    expect(result).toEqual({ ok: true, expr: '`${d.month}/${d.day}/${d.year}`' });
  });

  it('passes quoted literal text through verbatim, including around tokens', () => {
    // Raw source text as ts-morph would capture it: a double-quoted JS string
    // whose content uses Luxon's own single-quote escaping for the literal 'T'.
    const result = translateToFormat('d', `"yyyy-MM-dd'T'HH:mm:ss"`, 'PlainDateTime');
    expect(result).toEqual({
      ok: true,
      expr: "`${String(d.year).padStart(4, '0')}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}T${String(d.hour).padStart(2, '0')}:${String(d.minute).padStart(2, '0')}:${String(d.second).padStart(2, '0')}`",
    });
  });

  it('flags an unsupported token (locale-dependent month name) by name', () => {
    const result = translateToFormat('d', "'MMMM yyyy'", 'PlainDate');
    expect(result).toEqual({ ok: false, reason: "unsupported .toFormat(...) token 'MMMM'" });
  });

  it('flags a 2-digit-year token specifically, since it is not a simple left-pad of the full year', () => {
    const result = translateToFormat('d', "'yy-MM-dd'", 'PlainDate');
    expect(result).toEqual({ ok: false, reason: "unsupported .toFormat(...) token 'yy'" });
  });

  it('flags a time token on a PlainDate value, which has no .hour/.minute/.second', () => {
    const result = translateToFormat('d', "'yyyy-MM-dd HH:mm'", 'PlainDate');
    expect(result).toEqual({
      ok: false,
      reason: ".toFormat(...) token 'HH' needs .hour, not available on a PlainDate value",
    });
  });

  it('flags any token at all on an Instant value, which exposes no calendar/time fields', () => {
    const result = translateToFormat('d', "'yyyy'", 'Instant');
    expect(result).toEqual({
      ok: false,
      reason: '.toFormat(...) has no field accessors available on a Instant value',
    });
  });
});

describe('translateToISODate', () => {
  it('maps PlainDate to a bare .toString()', () => {
    expect(translateToISODate('d', 'PlainDate')).toEqual({ ok: true, expr: 'd.toString()' });
  });

  it('maps PlainDateTime and ZonedDateTime through .toPlainDate()', () => {
    expect(translateToISODate('d', 'PlainDateTime')).toEqual({
      ok: true,
      expr: 'd.toPlainDate().toString()',
    });
    expect(translateToISODate('d', 'ZonedDateTime')).toEqual({
      ok: true,
      expr: 'd.toPlainDate().toString()',
    });
  });

  it('flags Instant and Duration, which have no calendar date to extract', () => {
    expect(translateToISODate('d', 'Instant')).toEqual({
      ok: false,
      reason: '.toISODate() has no mapped Temporal equivalent for a Instant value',
    });
    expect(translateToISODate('d', 'Duration')).toEqual({
      ok: false,
      reason: '.toISODate() has no mapped Temporal equivalent for a Duration value',
    });
  });
});
