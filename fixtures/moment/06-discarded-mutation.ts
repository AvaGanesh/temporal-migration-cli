import moment from 'moment';

// The combined .add(...).diff(...) result is thrown away as a bare
// statement, but the REAL point of this line is the .add(...) mutation:
// it advances `dt` by a year, which the next line's `dt.year()` then reads.
// Rewriting .add(...) to Temporal's immutable equivalent and discarding the
// result would silently drop that mutation -- dt.year() would return the
// ORIGINAL year, not the advanced one. Needs manual review, not a guess.
export function advanceAndReportYear(iso: string): number {
  const dt = moment(iso);
  dt.add(1, 'year').diff(dt, 'day');
  return dt.year();
}
