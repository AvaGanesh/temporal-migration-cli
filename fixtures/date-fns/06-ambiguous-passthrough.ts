import { parseISO } from 'date-fns';

declare function persist(value: unknown): void;

export function saveTimestamp(iso: string): void {
  const value = parseISO(iso);
  persist(value);
}
