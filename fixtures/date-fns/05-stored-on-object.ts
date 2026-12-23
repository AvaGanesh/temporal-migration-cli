import { parseISO } from 'date-fns';

export function buildEvent(iso: string) {
  const createdAt = parseISO(iso);
  return { createdAt };
}
