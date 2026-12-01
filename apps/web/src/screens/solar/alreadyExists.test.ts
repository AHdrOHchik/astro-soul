import { describe, expect, it } from 'vitest';
import { apiError, solarAlreadyExists, SOLAR_ID } from '../../test/fixtures';
import { existingYearOf } from './alreadyExists';

/**
 * `422 solar_already_exists` as data, not as a message: the year it names is the only way into it
 * (round 51). `details.solar_id` is not in the contract yet, so it is read through one local type.
 */
describe('existingYearOf', () => {
  it('names the year the answer carries', () => {
    expect(existingYearOf(solarAlreadyExists({ solarId: SOLAR_ID, status: 'ready' }))).toEqual({
      solarId: SOLAR_ID,
      status: 'ready',
    });
  });

  it('keeps the status it can read and drops one it cannot', () => {
    expect(existingYearOf(solarAlreadyExists({ status: 'pending' }))?.status).toBe('pending');
    expect(existingYearOf(solarAlreadyExists({ status: 'assembling' as never }))?.status).toBeNull();
  });

  it('names no year for a server that names only the order', () => {
    // A year is not opened by the id of its order: `report_id` is never read as a year id.
    expect(existingYearOf(solarAlreadyExists({ solarId: null }))).toEqual({ solarId: null, status: 'ready' });
  });

  it('is null for anything that is not that answer: another reason, another status, not an answer at all', () => {
    const otherReason = apiError('VALIDATION_FAILED', { status: 422, details: { reason: 'chart_required' } });
    const otherStatus = apiError('VALIDATION_FAILED', { status: 400, details: { reason: 'solar_already_exists', solar_id: SOLAR_ID } });
    const notAnError = new Error('boom');
    expect(existingYearOf(otherReason)).toBeNull();
    expect(existingYearOf(otherStatus)).toBeNull();
    expect(existingYearOf(notAnError)).toBeNull();
    expect(existingYearOf(undefined)).toBeNull();
  });

  it('does not take an empty or a non-string id for a year', () => {
    const empty = apiError('VALIDATION_FAILED', { status: 422, details: { reason: 'solar_already_exists', solar_id: '  ' } });
    const numeric = apiError('VALIDATION_FAILED', { status: 422, details: { reason: 'solar_already_exists', solar_id: 42 } });
    expect(existingYearOf(empty)?.solarId).toBeNull();
    expect(existingYearOf(numeric)?.solarId).toBeNull();
  });
});
