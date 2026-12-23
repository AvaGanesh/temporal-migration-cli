import { describe, expect, it } from 'vitest';
import { translateFormat } from './formatTokens.js';

describe('translateFormat (dayjs)', () => {
  it('translates a pure numeric date pattern on a PlainDate value', () => {
    const result = translateFormat('d', "'YYYY-MM-DD'", 'PlainDate');
    expect(result).toEqual({
      ok: true,
      expr: "`${String(d.year).padStart(4, '0')}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`",
    });
  });

  it('translates unpadded tokens without a padStart wrapper', () => {
    const result = translateFormat('d', "'M/D/Y'", 'PlainDate');
    expect(result).toEqual({ ok: true, expr: '`${d.month}/${d.day}/${d.year}`' });
  });

  it('passes bracket-escaped literal text through verbatim, including around tokens', () => {
    const result = translateFormat('d', `'YYYY-MM-DD[T]HH:mm:ss'`, 'PlainDateTime');
    expect(result).toEqual({
      ok: true,
      expr: "`${String(d.year).padStart(4, '0')}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}T${String(d.hour).padStart(2, '0')}:${String(d.minute).padStart(2, '0')}:${String(d.second).padStart(2, '0')}`",
    });
  });

  it('flags lowercase d/dd/ddd/dddd (weekday) as unsupported — a different field than uppercase D/DD', () => {
    const result = translateFormat('d', "'YYYY-MM-dd'", 'PlainDate');
    expect(result).toEqual({ ok: false, reason: "unsupported .format(...) token 'dd'" });
  });

  it('flags a 2-digit-year token specifically, since it is not a simple left-pad of the full year', () => {
    const result = translateFormat('d', "'YY-MM-DD'", 'PlainDate');
    expect(result).toEqual({ ok: false, reason: "unsupported .format(...) token 'YY'" });
  });

  it('flags a meridiem token (A/a) as unsupported', () => {
    const result = translateFormat('d', "'hh:mm A'", 'PlainDateTime');
    expect(result.ok).toBe(false);
  });

  it('flags a time token on a PlainDate value, which has no .hour/.minute/.second', () => {
    const result = translateFormat('d', "'YYYY-MM-DD HH:mm'", 'PlainDate');
    expect(result).toEqual({
      ok: false,
      reason: ".format(...) token 'HH' needs .hour, not available on a PlainDate value",
    });
  });

  it('flags any token at all on an Instant value, which exposes no calendar/time fields', () => {
    const result = translateFormat('d', "'YYYY'", 'Instant');
    expect(result).toEqual({
      ok: false,
      reason: '.format(...) has no field accessors available on a Instant value',
    });
  });
});
