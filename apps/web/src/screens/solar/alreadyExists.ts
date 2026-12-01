import type { SolarStatus } from '../../api';
import { isApiError, type Problem } from '../../api';

/**
 * `422 solar_already_exists` as iteration 50 made it: the answer names the year that exists.
 *
 * The contract in this repository is still 1.7.0 and does not declare `details.solar_id`, and
 * `schema.gen.d.ts` is generated from it — so the field is described here, in one place, instead of being
 * written into the generated file by hand. When the contract catches up, this type goes away and the field
 * is read from `Problem` itself.
 */
export type SolarAlreadyExists = Problem & {
  details?: Problem['details'] & {
    /** The year itself (`solar_returns.id`): what `GET /solar/{solar_id}` opens. */
    solar_id?: string;
    /** The order that made it (`reports.id`): not something the year can be opened by. */
    report_id?: string;
    status?: SolarStatus;
  };
};

/** What the answer about an existing year says, once it is known to be that answer. */
export interface ExistingYear {
  /** The year to open; null when the server did not name it (a contract before iteration 50). */
  solarId: string | null;
  /** How far that year is, when the server said so. */
  status: SolarStatus | null;
}

const nonEmpty = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

/**
 * The year that exists, when the failure is the server saying so — and null for every other failure.
 *
 * `solar_already_exists` is not an error of the order: the person has the year already, and the right to it
 * was not spent by this attempt. `details.report_id` is deliberately not read as an id of a year: they are
 * two different objects, and a year asked by the id of its order would be a `404` invented by the client.
 */
export function existingYearOf(error: unknown): ExistingYear | null {
  if (!isApiError(error) || error.status !== 422) return null;
  // Annotated, not asserted: the answer carries free-form details, and this is the shape of this one.
  const details: SolarAlreadyExists['details'] = error.details;
  if (details === undefined || details.reason !== 'solar_already_exists') return null;
  const status = details.status;
  return {
    solarId: nonEmpty(details.solar_id),
    status: status === 'pending' || status === 'ready' || status === 'failed' ? status : null,
  };
}
