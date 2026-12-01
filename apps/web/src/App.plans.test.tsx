import { render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { ru } from './i18n/ru';
import {
  cataloguePlans,
  chartResult,
  fakeAnalytics,
  fakeApi,
  fakeKeys,
  fakeTelegram,
  fakeTermsReload,
  meWithChart,
  setupUser,
  TODAY,
} from './test/fixtures';

/**
 * The cabinet, end to end, for the report of round 48: «тарифы не показываются, в сети `plans` — cancelled».
 *
 * The price of the empty history used to be asked for on the page request's signal, after the page had reported
 * its cache — and that cache was a dependency of the effect that asked. Its cleanup aborted the question it had
 * just started, so the answer never came and the card stayed on «Загружаем цену…».
 */

const COMPAT_STARS = cataloguePlans.find((plan) => plan.plan_code === 'compat_249')?.stars ?? 0;

function setup(options: { strict?: boolean; plansPending?: boolean } = {}) {
  const api = fakeApi();
  const signals: (AbortSignal | undefined)[] = [];
  let answer: (plans: typeof cataloguePlans) => void = () => undefined;
  const pending = new Promise<typeof cataloguePlans>((resolve) => {
    answer = resolve;
  });
  api.getMe.mockResolvedValue(meWithChart);
  api.getCurrentChart.mockResolvedValue({ ...chartResult, is_restored: true });
  api.getCompatibilities.mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0, quota: { kind: 'none', left: 0, resets_at: null } });
  api.getPlans.mockImplementation((signal) => {
    signals.push(signal);
    return options.plansPending === true ? pending : Promise.resolve(cataloguePlans);
  });
  const user = setupUser();
  const app = (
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
  const view = render(options.strict === true ? <StrictMode>{app}</StrictMode> : app);
  return { api, signals, answer, user, ...view };
}

describe('App: the price of the empty cabinet', () => {
  it('shows the server price and leaves no catalogue request cancelled', async () => {
    const { signals, user } = setup();

    await screen.findByRole('heading', { name: ru.chart.title, level: 1 });
    await user.click(screen.getByRole('button', { name: 'Кабинет' }));

    // The entry card and the empty history show the same server price: both come from the one catalogue.
    expect(await screen.findAllByRole('button', { name: ru.compatibility.buy(COMPAT_STARS) })).toHaveLength(2);
    expect(screen.queryByText(ru.compatibility.listPriceLoading)).not.toBeInTheDocument();
    // Nothing was cancelled: every question that was asked got its answer.
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.filter((signal) => signal?.aborted === true)).toHaveLength(0);
  });

  it('asks once under StrictMode and shows the same price', async () => {
    const { api, signals, user } = setup({ strict: true });

    await screen.findByRole('heading', { name: ru.chart.title, level: 1 });
    await user.click(screen.getByRole('button', { name: 'Кабинет' }));

    // The entry card and the empty history show the same server price: both come from the one catalogue.
    expect(await screen.findAllByRole('button', { name: ru.compatibility.buy(COMPAT_STARS) })).toHaveLength(2);
    // The chart screen asks for the subscription price, the cabinet for the compatibility one: two screens, two
    // questions, and neither of them is asked twice because React mounted a component twice.
    expect(api.getPlans.mock.calls.length).toBeLessThanOrEqual(2);
    expect(signals.filter((signal) => signal?.aborted === true)).toHaveLength(0);
  });

  it('keeps «Загружаем цену…» while the catalogue is unanswered, never «цены нет»', async () => {
    const { answer, signals, user } = setup({ plansPending: true });

    await screen.findByRole('heading', { name: ru.chart.title, level: 1 });
    await user.click(screen.getByRole('button', { name: 'Кабинет' }));

    expect(await screen.findByText(ru.compatibility.listPriceLoading)).toBeInTheDocument();
    expect(screen.queryByText(ru.compatibility.noPrice)).not.toBeInTheDocument();
    expect(signals.filter((signal) => signal?.aborted === true)).toHaveLength(0);

    answer(cataloguePlans);
    // The entry card and the empty history show the same server price: both come from the one catalogue.
    expect(await screen.findAllByRole('button', { name: ru.compatibility.buy(COMPAT_STARS) })).toHaveLength(2);
  });
});
