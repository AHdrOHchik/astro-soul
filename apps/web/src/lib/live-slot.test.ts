import { describe, expect, it } from 'vitest';
import { liveSlot } from './live-slot';

/**
 * Round 51: the app used to keep one memory per API instance for whatever was asked first, so an empty answer
 * to one question could be read as the answer to another. The resource name is now part of the key.
 */
describe('liveSlot', () => {
  it('gives every resource of one source its own slot', () => {
    const source = {};

    const plans = liveSlot(source, 'plans', () => ({ value: null as string[] | null }));
    const saved = liveSlot(source, 'compatibilities', () => ({ value: null as string[] | null }));

    expect(plans).not.toBe(saved);
    // One answer lands in one slot and nowhere else.
    plans.value = [];
    expect(saved.value).toBeNull();
  });

  it('returns the same slot while the source lives, and a new one for another source', () => {
    const source = {};
    const first = liveSlot(source, 'plans', () => ({ value: 0 }));
    expect(liveSlot(source, 'plans', () => ({ value: 1 }))).toBe(first);
    // The source is held weakly: a new session starts with nothing remembered.
    expect(liveSlot({}, 'plans', () => ({ value: 1 }))).not.toBe(first);
  });

  it('creates the slot once, even if two screens ask at the same moment', () => {
    const source = {};
    let created = 0;
    const create = () => {
      created += 1;
      return { value: created };
    };
    liveSlot(source, 'plans', create);
    liveSlot(source, 'plans', create);
    expect(created).toBe(1);
  });
});
