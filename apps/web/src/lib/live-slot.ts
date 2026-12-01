/**
 * One live answer per (source, resource) — never one answer for everything.
 *
 * Round 51: the app kept its memory in a single `WeakMap` keyed by the API instance, so the whole session had
 * one slot for whatever happened to be asked first. A price list and a page of saved results are different
 * questions with different lifetimes; a `[]` from one of them must never be read as the answer to the other.
 * The resource name is part of the key, so the two cannot meet.
 *
 * The source is held weakly: a new API instance (a new session, a new test) starts with nothing remembered.
 */
const stores = new WeakMap<object, Map<string, unknown>>();

/** The slot of one resource of one source, created once and shared by every screen that asks. */
export function liveSlot<Slot extends object>(source: object, resource: string, create: () => Slot): Slot {
  let byResource = stores.get(source);
  if (byResource === undefined) {
    byResource = new Map<string, unknown>();
    stores.set(source, byResource);
  }
  const known = byResource.get(resource);
  if (known !== undefined) return known as Slot;
  const slot = create();
  byResource.set(resource, slot);
  return slot;
}
