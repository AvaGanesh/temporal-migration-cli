import moment from 'moment';

export function isSameYear(a: string, b: string): boolean {
  const first = moment(a);
  const second = moment(b);
  return first.year() === second.year();
}
