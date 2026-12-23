import { describe, expect, it } from 'vitest';
import { translateFormat } from './formatTokens.js';

describe('translateFormat (date-fns)', () => {
  it('translates a pure numeric date pattern on a PlainDate value', () => {
    const result = translateFormat('d', "'yyyy-MM-dd'", 'PlainDate');
    expect(result).toEqual({
      ok: true,
      expr: "`${String(d.year).padStart(4, '0')}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`",
    });
  });

  it('translates unpadded tokens without a padStart wrapper', () => {
    const result = translateFormat('d', "'M/d/y'", 'PlainDate');
    expect(result).toEqual({ ok: true, expr: '`${d.month}/${d.day}/${d.year}`' });
  });

  it('passes quoted literal text through verbatim, including around tokens', () => {
    const result = translateFormat('d', `"yyyy-MM-dd'T'HH:mm:ss"`, 'PlainDateTime');
    expect(result).toEqual({
      ok: true,
      expr: "`${String(d.year).padStart(4, '0')}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}T${String(d.hour).padStart(2, '0')}:${String(d.minute).padStart(2, '0')}:${String(d.second).padStart(2, '0')}`",
    });
  });

  it('flags a locale-dependent weekday name token (EEE/EEEE) as unsupported', () => {
    const result = translateFormat('d', "'EEEE'", 'PlainDate');
    expect(result).toEqual({ ok: false, reason: "unsupported format(...) token 'EEEE'" });
  });

  it('flags a 2-digit-year token specifically, since it is not a simple left-pad of the full year', () => {
    const result = translateFormat('d', "'yy-MM-dd'", 'PlainDate');
    expect(result).toEqual({ ok: false, reason: "unsupported format(...) token 'yy'" });
  });

  it('flags a time token on a PlainDate value, which has no .hour/.minute/.second', () => {
    const result = translateFormat('d', "'yyyy-MM-dd HH:mm'", 'PlainDate');
    expect(result).toEqual({
      ok: false,
      reason: "format(...) token 'HH' needs .hour, not available on a PlainDate value",
    });
  });

  it('flags any token at all on an Instant value, which exposes no calendar/time fields', () => {
    const result = translateFormat('d', "'yyyy'", 'Instant');
    expect(result).toEqual({
      ok: false,
      reason: 'format(...) has no field accessors available on a Instant value',
    });
  });
});
