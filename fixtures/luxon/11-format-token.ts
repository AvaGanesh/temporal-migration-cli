import { DateTime } from 'luxon';

export function tokyoDateLabel(isoDate: string): string {
  return DateTime.fromISO(isoDate).setZone('Asia/Tokyo').toFormat('yyyy-MM-dd');
}
