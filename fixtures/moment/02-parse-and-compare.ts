import moment from 'moment';

export function isBeforeToday(dateStr: string): boolean {
  const parsed = moment(dateStr);
  const today = moment();
  return parsed < today;
}
