import dayjs from 'dayjs';

export function daysBetween(a: string, b: string): number {
  const start = dayjs(a);
  const end = dayjs(b);
  return end.diff(start, 'day');
}
