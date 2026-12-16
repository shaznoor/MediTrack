import { format, parseISO } from 'date-fns';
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

/** Today's calendar date on this device (YYYY-MM-DD). */
export const todayIso = (): string => format(new Date(), 'yyyy-MM-dd');

/** "15 Dec 2026" from a date-only YYYY-MM-DD value (no timezone shift). */
export const formatDate = (isoDate: string): string => format(parseISO(isoDate), 'd MMM yyyy');

/** "15 Dec 2026, 14:05" in the device's timezone. */
export const formatDateTime = (iso: string): string => format(parseISO(iso), 'd MMM yyyy, HH:mm');

/** "Tue 15 Dec 2026" from a date-only value. */
export const formatWeekday = (isoDate: string): string =>
  format(parseISO(isoDate), 'EEE d MMM yyyy');

/** "17 December", or "Friday, 18 December" with its weekday, from a date-only value. */
export const formatDay = (isoDate: string, weekday = false): string =>
  format(parseISO(isoDate), weekday ? 'EEEE, d MMMM' : 'd MMMM');
