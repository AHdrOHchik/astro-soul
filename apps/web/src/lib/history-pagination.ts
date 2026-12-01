export interface HistoryPageCache<Item> {
  items: Item[];
  total: number;
  /** Offset of the next server page, measured from raw server items, before UI filtering. */
  nextOffset: number;
  hasMore: boolean;
}

export const HISTORY_PAGE_SIZE = 20;

/**
 * A page worth remembering, or null when there is nothing to remember.
 *
 * Round 51: a page that came back empty was kept like any other, so a list that was empty once — the chart was
 * not loaded yet, the answer came before the sign-in settled — stayed «Всего: 0» for the whole session. An
 * empty answer may be shown, but the next visit has to ask again; a page with something on it is kept.
 */
export function keepablePage<Page extends HistoryPageCache<unknown>>(page: Page): Page | null {
  return page.items.length === 0 && page.total === 0 ? null : page;
}
