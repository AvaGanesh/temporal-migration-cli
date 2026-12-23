import moment from 'moment';

export function daysBetween(a: string, b: string): number {
  const start = moment(a);
  const end = moment(b);
  return end.diff(start, 'day');
}
