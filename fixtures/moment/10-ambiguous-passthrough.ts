import moment from 'moment';

declare function persist(value: unknown): void;

export function saveTimestamp(iso: string): void {
  const value = moment(iso);
  persist(value);
}
