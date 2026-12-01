import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Track } from '../../analytics';
import { failureCodeOf, isAbortError, isApiError, type Api, type ApiErrorCode, type Solar, type SolarStatus } from '../../api';
import type { IdempotencyKeys } from '../../lib/idempotency';
import { existingYearOf } from './alreadyExists';

/** The kind the idempotency key is kept under, next to `report` and `compat`. */
const SOLAR_KIND = 'solar';

/**
 * The pause before the next question about the year, by how many answers in a row brought nothing new:
 * 3 s, then twice as long each time, 10 s at most. A year is never asked about more often than every
 * three seconds, and an answer with something new starts the row over.
 */
export const SOLAR_POLL_DELAYS_MS = [3000, 6000, 10_000] as const;

/** Failures after which the same question may still get an answer. */
const PASSING: readonly ApiErrorCode[] = ['NETWORK', 'TIMEOUT', 'INTERNAL', 'UPSTREAM_LLM', 'RATE_LIMITED', 'INVALID_RESPONSE'];

/** What the screen shows. Everything here is the server's word: no step is guessed. */
export type SolarView =
  /** Nothing is ordered and nothing is known: the button that orders. */
  | { kind: 'idle' }
  /** The order is on its way to the server. */
  | { kind: 'ordering' }
  /** The first answer about a year the app knows the id of. */
  | { kind: 'loading' }
  /** The server's last word about the year: `pending`, `ready` or `failed`. */
  | { kind: 'year'; solar: Solar }
  /**
   * `422 solar_already_exists`: the year for this solar year exists, and this session does not know its
   * id. Not an error — the state says the year is there, and names what the server said about it.
   */
  | { kind: 'exists'; status: SolarStatus | null }
  | { kind: 'error'; error: unknown; from: 'order' | 'load' };

export interface UseSolarOptions {
  api: Pick<Api, 'createSolar' | 'getSolar'>;
  keys: IdempotencyKeys;
  /** The chart the year is for; null when there is none, and then nothing is ordered. */
  chartId: string | null;
  /** A year the app already knows of: opened instead of ordering a new one. */
  solarId: string | null;
  /** Sets `Idempotency-Key` to a kept key: a repeated attempt is the same order, not a second one. */
  track: Track;
  /** Names the year as soon as the server does, so the app can open it again after leaving the screen. */
  onSolarId?: (solarId: string) => void;
  /** Every new word of the server about the year: the cabinet's entry shows the same year in short. */
  onSolar?: (solar: Solar) => void;
}

export interface SolarFlow {
  view: SolarView;
  /**
   * Orders the year. Called from a tap: the key of this attempt is taken at that moment — the one
   * already kept for this chart, or, with `renew`, a new one for a rebuild the user asks for on purpose.
   */
  order: (options?: { renew?: boolean }) => void;
  /** Asks about the year on screen again, after a failure to load it. */
  reload: () => void;
}

/** What in a year can change between two answers. The same line twice: nothing new. */
const signatureOf = (solar: Solar) =>
  [solar.status, solar.progress ?? '', solar.sections.length, solar.is_paid, solar.teaser.length].join('|');

/**
 * Orders the map of the year and follows it until the server says it is ready or failed.
 *
 * One question at a time: the answers are asked for one after another, and a second cycle cannot start
 * while one is running (round 48: the cabinet used to ask for prices in a loop it cancelled itself).
 * Leaving the screen stops the questions — the year is built on the server, and coming back picks it up.
 */
export function useSolar({ api, keys, chartId, solarId: knownSolarId, track, onSolarId, onSolar }: UseSolarOptions): SolarFlow {
  const [solarId, setSolarId] = useState<string | null>(knownSolarId);
  const [run, setRun] = useState<{ key: string; chartId: string } | null>(null);
  const [loads, setLoads] = useState(0);
  const [view, setView] = useState<SolarView>(() => {
    if (knownSolarId !== null) return { kind: 'loading' };
    return { kind: 'idle' };
  });

  // The year on screen, for the order's answer: which existing year to open, if any.
  const shownSolar = useRef<string | null>(solarId);
  useEffect(() => {
    shownSolar.current = solarId;
  });

  // The callbacks of the moment, for effects that must not start over when a parent renders.
  const latest = useRef({ track, onSolarId, onSolar });
  useEffect(() => {
    latest.current = { track, onSolarId, onSolar };
  });

  const order = useCallback<SolarFlow['order']>(
    ({ renew = false } = {}) => {
      if (chartId === null) return;
      // The key of this attempt, taken at the tap: the kept one, or a new one the user asked for on purpose.
      const key = renew ? keys.renew(chartId, SOLAR_KIND) : keys.current(chartId, SOLAR_KIND);
      // Said here, at the tap, and not in the effect: the screen answers the tap at once.
      setView({ kind: 'ordering' });
      setRun({ key, chartId });
    },
    [chartId, keys],
  );

  // The order.
  useEffect(() => {
    if (run === null) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    api.createSolar({ chart_id: run.chartId }, run.key, signal).then(
      (solar) => {
        if (signal.aborted) return;
        // The order is taken: the next order on this chart will be another product (the next solar year),
        // and it must not go out under this key.
        keys.renew(run.chartId, SOLAR_KIND);
        setRun(null);
        latest.current.onSolarId?.(solar.solar_id);
        latest.current.onSolar?.(solar);
        setSolarId(solar.solar_id);
        setView({ kind: 'year', solar });
      },
      (error: unknown) => {
        if (signal.aborted || isAbortError(error)) return;
        const existing = existingYearOf(error);
        if (existing !== null) {
          // Not a failure of the order: the year for this solar year exists, and iteration 50 names it.
          // One tap is enough — the year is opened here, without a second order and without spending the
          // right again; the key of this attempt is not renewed either, because no order was made.
          setRun(null);
          const yearId = existing.solarId ?? shownSolar.current;
          if (yearId !== null) {
            latest.current.onSolarId?.(yearId);
            setView({ kind: 'loading' });
            setSolarId(yearId);
            // The same year may already be on screen: the counter makes the question be asked again.
            setLoads((count) => count + 1);
            return;
          }
          // A server before iteration 50 names no year: the screen says the year exists and does not
          // pretend to open it. No error, no retry, and no invented id out of the order's `report_id`.
          setView({ kind: 'exists', status: existing.status });
          return;
        }
        setRun(null);
        if (!isApiError(error)) console.error(error);
        latest.current.track('error_shown', { screen: 'solar', code: failureCodeOf(error) });
        setView({ kind: 'error', error, from: 'order' });
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, keys, run]);

  // The answers about the year: one question at a time, never more often than every three seconds.
  useEffect(() => {
    if (solarId === null) return undefined;
    const asked = solarId;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asking = false;
    let over = false;
    /** Answers in a row that brought nothing new. */
    let unchanged = 0;
    let seen: string | null = null;

    const schedule = () => {
      timer = setTimeout(ask, SOLAR_POLL_DELAYS_MS[Math.min(unchanged, SOLAR_POLL_DELAYS_MS.length - 1)]);
    };

    function ask(): void {
      timer = undefined;
      // Telegram is minimised all the time: nothing is asked meanwhile, `visibilitychange` picks it up.
      if (document.hidden || asking) return;
      asking = true;
      api.getSolar(asked, signal).then(
        (solar) => {
          asking = false;
          if (signal.aborted) return;
          const signature = signatureOf(solar);
          const changed = signature !== seen;
          seen = signature;
          latest.current.onSolar?.(solar);
          setView({ kind: 'year', solar });
          if (solar.status !== 'pending') {
            over = true;
            return;
          }
          unchanged = changed ? 0 : unchanged + 1;
          if (!document.hidden) schedule();
        },
        (error: unknown) => {
          asking = false;
          if (signal.aborted || isAbortError(error)) return;
          if (!isApiError(error)) console.error(error);
          const passing = isApiError(error) && PASSING.includes(error.code);
          // A year on screen is not taken away by one lost answer: it stays, and the question is repeated.
          if (seen !== null && passing) {
            unchanged += 1;
            if (!document.hidden) schedule();
            return;
          }
          over = true;
          latest.current.track('error_shown', { screen: 'solar', code: failureCodeOf(error) });
          setView({ kind: 'error', error, from: 'load' });
        },
      );
    }

    const onVisibility = () => {
      if (document.hidden) {
        clearTimeout(timer);
        timer = undefined;
        return;
      }
      if (over || timer !== undefined || asking) return;
      unchanged = 0;
      ask();
    };

    document.addEventListener('visibilitychange', onVisibility);
    ask();
    return () => {
      // Leaving the screen stops the questions: the year is built by the server, and the next visit asks again.
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [api, solarId, loads]);

  const reload = useCallback(() => {
    setView({ kind: 'loading' });
    setLoads((count) => count + 1);
  }, []);

  // The same object between renders: a screen may depend on it without starting anything over.
  return useMemo(() => ({ view, order, reload }), [view, order, reload]);
}
