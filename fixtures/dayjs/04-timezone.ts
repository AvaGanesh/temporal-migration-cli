import dayjs from 'dayjs';

export function tokyoTime(isoDate: string): string {
  const zoned = dayjs(isoDate).tz('Asia/Tokyo');
  return zoned.toISOString();
}
