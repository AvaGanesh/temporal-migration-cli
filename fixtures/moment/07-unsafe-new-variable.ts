import moment from 'moment';

// In real Moment, `dt` and `advanced` are the SAME mutated object after
// .add(...) -- dt.year() and advanced.year() both read the ADVANCED year.
// Assigning to a new variable name (rather than reassigning `dt` itself)
// means the original receiver could still be read elsewhere expecting the
// mutation's effect. Needs manual review: Temporal's immutable .add()
// would leave dt's own year unchanged, silently changing this sum.
export function sumOriginalAndAdvancedYear(iso: string): number {
  const dt = moment(iso);
  const advanced = dt.add(1, 'year');
  return dt.year() + advanced.year();
}
