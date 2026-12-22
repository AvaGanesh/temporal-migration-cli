import { DateTime } from 'luxon';

export function tokyoIsoDate(isoDate: string): string {
  return DateTime.fromISO(isoDate).setZone('Asia/Tokyo').toISODate();
}
