import dayjs from 'dayjs';

export function tokyoDateLabel(isoDate: string): string {
  return dayjs(isoDate).tz('Asia/Tokyo').format('YYYY-MM-DD');
}
