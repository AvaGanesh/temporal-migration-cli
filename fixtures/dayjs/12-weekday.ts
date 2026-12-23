import dayjs from 'dayjs';

export function weekdayNumber(isoDate: string): number {
  return dayjs(isoDate).tz('UTC').day();
}
