import dayjs from 'dayjs';

export function scheduleFollowUp(): string {
  let dt = dayjs();
  dt = dt.add(1, 'day');
  dt = dt.tz('utc');
  return dt.format();
}
