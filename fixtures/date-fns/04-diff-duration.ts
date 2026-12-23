import { differenceInDays, parseISO } from 'date-fns';

export function daysBetween(a: string, b: string): number {
  const start = parseISO(a);
  const end = parseISO(b);
  return differenceInDays(end, start);
}
