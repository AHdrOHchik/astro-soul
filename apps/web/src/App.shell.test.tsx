import { render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { Me, PlanOffer } from './api';
import { ru } from './i18n/ru';
import {
  apiError,
  cataloguePlans,
  chartResult,
  fakeAnalytics,
  fakeApi,
  fakeKeys,
  fakeTelegram,
  fakeTermsReload,
  me,
  mePaid,
  meWithChart,
  REPORT_ID,
  SOLAR_ID,
  solarAlreadyExists,
  solarNoBirthTime,
  solarReady,
  solarSections,
  report,
  sections,
  setupUser,
  TODAY,
} from './test/fixtures';

/**
 * The bottom panel is a part of the shell, not of a screen (round 48). These tests check that it is in the
 * document and on screen on every route and in the states a screen can be in — not that a screenshot looks right.
 */

type FakeApi = ReturnType<typeof fakeApi>;

function returning(profile: Me, prepare?: (api: FakeApi) => void, options: { strict?: boolean } = {}) {
  const api = fakeApi();
  api.getMe.mockResolvedValue(profile);
  api.getCurrentChart.mockResolvedValue({ ...chartResult, is_restored: true });
  prepare?.(api);
  const telegram = fakeTelegram();
  const user = setupUser();
  const app = (
    <App
      api={api}
      telegram={telegram}
      apiBaseUrl="https://api.test"
      keys={fakeKeys()}
      track={fakeAnalytics().track}
      termsReload={fakeTermsReload()}
      today={TODAY}
      subscriptions
    />
  );
  const view = render(options.strict === true ? <StrictMode>{app}</StrictMode> : app);
  return { api, telegram, user, ...view };
}

/** The panel exists in the DOM, and it is on screen (`toBeVisible` is not a screenshot: jsdom answers it). */
function expectPanel() {
  const nav = screen.getByTestId('bottom-nav');
  expect(nav).toBeInTheDocument();
  expect(nav).toBeVisible();
  return nav;
}

const tab = (label: string) => screen.getByRole('button', { name: label });

afterEach(() => {
  vi.useRealTimers();
});

describe('App shell: the bottom panel is always there', () => {
  it('is on every main tab', async () => {
    const { user } = returning(meWithChart);

    await screen.findByRole('heading', { name: ru.chart.title, level: 1 });
    expectPanel();

    for (const [label, title] of [
      ['Сегодня', 'Сегодня'],
      ['Спросить', 'Спросить карту'],
      ['Кабинет', ru.settings.title],
      ['Карта', ru.chart.title],
    ] as const) {
      await user.click(tab(label));
      expect(await screen.findByRole('heading', { name: title, level: 1 })).toBeInTheDocument();
      const nav = expectPanel();
      expect(within(nav).getByRole('button', { name: label })).toHaveAttribute('aria-current', 'page');
    }
  });

  it('is on the welcome screen and stays through the birth data to the chart', async () => {
    const { user } = returning(me);

    await screen.findByRole('button', { name: ru.welcome.start });
    expectPanel();

    await user.click(screen.getByRole('button', { name: ru.welcome.start }));
    expect(await screen.findByRole('heading', { name: ru.consent.title, level: 1 })).toBeInTheDocument();
    expectPanel();

    await user.click(screen.getByRole('checkbox', { name: ru.consent.checkbox }));
    await user.click(screen.getByRole('button', { name: ru.consent.submit }));
    expect(await screen.findByRole('heading', { name: ru.birthDate.title, level: 1 })).toBeInTheDocument();
    expectPanel();

    await user.keyboard('17051994');
    await user.click(screen.getByRole('button', { name: ru.common.next }));
    expect(await screen.findByRole('heading', { name: ru.birthTime.title, level: 1 })).toBeInTheDocument();
    expectPanel();

    await user.click(screen.getByRole('radio', { name: ru.birthTime.options.exact.title }));
    await user.keyboard('1430');
    await user.click(screen.getByRole('button', { name: ru.common.next }));
    expect(await screen.findByRole('heading', { name: ru.birthPlace.title, level: 1 })).toBeInTheDocument();
    expectPanel();
  });

  it('is on the report screen and on the way back', async () => {
    const { user } = returning(
      { ...mePaid, latest_report_id: REPORT_ID },
      (fake) => {
        fake.getReport.mockResolvedValue({ ...report, status: 'ready', progress: 100, sections });
      },
    );

    await user.click(await screen.findByRole('button', { name: ru.chart.openReport }));
    expect(await screen.findByRole('region', { name: sections[0]?.title })).toBeInTheDocument();
    expectPanel();
  });

  it('is on the year screen, opened from the cabinet, and stays on the day it is built', async () => {
    const { user } = returning(mePaid, (fake) => {
      fake.getSolar.mockResolvedValue(solarNoBirthTime);
    });

    await screen.findByRole('heading', { name: ru.chart.title, level: 1 });
    await user.click(tab('Кабинет'));
    expect(await screen.findByRole('heading', { name: ru.settings.title, level: 1 })).toBeInTheDocument();

    // The year is entered from the one place the app offers it, and the cabinet keeps its tab.
    await user.click(screen.getByRole('button', { name: ru.solar.entryBuild }));
    expect(await screen.findByText(ru.solar.housesTitle)).toBeInTheDocument();
    expect(screen.getByText(ru.solar.housesText)).toBeInTheDocument();
    // The borders of the year are read in the zone of the birth place from the chart the app holds, not
    // in the zone of the device: the fixture was born in Kazan (UTC+3), 04:12 UTC is 07:12 there.
    expect(await screen.findByText('17 мая 2026, 07:12')).toBeInTheDocument();
    expect(screen.getByText('17 мая 2027, 13:05')).toBeInTheDocument();
    expect(screen.queryByText(/\d{4}-\d{2}-\d{2}T/u)).not.toBeInTheDocument();
    const nav = expectPanel();
    expect(within(nav).getByRole('button', { name: 'Кабинет' })).toHaveAttribute('aria-current', 'page');
  });

  it('opens the year that already exists from one tap in the cabinet, without a second order', async () => {
    const { api, user } = returning(mePaid, (fake) => {
      // The server says the year exists and names it: the tap that asked for a year must land in that year.
      fake.createSolar.mockRejectedValueOnce(solarAlreadyExists({ solarId: SOLAR_ID }));
      fake.getSolar.mockResolvedValue(solarReady);
    });

    await screen.findByRole('heading', { name: ru.chart.title, level: 1 });
    await user.click(tab('Кабинет'));
    await screen.findByRole('heading', { name: ru.settings.title, level: 1 });
    await user.click(screen.getByRole('button', { name: ru.solar.entryBuild }));

    // One tap, and the chapters of the existing year are on screen — no message about an error, no retry.
    expect(await screen.findByRole('heading', { level: 2, name: solarSections[0]?.title ?? '' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: ru.solar.existsTitle })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: ru.solar.retry })).not.toBeInTheDocument();
    expect(api.createSolar).toHaveBeenCalledTimes(1);
    expect(api.getSolar).toHaveBeenCalledTimes(1);
    expect(api.getSolar.mock.calls[0]?.[0]).toBe(SOLAR_ID);
    // The right to the year was not spent again, and no report was ordered on the way: one order, one read.
    expect(api.orderReport).not.toHaveBeenCalled();
    // The panel of the navigation is still the shell's, and the cabinet keeps its tab.
    const nav = expectPanel();
    expect(within(nav).getByRole('button', { name: 'Кабинет' })).toHaveAttribute('aria-current', 'page');
  });

  it('is on the code activation screen', async () => {
    const { user } = returning(meWithChart);

    await user.click(await screen.findByRole('button', { name: 'Кабинет' }));
    await user.click(await screen.findByRole('button', { name: new RegExp(ru.accessCode.entry.title) }));
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(ru.accessCode.title);
    expectPanel();
  });

  it('survives the price list loading, failing and loading again', async () => {
    let answer: (plans: PlanOffer[]) => void = () => undefined;
    const pending = new Promise<PlanOffer[]>((resolve) => {
      answer = resolve;
    });
    const { user } = returning(meWithChart, (fake) => {
      fake.getPlans.mockReturnValueOnce(pending);
      fake.getPlans.mockRejectedValueOnce(apiError('INTERNAL', { status: 500 }));
    });

    await screen.findByRole('heading', { name: ru.chart.title, level: 1 });
    // Loading: the request for the price list is in flight and the panel is already there.
    await user.click(tab('Кабинет'));
    expect(await screen.findByRole('heading', { name: ru.settings.title, level: 1 })).toBeInTheDocument();
    expectPanel();

    // The failure of the catalogue is a state of a screen, never a reason to take the panel away.
    answer(cataloguePlans);
    expectPanel();

    await user.click(tab('Карта'));
    await screen.findByRole('heading', { name: ru.chart.title, level: 1 });
    await user.click(tab('Кабинет'));
    await screen.findByRole('heading', { name: ru.settings.title, level: 1 });
    expectPanel();
  });

  it('is in the document and visible after a sheet is opened and closed', async () => {
    const { user } = returning(meWithChart);

    await screen.findByRole('heading', { name: ru.chart.title, level: 1 });
    expectPanel();

    await user.click(screen.getByRole('button', { name: ru.chart.share }));
    expect(await screen.findByRole('region', { name: ru.shareCard.sheetTitle })).toBeInTheDocument();
    expectPanel();

    await user.click(screen.getByRole('button', { name: ru.shareCard.close }));
    expect(screen.queryByRole('region', { name: ru.shareCard.sheetTitle })).not.toBeInTheDocument();
    expectPanel();
  });

  it('keeps the panel while a cancelled price request is in flight', async () => {
    const { user } = returning(meWithChart, (fake) => {
      // A request that never answers: cancelled on the next screen visit, the panel must not care.
      fake.getPlans.mockReturnValue(new Promise<PlanOffer[]>(() => undefined));
    });

    await screen.findByRole('heading', { name: ru.chart.title, level: 1 });
    expectPanel();

    await user.click(tab('Кабинет'));
    expect(await screen.findByRole('heading', { name: ru.settings.title, level: 1 })).toBeInTheDocument();
    expectPanel();

    await user.click(tab('Карта'));
    expect(await screen.findByRole('heading', { name: ru.chart.title, level: 1 })).toBeInTheDocument();
    expectPanel();
  });
});
