import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me, Solar } from '../../api';
import type { IdempotencyKeys } from '../../lib/idempotency';
import { ru } from '../../i18n/ru';
import {
  apiError,
  chart,
  fakeAnalytics,
  fakeApi,
  fakeKeys,
  fakeTelegram,
  meAllAccess,
  setupUser,
  SOLAR_BIRTH_TZ,
  SOLAR_ID,
  SOLAR_OTHER_TZ,
  solarBorders,
  solarFailed,
  solarAlreadyExists,
  solarNoBirthTime,
  solarPending,
  solarReady,
  solarSections,
} from '../../test/fixtures';
import { SolarScreen, type SolarScreenProps } from './SolarScreen';
import { SOLAR_POLL_DELAYS_MS } from './useSolar';

const copy = ru.solar;

interface SetupOptions {
  api?: ReturnType<typeof fakeApi>;
  /** What every answer about the year is; a ready year by default. */
  answer?: Solar;
  /** `Me` as the server sent it; a subscriber by default: the year is open for any chart. */
  me?: Me;
  props?: Partial<SolarScreenProps>;
  /** The keys as the app keeps them: across two mounts, a year already taken must not be ordered again. */
  keys?: IdempotencyKeys;
  /** A clock only the test moves: for the tests that count the questions to the millisecond. */
  manualClock?: boolean;
}

function setup({ api = fakeApi(), answer, me = meAllAccess, props, keys = fakeKeys(), manualClock = false }: SetupOptions = {}) {
  if (answer !== undefined) api.getSolar.mockResolvedValue(answer);
  const telegram = fakeTelegram();
  const analytics = fakeAnalytics();
  const user = setupUser({ manual: manualClock });
  const view = render(
    <SolarScreen
      api={api}
      keys={keys}
      me={me}
      chartId={chart.chart_id}
      solarId={null}
      orderAtOnce={false}
      track={analytics.track}
      telegram={telegram}
      supportLink=""
      {...props}
    />,
  );
  return { api, telegram, analytics, keys, user, ...view };
}

/** Lets the clock run for `ms`, and the answers that follow it arrive. */
const pass = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const build = () => screen.getByRole('button', { name: copy.build });

beforeEach(() => {
  // Every test starts on the real clock: the timers of the one before it are not its own.
  vi.useRealTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('SolarScreen: ordering the year', () => {
  it('sends the same Idempotency-Key when the order is repeated, and keeps a new one after the year was taken', async () => {
    const api = fakeApi();
    // The first two attempts are lost on the way: the screen offers to repeat, and a repeat is the same order.
    api.createSolar.mockRejectedValueOnce(apiError('NETWORK', { status: 0 })).mockRejectedValueOnce(apiError('TIMEOUT', { status: 0 }));
    const keys = fakeKeys();
    const { user } = setup({ api, keys });

    await user.click(build());
    expect(api.createSolar).toHaveBeenCalledTimes(1);
    const [firstBody, firstKey] = api.createSolar.mock.calls[0] ?? [];
    expect(firstBody).toEqual({ chart_id: chart.chart_id });
    expect(firstKey).toEqual(expect.any(String));
    // The key the app holds for this chart is the one it just sent.
    expect(keys.current(chart.chart_id, 'solar')).toBe(firstKey);

    await user.click(screen.getByRole('button', { name: copy.retry }));
    expect(api.createSolar).toHaveBeenCalledTimes(2);
    // The same key: a double tap or a lost answer must not become a second year.
    expect(api.createSolar.mock.calls[1]?.[1]).toBe(firstKey);

    // The attempt that went through: the year is taken, and the next order is another product.
    await user.click(screen.getByRole('button', { name: copy.retry }));
    expect(api.createSolar).toHaveBeenCalledTimes(3);
    expect(api.createSolar.mock.calls[2]?.[1]).toBe(firstKey);
    // The screen switched to the year the order made, not to one of its own making.
    expect(api.getSolar.mock.calls[0]?.[0]).toBe(solarPending.solar_id);

    // After a year is taken the kept key is gone: the next year cannot be ordered under it.
    expect(keys.current(chart.chart_id, 'solar')).not.toBe(firstKey);
  });

  it('opens the year the server named in `solar_already_exists`: one tap, no error, no second order', async () => {
    const api = fakeApi();
    api.createSolar.mockRejectedValueOnce(solarAlreadyExists({ solarId: SOLAR_ID, status: 'ready' }));
    api.getSolar.mockResolvedValue(solarReady);
    const { user } = setup({ api });

    await user.click(build());

    // The year is on screen with its chapters: the tap that asked for a year opened the one that exists.
    expect(await screen.findByRole('heading', { level: 2, name: solarSections[0]?.title ?? '' })).toBeInTheDocument();
    expect(screen.getByText(solarSections[0]?.body_md ?? '')).toBeInTheDocument();

    // Not news of a failure and not a dead end: no error, no «год уже есть», no retry.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(copy.existsTitle)).not.toBeInTheDocument();
    expect(screen.queryByText(copy.orderFailedTitle)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: copy.retry })).not.toBeInTheDocument();

    // The existing year is read by its own id, named by the server, and read once.
    expect(api.getSolar).toHaveBeenCalledTimes(1);
    expect(api.getSolar.mock.calls[0]?.[0]).toBe(SOLAR_ID);
  });

  it('asks the server once to order and once to read: the right is not spent again by the existing year', async () => {
    const api = fakeApi();
    api.createSolar.mockRejectedValueOnce(solarAlreadyExists({ solarId: SOLAR_ID, status: 'ready' }));
    const { user } = setup({ api });

    await user.click(build());
    await screen.findByRole('heading', { level: 2, name: solarSections[0]?.title ?? '' });

    // One order attempted, one year read: no second POST, and nothing of the order repeated.
    expect(api.createSolar).toHaveBeenCalledTimes(1);
    expect(api.getSolar).toHaveBeenCalledTimes(1);
    // The year that was read is the one the answer named, not one the app made up from the order.
    expect(api.getSolar.mock.calls[0]?.[0]).toBe(SOLAR_ID);
  });

  it('keeps the key of the attempt after `solar_already_exists`: a repeat is still not a second order', async () => {
    const api = fakeApi();
    api.createSolar.mockRejectedValueOnce(solarAlreadyExists({ solarId: SOLAR_ID }));
    const keys = fakeKeys();
    const { user } = setup({ api, keys });

    await user.click(build());
    await screen.findByRole('heading', { level: 2, name: solarSections[0]?.title ?? '' });

    // The key sent with the attempt is the key the app still holds: no order was made, so none was renewed.
    const sentKey = api.createSolar.mock.calls[0]?.[1];
    expect(sentKey).toEqual(expect.any(String));
    expect(keys.current(chart.chart_id, 'solar')).toBe(sentKey);
    expect(api.createSolar).toHaveBeenCalledTimes(1);
  });

  it('says the year already exists as news when an older server names no year, and offers no retry', async () => {
    const api = fakeApi();
    // A server before iteration 50: `details` carries the order, and no `solar_id`.
    api.createSolar.mockRejectedValueOnce(solarAlreadyExists({ solarId: null, status: 'ready' }));
    const { user } = setup({ api });

    await user.click(build());

    expect(await screen.findByRole('heading', { level: 2, name: copy.existsTitle })).toBeInTheDocument();
    expect(screen.getByText(copy.existsReady)).toBeInTheDocument();
    // Why the year cannot be opened from here is said plainly, and nothing that sounds like a failure.
    expect(screen.getByText(copy.existsNoId)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(copy.orderFailedTitle)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: copy.retry })).not.toBeInTheDocument();
    // No year id was invented out of the order's `report_id`, so no year was asked for.
    expect(api.getSolar).not.toHaveBeenCalled();
  });

  it('shows the year as unavailable when the right is not there, without a price and without an alarm', async () => {
    const api = fakeApi();
    api.createSolar.mockRejectedValueOnce(
      apiError('PAYMENT_REQUIRED', { status: 402, details: { reason: 'report_not_paid' } }),
    );
    const { user } = setup({ api });

    await user.click(build());

    expect(await screen.findByRole('heading', { level: 2, name: copy.noAccessTitle })).toBeInTheDocument();
    expect(screen.getByText(copy.noAccessText)).toBeInTheDocument();
    // Calm: no error is announced, and no price is invented for a product the catalogue does not sell.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/₽|звёзд|купить/i)).not.toBeInTheDocument();
  });

  it('says a closed breaker is temporary, and waits for the tap instead of retrying on its own', async () => {
    const api = fakeApi();
    api.createSolar.mockRejectedValueOnce(
      apiError('UPSTREAM_LLM', { status: 503, details: { reason: 'solar_breaker_open', retry_after_ms: 900_000 } }),
    );
    const { user } = setup({ api });

    await user.click(build());
    expect(await screen.findByRole('heading', { level: 2, name: copy.breakerTitle })).toBeInTheDocument();

    // No loop: the app asks nothing more by itself, however long the screen stays open.
    await pass(60_000);
    expect(api.createSolar).toHaveBeenCalledTimes(1);
  });
});

describe('SolarScreen: the year being built', () => {
  it('offers to build the year again after a failure, and it is a new order', async () => {
    const api = fakeApi();
    api.createSolar.mockResolvedValue(solarPending);
    const { user } = setup({ api, answer: solarFailed, props: { solarId: SOLAR_ID } });

    expect(await screen.findByRole('heading', { level: 2, name: copy.failedTitle })).toBeInTheDocument();
    expect(screen.getByText(copy.failedText)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: copy.retry }));

    expect(api.createSolar).toHaveBeenCalledTimes(1);
    // The right came back with the failure: the rebuild is asked for with a new key, and it is free.
    expect(api.createSolar.mock.calls[0]?.[0]).toEqual({ chart_id: chart.chart_id });
    expect(await screen.findByRole('heading', { level: 2, name: copy.pendingTitle })).toBeInTheDocument();
  });
});

  it('shows the server\'s progress and asks at most once per cycle, stopping when the year is ready', async () => {
    const api = fakeApi();
    api.createSolar.mockResolvedValueOnce({ ...solarPending, progress: 20 });
    api.getSolar
      // The first two answers bring the same thing: the pause between questions grows.
      .mockResolvedValueOnce({ ...solarPending, progress: 60 })
      .mockResolvedValueOnce({ ...solarPending, progress: 60 })
      .mockResolvedValue(solarReady);
    setup({ api, manualClock: true });
    const asked = () => api.getSolar.mock.calls.length;

    // A clock only the test moves: every answer needs a tick of its own.
    await pass(0);
    fireEvent.click(screen.getByRole('button', { name: copy.build }));
    await pass(0);
    await pass(0);

    expect(api.createSolar).toHaveBeenCalledTimes(1);
    // The order said `pending`: the server's progress is on screen, not a spinner of the app's own.
    expect(screen.getByRole('heading', { level: 2, name: copy.pendingTitle })).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: copy.progressLabel })).toHaveAttribute('value', '60');
    // The year is the one the server named, and the first question about it has already been asked.
    expect(api.getSolar.mock.calls[0]?.[0]).toBe(SOLAR_ID);
    expect(asked()).toBe(1);

    // Not a millisecond early, and not one question at a time more than the pause allows.
    await pass(SOLAR_POLL_DELAYS_MS[0] - 1);
    expect(asked()).toBe(1);
    await pass(1);
    await pass(0);
    expect(asked()).toBe(2);

    // Nothing new came back: the pause doubles, and it never goes past ten seconds.
    await pass(SOLAR_POLL_DELAYS_MS[1] - 1);
    expect(asked()).toBe(2);
    await pass(1);
    await pass(0);
    expect(asked()).toBe(3);
    expect(SOLAR_POLL_DELAYS_MS[2]).toBe(10_000);

    // The last answer is `ready`: the questions stop, and they do not start again.
    expect(screen.getByRole('heading', { level: 2, name: solarSections[0]?.title ?? '' })).toBeInTheDocument();
    const final = asked();
    await pass(SOLAR_POLL_DELAYS_MS[2] * 10);
    expect(asked()).toBe(final);
    expect(api.createSolar).toHaveBeenCalledTimes(1);
  });

describe('SolarScreen: the year that is ready', () => {
  it('shows the borders the server sent, in the time of the birth place, and not the UTC moment', async () => {
    const { unmount } = setup({ answer: solarReady, props: { solarId: SOLAR_ID } });

    expect(await screen.findByText(solarReady.return_local ?? '')).toBeInTheDocument();
    expect(screen.getByText(solarReady.place_label ?? '')).toBeInTheDocument();
    // The UTC moment the server also sent is not what the reader is shown.
    expect(screen.queryByText(solarReady.solar_year_start)).not.toBeInTheDocument();

    // The screen is drawn from the answer, not from a copy of it: another answer is another screen.
    unmount();
    const other: Solar = { ...solarReady, return_local: '18 мая 2027 г., 09:40', place_label: 'Тбилиси, GE' };
    setup({ answer: other, props: { solarId: SOLAR_ID } });

    expect(await screen.findByText('18 мая 2027 г., 09:40')).toBeInTheDocument();
    expect(screen.queryByText(solarReady.return_local ?? '')).not.toBeInTheDocument();
  });

  it('reads both borders of the year in the birth place\'s clock and never puts a UTC moment on screen', async () => {
    setup({ answer: solarBorders, props: { solarId: SOLAR_ID, birthTimeZone: SOLAR_BIRTH_TZ } });

    // 2026-10-06T21:19:00Z is 7 October 00:19 where the person was born, and 2027-10-07T03:07:05.289Z is 06:07.
    expect(await screen.findByText('7 октября 2026, 00:19')).toBeInTheDocument();
    expect(screen.getByText('7 октября 2027, 06:07')).toBeInTheDocument();
    expect(screen.getByText(copy.localTimeNote)).toBeInTheDocument();
    expect(screen.getByText('Донецк, UA')).toBeInTheDocument();

    // No machine string reaches the screen, and the wording of another clock (22:19 in the fixture) is not used.
    expect(screen.queryByText(/\d{4}-\d{2}-\d{2}T/u)).not.toBeInTheDocument();
    expect(screen.queryByText(/22:19/u)).not.toBeInTheDocument();
  });

  it('moves both borders when the data names another zone: the clock comes from the data, not the device', async () => {
    const first = setup({ answer: solarBorders, props: { solarId: SOLAR_ID, birthTimeZone: SOLAR_BIRTH_TZ } });
    expect(await screen.findByText('7 октября 2026, 00:19')).toBeInTheDocument();

    // Two hours east — two hours later on both borders, and nowhere else.
    first.unmount();
    setup({ answer: solarBorders, props: { solarId: SOLAR_ID, birthTimeZone: SOLAR_OTHER_TZ } });

    expect(await screen.findByText('7 октября 2026, 02:19')).toBeInTheDocument();
    expect(screen.getByText('7 октября 2027, 08:07')).toBeInTheDocument();
    expect(screen.queryByText('7 октября 2026, 00:19')).not.toBeInTheDocument();
    expect(screen.queryByText('7 октября 2027, 06:07')).not.toBeInTheDocument();
    expect(screen.queryByText(/\d{4}-\d{2}-\d{2}T/u)).not.toBeInTheDocument();
  });

  it('does not read an ISO word of `return_local` as a moment of the device', async () => {
    const machine: Solar = { ...solarBorders, return_local: '2026-10-07T00:19:00' };

    // Without a zone the end has no clock: the year keeps a date, and the start keeps no machine string.
    const view = setup({ answer: machine, props: { solarId: SOLAR_ID, birthTimeZone: null } });
    expect(await screen.findByText('год до 7 октября 2027')).toBeInTheDocument();
    expect(screen.queryByText(/\d{4}-\d{2}-\d{2}T/u)).not.toBeInTheDocument();
    expect(screen.queryByText(/00:19/u)).not.toBeInTheDocument();

    // With a zone the borders come from the moments themselves: the ISO word is not shown either, and not shifted.
    view.unmount();
    setup({ answer: machine, props: { solarId: SOLAR_ID, birthTimeZone: SOLAR_BIRTH_TZ } });
    expect(await screen.findByText('7 октября 2026, 00:19')).toBeInTheDocument();
    expect(screen.getByText('7 октября 2027, 06:07')).toBeInTheDocument();
    expect(screen.queryByText(/\d{4}-\d{2}-\d{2}T/u)).not.toBeInTheDocument();
  });

  it('warns that the houses are limited when the birth time is unknown, and keeps the caveats', async () => {
    setup({ answer: solarNoBirthTime, props: { solarId: SOLAR_ID } });

    expect(await screen.findByText(new RegExp(copy.housesText, 'u'))).toBeInTheDocument();
    for (const caveat of solarNoBirthTime.caveats) {
      expect(screen.getByText(caveat)).toBeInTheDocument();
    }
    // Noticeable and calm: it is next to the borders of the year, and it is not an error.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('renders the five chapters in the server\'s order and keeps the technical warnings off the screen', async () => {
    const withWarnings: Solar = {
      ...solarReady,
      warnings: [{ section: 'year_core', code: 'trimmed' }],
    };
    setup({ answer: withWarnings, props: { solarId: SOLAR_ID } });

    for (const section of solarSections) {
      const chapter = await screen.findByRole('heading', { level: 2, name: section.title });
      expect(chapter).toBeInTheDocument();
    }
    const headings = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    expect(headings).toEqual(solarSections.map((section) => section.title));
    for (const section of solarSections) {
      const region = within(screen.getByRole('region', { name: section.title }));
      expect(region.getByText(section.body_md)).toBeInTheDocument();
    }
    // The warnings are the normalizer's notes: the reader never sees them.
    expect(screen.queryByText(/trimmed|paragraphs|repeats|format/u)).not.toBeInTheDocument();
  });
});

describe('SolarScreen: what opens the year', () => {
  it('says the access could not be determined when report_access is missing, and never says it is open', async () => {
    const withoutAccess: Me = { ...meAllAccess, report_access: undefined };
    setup({ me: withoutAccess });

    expect(await screen.findByRole('heading', { level: 2, name: copy.unknownAccessTitle })).toBeInTheDocument();
    expect(screen.getByText(copy.unknownAccessText)).toBeInTheDocument();
    // No silent fallback and nothing to order on a guess.
    expect(screen.queryByRole('button', { name: copy.build })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: copy.noAccessTitle })).not.toBeInTheDocument();
  });

  it('says the year is unavailable, and not «buy it», when the server reports no right', () => {
    const api = fakeApi();
    setup({ api, me: { ...meAllAccess, report_access: { available: false, source: null, expires_at: null, chart_id: null } } });

    expect(screen.getByRole('heading', { level: 2, name: copy.noAccessTitle })).toBeInTheDocument();
    expect(api.createSolar).not.toHaveBeenCalled();
    expect(screen.queryByText(/₽|звёзд|купить/i)).not.toBeInTheDocument();
  });
});
