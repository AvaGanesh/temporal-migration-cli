import dayjs from 'dayjs';

export function monthIndexZeroBased(isoDate: string): number {
  return dayjs(isoDate).tz('UTC').month();
}
