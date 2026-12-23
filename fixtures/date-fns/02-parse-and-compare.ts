import { parseISO } from 'date-fns';

export function isBeforeNow(dateStr: string): boolean {
  const parsed = parseISO(dateStr);
  return parsed < new Date();
}
