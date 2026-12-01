import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import type { CompatibilityList, Me } from './api';
import { ru } from './i18n/ru';
import {
  chartResult,
  fakeAnalytics,
  fakeApi,
  fakeKeys,
  fakeTelegram,
  fakeTermsReload,
  mePaid,
  meWithChart,
  setupUser,
  solarReady,
  solarSections,
  TODAY,
} from './test/fixtures';

/**
 * Round 51: the owner saw the saved lists stay «Всего: 0» while the server had rows, and a price list stay
 * «нет цены» — both until the mini-app was restarted, with no deployment in between. The one thing that had
 * changed was the client, so the answer was written once and read for the rest of the session.
 *
 * These tests are about that memory: an empty answer is shown to the screen that asked for it and never kept,
 * a kept page is dropped when the person comes back to the app, and one question never answers another.
 */

type FakeApi = ReturnType<typeof fakeApi>;

const SAVED = 'Сохранённый разбор';

const page = (items: CompatibilityList['items'], total: number): CompatibilityList => ({
  items,
  total,
  limit: 20,
  offset: 0,
  quota: { kind: 'purchase', left: 1, resets_at: null },
});
const NOTHING = page([], 0);
const ONE: CompatibilityList['items'] = [
  { id: 'compat-1', status: 'ready', relationship: 'friend', created_at: '2026-11-15T10:00:00Z', titles_only: [SAVED] },
];

function prepare(api: FakeApi, profile: Me = meWithChart) {
  api.getMe.mockResolvedValue(profile);
  api.getCurrentChart.mockResolvedValue({ ...chartResult, is_restored: true });
  return api;
}

const app = (api: FakeApi) => (
  <App
    api={api}
    telegram={fakeTelegram()}
    apiBaseUrl="https://api.test"
    keys={fakeKeys()}
    track={fakeAnalytics().track}
    termsReload={fakeTermsReload()}
    today={TODAY}
    subscriptions
  />
);

const tab = (label: string) => screen.getByRole('button', { name: label });

/** The cabinet is where the owner saw the lists: the tab that holds them. */
async function openCabinet(user: ReturnType<typeof setupUser>) {
  await user.click(tab('Кабинет'));
  await screen.findByRole('heading', { name: ru.settings.title, level: 1 });
}

async function openChart(user: ReturnType<typeof setupUser>) {
  await user.click(tab('Карта'));
  await screen.findByRole('heading', { name: ru.chart.title, level: 1 });
}

describe('App: what the app remembers between visits', () => {
  it('does not remember an empty list: the next visit asks again and shows the rows the server has', async () => {
    const api = prepare(fakeApi());
    // The first visit gets nothing — the chart was not loaded yet, the answer came before the sign-in settled.
    let serverHasNothing = true;
    api.getCompatibilities.mockImplementation(() => Promise.resolve(serverHasNothing ? NOTHING : page(ONE, ONE.length)));
    const user = setupUser();
    render(app(api));

    await screen.findByRole('heading', { name: ru.chart.title, level: 1 });
    await openCabinet(user);
    expect(await screen.findByText(ru.compatibility.listCount(0))).toBeInTheDocument();
    const asked = api.getCompatibilities.mock.calls.length;

    // The person leaves the cabinet and comes back: the empty answer belongs to the visit that got it.
    serverHasNothing = false;
    await openChart(user);
    await openCabinet(user);

    expect(await screen.findByText(SAVED)).toBeInTheDocument();
    expect(screen.getByText(ru.compatibility.listCount(1))).toBeInTheDocument();
    expect(api.getCompatibilities.mock.calls.length).toBeGreaterThan(asked);
  });

  it('asks again on the next visit even when the server still has nothing', async () => {
    const api = prepare(fakeApi());
    api.getCompatibilities.mockResolvedValue(NOTHING);
    const user = setupUser();
    render(app(api));

    await screen.findByRole('heading', { name: ru.chart.title, level: 1 });
    await openCabinet(user);
    expect(await screen.findByText(ru.compatibility.listCount(0))).toBeInTheDocument();
    const firstVisit = api.getCompatibilities.mock.calls.length;
    expect(firstVisit).toBeGreaterThan(0);

    await openChart(user);
    await openCabinet(user);

    expect(await screen.findByText(ru.compatibility.listCount(0))).toBeInTheDocument();
    // «Всего: 0» is an answer, not a memory: the second visit asks everything the first one asked.
    expect(api.getCompatibilities.mock.calls.length - firstVisit).toBeGreaterThanOrEqual(firstVisit);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('asks again after a request cancelled by leaving the screen, and shows no error', async () => {
    const api = prepare(fakeApi());
    let hanging = true;
    api.getCompatibilities.mockImplementation((_limit, _offset, signal) => {
      if (!hanging) return Promise.resolve(page(ONE, ONE.length));
      // The screen goes away and the answer is never given: a cancelled question is not an answer.
      return new Promise<never>((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    });
    const user = setupUser();
    render(app(api));

    await screen.findByRole('heading', { name: ru.chart.title, level: 1 });
    await openCabinet(user);
    await openChart(user);

    hanging = false;
    await openCabinet(user);

    expect(await screen.findByText(SAVED)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('drops a page it kept when the person comes back to the app', async () => {
    const api = prepare(fakeApi());
    api.getCompatibilities.mockResolvedValue(page(ONE, ONE.length));
    const user = setupUser();
    render(app(api));

    await screen.findByRole('heading', { name: ru.chart.title, level: 1 });
    await openCabinet(user);
    expect(await screen.findByText(SAVED)).toBeInTheDocument();
    const afterFirst = api.getCompatibilities.mock.calls.length;

    // A page with rows is kept on purpose: coming back from another tab does not reload the whole list.
    await openChart(user);
    await openCabinet(user);
    expect(await screen.findByText(SAVED)).toBeInTheDocument();
    const kept = api.getCompatibilities.mock.calls.length - afterFirst;
    expect(kept).toBeLessThan(afterFirst);

    // A return to the app itself (the mini-app was away) is a different thing: the page is dropped and asked.
    const beforeReturn = api.getCompatibilities.mock.calls.length;
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await openChart(user);
    await openCabinet(user);
    expect(await screen.findByText(SAVED)).toBeInTheDocument();
    expect(api.getCompatibilities.mock.calls.length - beforeReturn).toBeGreaterThan(kept);
  });

  it('does not answer the year screen with the empty list of the cabinet', async () => {
    const api = prepare(fakeApi(), mePaid);
    api.getCompatibilities.mockResolvedValue(NOTHING);
    api.getSolar.mockResolvedValue(solarReady);
    const user = setupUser();
    render(app(api));

    await screen.findByRole('heading', { name: ru.chart.title, level: 1 });
    await openCabinet(user);
    expect(await screen.findByText(ru.compatibility.listCount(0))).toBeInTheDocument();
    const plansAsked = api.getPlans.mock.calls.length;

    // Two screens in a row: the second asks for its own thing and gets its own answer.
    await user.click(screen.getByRole('button', { name: ru.solar.entryBuild }));

    expect(await screen.findByRole('heading', { level: 2, name: solarSections[0]?.title ?? '' })).toBeInTheDocument();
    expect(api.getSolar).toHaveBeenCalledTimes(1);
    // Nothing of the cabinet's empty list stands in for the year, and the year asks no price list.
    expect(screen.queryByText(ru.compatibility.listCount(0))).not.toBeInTheDocument();
    expect(api.getPlans.mock.calls.length).toBe(plansAsked);
  });

  it('shows data in a second session with the same API after the first one got nothing', async () => {
    const api = prepare(fakeApi());
    let serverHasNothing = true;
    api.getCompatibilities.mockImplementation(() => Promise.resolve(serverHasNothing ? NOTHING : page(ONE, ONE.length)));
    const user = setupUser();

    const first = render(app(api));
    await screen.findByRole('heading', { name: ru.chart.title, level: 1 });
    await openCabinet(user);
    expect(await screen.findByText(ru.compatibility.listCount(0))).toBeInTheDocument();
    first.unmount();

    // The mini-app was restarted: a new app, the same API instance. Nothing empty may survive.
    serverHasNothing = false;
    render(app(api));
    await screen.findByRole('heading', { name: ru.chart.title, level: 1 });
    await openCabinet(user);

    expect(await screen.findByText(SAVED)).toBeInTheDocument();
    expect(screen.getByText(ru.compatibility.listCount(1))).toBeInTheDocument();
  });
});
