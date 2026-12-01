import { describe, expect, it } from 'vitest';
import { solarBorders, SOLAR_BIRTH_TZ, SOLAR_OTHER_TZ } from '../../test/fixtures';
import { yearBordersOf } from './yearBorders';

/**
 * The borders of the year, as the screen reads them (round 49).
 *
 * The years below are moments of the fixture: 2026-10-06T21:19:00Z and 2027-10-07T03:07:05.289Z. In the
 * birth place (UTC+3) they are 7 October 00:19 and 7 October 06:07; in a zone two hours east — 02:19 and
 * 08:07. The fixture's own `return_local` says 22:19, which is a device-ish wording and must not be used.
 */
const bordersOf = (timeZone: string | null, solar: typeof solarBorders = solarBorders) => yearBordersOf(solar, timeZone);

describe('yearBordersOf: both borders, one clock', () => {
  it('formats the start and the end in the zone the data names', () => {
    expect(bordersOf(SOLAR_BIRTH_TZ)).toEqual({ kind: 'range', from: '7 октября 2026, 00:19', to: '7 октября 2027, 06:07' });
  });

  it('reads the same moments differently when the data names another zone: two hours, both borders', () => {
    expect(bordersOf(SOLAR_OTHER_TZ)).toEqual({ kind: 'range', from: '7 октября 2026, 02:19', to: '7 октября 2027, 08:07' });
  });

  it('never takes the wording of `return_local` in place of the zone: the zone decides', () => {
    // The wording says 22:19 and the birth place is 00:19: the text belongs to another clock.
    const x = bordersOf(SOLAR_BIRTH_TZ);
    expect(x).toMatchObject({ kind: 'range' });
    expect(JSON.stringify(x)).not.toContain('22:19');
  });

  it('ignores a machine wording of `return_local` when there is a zone to format in', () => {
    const iso = { ...solarBorders, return_local: '2026-10-07T00:19:00' };
    expect(bordersOf(SOLAR_BIRTH_TZ, iso)).toEqual({ kind: 'range', from: '7 октября 2026, 00:19', to: '7 октября 2027, 06:07' });
  });
});

describe('yearBordersOf: no zone in the data', () => {
  it('keeps the server\'s wording of the start and gives the end as a date without a time', () => {
    expect(bordersOf(null)).toEqual({ kind: 'startOnly', start: '6 октября 2026 г., 22:19', until: '7 октября 2027' });
  });

  it('treats an unknown zone as no zone: never the device\'s', () => {
    expect(bordersOf('Mars/Olympus')).toEqual({ kind: 'startOnly', start: '6 октября 2026 г., 22:19', until: '7 октября 2027' });
    expect(bordersOf('')).toMatchObject({ kind: 'startOnly' });
  });

  it('refuses a machine wording of the start instead of printing an ISO moment', () => {
    const iso = { ...solarBorders, return_local: '2026-10-07T00:19:00' };
    expect(bordersOf(null, iso)).toEqual({ kind: 'startOnly', start: null, until: '7 октября 2027' });
  });

  it('keeps an empty wording out, and shows no end for a moment that is not one', () => {
    const broken = { ...solarBorders, return_local: '   ', solar_year_end: 'not a moment' };
    expect(bordersOf(null, broken)).toEqual({ kind: 'startOnly', start: null, until: null });
  });
});
