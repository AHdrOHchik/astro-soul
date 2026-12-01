import type { Solar } from '../../api';
import { formatDayIn, formatMomentIn } from '../../i18n/format';

/**
 * The year as a stretch of time, in the words a person reads.
 *
 * A solar year is an interval — from one return of the Sun to the next — so the screen has to name both
 * borders. The server sends them as UTC moments (`solar_year_start`, `solar_year_end`) and, for the start
 * only, a ready-made local wording (`return_local`); there is no zone in the `Solar` answer itself, and the
 * zone of the device is never the zone the year was counted in.
 */
export type YearBorders =
  /** Both borders, in the clock of one zone taken from the data. */
  | { kind: 'range'; from: string; to: string }
  /** No zone to format in: the start as the server worded it, and the end as a date without a time. */
  | { kind: 'startOnly'; start: string | null; until: string | null };

/**
 * A wording made for people, or null when it is a machine one.
 *
 * `return_local` is promised to be a Russian phrase, but a server that ever sends an ISO moment there
 * (`2026-10-07T00:19:00`) must not put it on screen: a person reads it as a date and cannot tell what it
 * is, and next to a readable date it looks like a second, contradicting one (round 49).
 */
export function readableLocalWording(value: string | null): string | null {
  if (value === null) return null;
  const text = value.trim();
  if (text === '' || /^\d{4}-\d{2}-\d{2}/.test(text)) return null;
  return text;
}

/**
 * The borders of the year, formatted in `timeZone` — the zone of the birth place, taken from the data.
 *
 * With a known zone both borders are printed by the same formatter in the same zone, so the two dates read
 * as one interval and cannot contradict each other. Without one, nothing is formatted in the zone of the
 * device (that would give two people two different years): the start keeps the server's own wording, and
 * the end is a date without a time.
 */
export function yearBordersOf(
  solar: Pick<Solar, 'solar_year_start' | 'solar_year_end' | 'return_local'>,
  timeZone: string | null | undefined,
): YearBorders {
  if (timeZone !== null && timeZone !== undefined) {
    const from = formatMomentIn(solar.solar_year_start, timeZone);
    const to = formatMomentIn(solar.solar_year_end, timeZone);
    if (from !== null && to !== null) return { kind: 'range', from, to };
  }
  // The calendar date of the UTC moment: no clock of the device is involved in reading it. Which day the
  // end falls on in the birth place cannot be known without its zone — that is the reason the time is gone.
  const day = solar.solar_year_end.slice(0, 10);
  return {
    kind: 'startOnly',
    start: readableLocalWording(solar.return_local),
    until: /^\d{4}-\d{2}-\d{2}$/.test(day) ? formatDayIn(`${day}T00:00:00Z`, 'UTC') : null,
  };
}
