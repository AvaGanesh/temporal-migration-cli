import moment from 'moment';

export function meetingHour(iso: string): number {
  const meeting = moment(iso);
  return meeting.hour();
}
