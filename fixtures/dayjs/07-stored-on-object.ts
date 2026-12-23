import dayjs from 'dayjs';

export function buildEvent() {
  const createdAt = dayjs();
  return { createdAt };
}
