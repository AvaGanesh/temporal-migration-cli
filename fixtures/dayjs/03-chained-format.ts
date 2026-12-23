import dayjs from 'dayjs';

export function nextWeekLabel(): string {
  return dayjs().add(7, 'day').format('YYYY-MM-DD');
}
