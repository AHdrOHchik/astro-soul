import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { isAbortError, isApiError, type PlanOffer } from '../api';
import { liveSlot } from '../lib/live-slot';
import { onReturnToScreen } from '../lib/return-to-screen';

/** The only part of the API this hook needs. */
export type PlansSource = { getPlans(signal?: AbortSignal): Promise<PlanOffer[]> };

/**
 * What the app may say about the price list right now.
 *
 * `plans` is the last answer of the server and nothing else: no constants, no `.env`, no
 * objects written by hand (round 47). While a newer answer is on its way the last one stays
 * visible — an old price beats a blank screen, and the screen says it is being refreshed.
 */
export interface PlansState {
  /** The last answer of the server; `null` until the first one arrives. */
  plans: PlanOffer[] | null;
  /** A request is on its way right now. Together with `plans` this is a refresh, not a first load. */
  loading: boolean;
  /** The last request failed. Says nothing about the prices: `plans` may still hold an older answer. */
  failed: boolean;
  /** `401`: the session is over. No price is shown and nothing is guessed in its place. */
  unauthorized: boolean;
}

export interface PlansView extends PlansState {
  /** Asks again after a failure or for a price the screen expects to be there. */
  retry: () => void;
}

interface Slot {
  state: PlansState;
  /**
   * Whether the answer in `state.plans` may outlive the screens that saw it. Only a non-empty price list may:
   * an empty one is shown to the screen that asked and then forgotten, so the next visit asks again instead of
   * reading «цены нет» from a moment when the catalogue had nothing to say (round 51).
   */
  kept: boolean;
  /** The request in flight, if any: one per price list, shared by every screen that asks. */
  flight: AbortController | null;
  listeners: Set<() => void>;
}

const EMPTY: PlansState = { plans: null, loading: false, failed: false, unauthorized: false };
/**
 * One price list per session per API instance. The catalogue is the same for every screen and
 * changes nothing between them: asking for it once is enough, and a second screen joins the
 * request instead of cancelling it (round 48 — the cabinet used to cancel its own price).
 *
 * The resource name is part of the key: this memory is the price list's alone, and an empty
 * answer to any other question can never be read here (round 51).
 */
const PRICE_LIST = 'plans';

function slotOf(source: PlansSource): Slot {
  return liveSlot(source, PRICE_LIST, () => ({ state: EMPTY, kept: false, flight: null, listeners: new Set() }));
}

function publish(slot: Slot, state: PlansState): void {
  slot.state = state;
  // Copied first: a listener may unsubscribe while it is being told.
  for (const listener of [...slot.listeners]) listener();
}

function ask(source: PlansSource, slot: Slot): void {
  // A screen that mounts while the answer is on its way waits for that answer.
  if (slot.flight !== null) return;
  const controller = new AbortController();
  slot.flight = controller;
  publish(slot, { ...slot.state, loading: true, failed: false, unauthorized: false });
  const settle = (next: PlansState, kept: boolean = slot.kept) => {
    if (slot.flight !== controller) return;
    slot.flight = null;
    slot.kept = kept;
    publish(slot, next);
  };
  source.getPlans(controller.signal).then(
    (plans) => {
      // A non-empty catalogue is worth keeping for the next screen; an empty one is an answer only for now.
      settle({ plans, loading: false, failed: false, unauthorized: false }, plans.length > 0);
    },
    (error: unknown) => {
      // A cancelled request is not an answer: nothing changes. Without prices the screen keeps
      // saying it is loading; with prices it keeps showing them (round 48).
      if (controller.signal.aborted || isAbortError(error)) {
        if (slot.flight === controller) slot.flight = null;
        return;
      }
      // Anything that is not an API failure is a bug in the app: keep it visible to developers.
      if (!isApiError(error)) console.error(error);
      // The failure is remembered for the screens that are here, and never as a price list: `kept` stays as it
      // was, so what may outlive them is still the last successful answer and nothing else.
      settle({
        ...slot.state,
        loading: false,
        failed: true,
        unauthorized: isApiError(error) && error.code === 'UNAUTHORIZED',
      });
    },
  );
}

/**
 * The server's price list, read once for the whole app.
 *
 * Every screen that shows a price asks this hook and nothing else: the request lives in one
 * place, its key is the API instance (a stable primitive-shaped dependency — there is no
 * object or array in the dependencies to re-create on every render), and a screen that
 * mounts again asks again while showing the answer it already has. A cancelled answer is
 * not an error and not an empty list.
 *
 * `enabled: false` keeps the question unasked where the price is not needed (a quota still
 * covers the purchase, a report is already open).
 */
export function usePlans(source: PlansSource, options: { enabled?: boolean } = {}): PlansView {
  const enabled = options.enabled !== false;
  const slot = slotOf(source);
  const subscribe = useCallback(
    (listener: () => void) => {
      slot.listeners.add(listener);
      return () => {
        // Leaving the screen does not cancel the question: the answer belongs to the session, and the
        // next screen would only have to ask again (round 48: that cancel was the bug).
        slot.listeners.delete(listener);
        // Nothing worth keeping and nobody listening: the answer — an empty list above all — goes with the
        // screen that asked, and the next visit asks the server instead of reading it (round 51).
        if (slot.listeners.size === 0 && !slot.kept) {
          // A question already on its way stays on its way: the next screen joins it and keeps saying it is
          // loading, so the state must not forget that (round 48: «Загружаем цену…» is not «цены нет»).
          slot.state = slot.flight === null ? EMPTY : { ...EMPTY, loading: true };
        }
      };
    },
    [slot],
  );
  const state = useSyncExternalStore(subscribe, () => slot.state);

  useEffect(() => {
    if (enabled) ask(source, slot);
  }, [source, slot, enabled]);

  useEffect(() => {
    if (!enabled) return undefined;
    // Coming back to the app is a reason to ask again: the price of a minute ago is not the price now.
    return onReturnToScreen(() => {
      ask(source, slot);
    });
  }, [source, slot, enabled]);

  const retry = useCallback(() => {
    ask(source, slot);
  }, [source, slot]);

  return { ...state, retry };
}
