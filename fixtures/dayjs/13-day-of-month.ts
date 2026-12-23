import dayjs from 'dayjs';

export function dayOfMonthLabel(isoDate: string): number {
  return dayjs(isoDate).tz('UTC').date();
}
