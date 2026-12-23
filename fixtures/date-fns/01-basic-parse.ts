import { parseISO } from 'date-fns';

export function getParsedMoment(iso: string) {
  return parseISO(iso);
}
