import dayjs from 'dayjs';

declare function persist(value: unknown): void;

export function saveTimestamp(iso: string): void {
  const value = dayjs(iso);
  persist(value);
}
