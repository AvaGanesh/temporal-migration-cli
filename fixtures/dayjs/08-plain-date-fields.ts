import dayjs from 'dayjs';

export function isSameYear(a: string, b: string): boolean {
  const first = dayjs(a);
  const second = dayjs(b);
  return first.year() === second.year();
}
