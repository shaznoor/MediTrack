import { formatInTimeZone, toZonedTime } from 'date-fns-tz';

/** Device IANA timezone (e.g. "Asia/Karachi"). */
export function getDeviceTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Format an instant in an explicit IANA zone (wall-clock display). */
export function formatInZone(date: Date, timeZone: string, pattern = 'HH:mm'): string {
  return formatInTimeZone(date, timeZone, pattern);
}

/** Wall-clock parts of an instant in a zone — building block for Phase 2 expansion. */
export function zonedParts(
  date: Date,
  timeZone: string,
): { year: number; month: number; day: number; hours: number; minutes: number; seconds: number } {
  const z = toZonedTime(date, timeZone);
  return {
    year: z.getFullYear(),
    month: z.getMonth() + 1,
    day: z.getDate(),
    hours: z.getHours(),
    minutes: z.getMinutes(),
    seconds: z.getSeconds(),
  };
}
