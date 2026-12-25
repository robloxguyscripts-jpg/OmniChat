// When a scheduled prompt is due. It runs once a day, at its time or, if the
// app was closed then, the next time it is open that day.
export const dayKey = (date) => `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;

export function passed(time, now) {
  const [hours, minutes] = String(time).split(':').map(Number);
  return now.getHours() * 60 + now.getMinutes() >= hours * 60 + minutes;
}

export function due(schedule, now = new Date()) {
  if (!schedule.on || !/^\d\d:\d\d$/.test(schedule.time)) return false;
  if (schedule.days === 'weekdays' && [0, 6].includes(now.getDay())) return false;
  return schedule.last !== dayKey(now) && passed(schedule.time, now);
}
