import moment from 'moment';

export function nextWeekLabel(): string {
  return moment().add(7, 'day').format('YYYY-MM-DD');
}
