import moment from 'moment';

// `dt = dt.add(...)` is Moment's own idiom for "I know this mutates" --
// reassigning to the same name maps cleanly onto Temporal's immutable style.
export function nextYearLabel(iso: string): number {
  let dt = moment(iso);
  dt = dt.add(1, 'year');
  return dt.year();
}
