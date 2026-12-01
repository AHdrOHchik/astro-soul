import { describe, expect, it } from 'vitest';
import { keepablePage, type HistoryPageCache } from './history-pagination';

/** Round 51: a page with nothing on it may be shown, but it may not be remembered. */
describe('keepablePage', () => {
  const page = (items: string[], total: number): HistoryPageCache<string> => ({ items, total, nextOffset: items.length, hasMore: false });

  it('refuses an empty page', () => {
    expect(keepablePage(page([], 0))).toBeNull();
  });

  it('keeps a page with rows on it', () => {
    const kept = page(['a'], 1);
    expect(keepablePage(kept)).toBe(kept);
  });

  it('keeps a page the server counts rows for, even when none of them is shown', () => {
    // Every row was `failed` and filtered out of the list: the count is still the server's word.
    const kept = page([], 3);
    expect(keepablePage(kept)).toBe(kept);
  });

  it('keeps whatever else the cache carries', () => {
    const withQuota = { ...page([], 0), quota: { used: 1 } };
    expect(keepablePage(withQuota)).toBeNull();
    const keptWithQuota = { ...page(['a'], 1), quota: { used: 1 } };
    expect(keepablePage(keptWithQuota)?.quota).toEqual({ used: 1 });
  });
});
