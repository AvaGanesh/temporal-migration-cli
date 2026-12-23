import { addDays, format, parseISO } from 'date-fns';

export function nextWeekLabel(iso: string): string {
  return format(addDays(parseISO(iso), 7), 'yyyy-MM-dd');
}
