import dayjs from 'dayjs';

export function meetingHour(iso: string): number {
  const meeting = dayjs(iso);
  return meeting.hour();
}
