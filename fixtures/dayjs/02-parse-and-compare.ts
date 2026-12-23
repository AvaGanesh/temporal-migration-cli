import dayjs from 'dayjs';

export function isBeforeToday(dateStr: string): boolean {
  const parsed = dayjs(dateStr);
  const today = dayjs();
  return parsed < today;
}
