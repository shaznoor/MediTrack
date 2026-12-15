/**
 * Wall-clock ↔ instant conversion with the DST policy of ARCHITECTURE §7.4.
 * Pure TS, no library: `date-fns-tz` moves times inside a spring-forward gap
 * *earlier*, and near transitions its answer depends on the machine's own zone.
 * Offsets come from the platform's IANA data (Intl), never from local `Date`s.
 */
import type { ISODate, LocalTime } from '@meditrack/types';

const HOUR = 3_600_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

/** Wall clock of an instant in a zone, encoded as if it were UTC. Throws RangeError for unknown zones. */
function wallClock(timeZone: string, instant: number): number {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, f);
  }
  const p: Record<string, number> = {};
  for (const { type, value } of f.formatToParts(new Date(instant))) p[type] = Number(value);
  // `% 24`: some engines print midnight as 24.
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour! % 24, p.minute!, p.second!);
}

const offsetAt = (timeZone: string, instant: number) =>
  wallClock(timeZone, instant) - Math.floor(instant / 1000) * 1000;

export interface ResolvedInstant {
  /** Epoch milliseconds. */
  instant: number;
  /** True when the requested local time does not exist and the first valid instant after the gap is used. */
  shifted: boolean;
}

/**
 * Instant of a local date and time in an IANA zone.
 *  - Gap (time does not exist): first valid instant after the gap.
 *  - Overlap (time occurs twice): the first one.
 */
export function resolveLocalTime(
  date: ISODate,
  time: LocalTime,
  timeZone: string,
): ResolvedInstant {
  const local = Date.parse(`${date}T${time}:00Z`);
  if (Number.isNaN(local)) throw new RangeError('Invalid local date or time');
  // Offsets in force safely before and after any transition near this time.
  const a = local - offsetAt(timeZone, local - 26 * HOUR);
  const b = local - offsetAt(timeZone, local + 26 * HOUR);
  const valid = [a, b].filter((t) => wallClock(timeZone, t) === local);
  if (valid.length > 0) return { instant: Math.min(...valid), shifted: false };

  // In a gap: binary search (to the second) for the moment the clocks jump.
  let before = Math.min(a, b) - HOUR;
  let after = Math.max(a, b) + HOUR;
  const offset = offsetAt(timeZone, before);
  while (after - before > 1000) {
    const mid = Math.floor((before + after) / 2000) * 1000;
    if (offsetAt(timeZone, mid) === offset) before = mid;
    else after = mid;
  }
  return { instant: after, shifted: true };
}

/** Calendar date of an instant in a zone. */
export const localDateOf = (instant: number, timeZone: string): ISODate =>
  new Date(wallClock(timeZone, instant)).toISOString().slice(0, 10);

/** "HH:mm" of an instant in a zone. */
export const localTimeOf = (instant: number, timeZone: string): LocalTime =>
  new Date(wallClock(timeZone, instant)).toISOString().slice(11, 16);
