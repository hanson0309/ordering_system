export function defaultServiceDate(today: string, availableDates: string[], todayHasStores: boolean, now: Date): string {
  if (todayHasStores) return today
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kuala_Lumpur',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? 0)
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? 0)
  if (hour * 60 + minute < 14 * 60) return today
  return availableDates.find((date) => date > today) ?? today
}
