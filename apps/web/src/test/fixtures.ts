/* Shared test doubles. All birth data here is invented. */
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import type { EventName, Track } from '../analytics';
import type {
  Api,
  AskAnswer,
  Chart,
  ChartCreateRequest,
  ChartResult,
  Compatibility,
  CompatibilityList,
  FieldError,
  Forecast,
  GeoPlace,
  Invoice,
  Me,
  PlanOffer,
  Quota,
  Report,
  ReportSection,
  Solar,
  SolarSection,
  SolarStatus,
} from '../api';
import { ApiError, type ApiErrorCode } from '../api';
import { CONSENT_VERSION } from '../i18n/ru';
import type { IdempotencyKeys } from '../lib/idempotency';
import type { TermsReload } from '../lib/termsReload';
import type { InvoiceOutcome, Telegram } from '../telegram';

/** Noon UTC: the app reads the UTC day, so the tests give the same result in any time zone. */
export const TODAY = new Date(Date.UTC(2026, 10, 10, 12));

export const kazan: GeoPlace = {
  name: 'Казань',
  region: 'Татарстан',
  country: 'RU',
  lat: 55.7963,
  lon: 49.1088,
  tz: 'Europe/Moscow',
};

export const kazanka: GeoPlace = {
  name: 'Казанка',
  region: 'Николаевская область',
  country: 'UA',
  lat: 47.8381,
  lon: 32.8236,
  tz: 'Europe/Kyiv',
};

export const entitlements: Me['entitlements'] = {
  is_active: false,
  plan: 'none',
  full_forecast: false,
  ask_per_day: 0,
  full_report: false,
  // Always in the answer since contract 1.5.4: the chart the report is bought for, or null.
  full_report_chart_id: null,
  compat_per_month: 0,
  solar_included: false,
};

/** What `POST /me/activate-code` answers for a partner code that opens full access until 12 December. */
export const activatedAllAccess: Me['entitlements'] = {
  ...entitlements,
  is_active: true,
  full_forecast: true,
  ask_per_day: 5,
  compat_per_month: 1,
  solar_included: true,
  all_access_until: '2026-12-12T12:00:00Z',
  source: 'partner',
};

/** The same for a code activated before the chart: the right is there, its term has not started. */
export const activatedPending: Me['entitlements'] = {
  ...entitlements,
  source: 'partner',
};

/** The server's «no report access» (contract 1.6.19): the field is always in `Me` of a 1.6.19 server. */
export const noReportAccess: NonNullable<Me['report_access']> = {
  available: false,
  source: null,
  expires_at: null,
  chart_id: null,
};

export const me: Me = {
  user_id: '00000000-0000-4000-8000-000000000001',
  display_name: null,
  is_new: true,
  has_profile: false,
  has_chart: false,
  chart_id: null,
  // Always in the answer since contract 1.5.3: a uuid, or null while the user has ordered no report.
  latest_report_id: null,
  subscription: { plan: 'none', is_active: false, expires_at: null, auto_renew: false },
  entitlements,
  report_access: noReportAccess,
  quotas: [],
  onboarding_step: 'birth_date',
};

/** A complete body of `POST /charts`: what the app sends once every step is filled in and the consent box is ticked. */
export const chartRequest: ChartCreateRequest = {
  birth_date: '1994-05-17',
  birth_time: '14:30',
  time_precision: 'exact',
  birth_place: kazan,
  consent: { accepted: true, version: CONSENT_VERSION },
};

export const chart: Chart = {
  chart_id: '00000000-0000-4000-8000-00000000c0de',
  created_at: '2026-11-10T09:00:00Z',
  birth: { date: '1994-05-17', time: '14:30', time_known: true, time_precision: 'exact', place: kazan },
  asc: { sign: 'Дева', degree: 4, minute: 9 },
  mc: { sign: 'Близнецы', degree: 18, minute: 44 },
  planets: [
    { key: 'sun', name: 'Солнце', sign: 'Телец', degree: 26, minute: 17, house: 9, retrograde: false },
    { key: 'moon', name: 'Луна', sign: 'Рак', degree: 3, minute: 5, house: 11, retrograde: false },
    { key: 'mercury', name: 'Меркурий', sign: 'Близнецы', degree: 11, minute: 40, house: 10, retrograde: true },
  ],
  houses: [],
  aspects: [],
  balances: {},
};

export const chartResult: ChartResult = {
  chart,
  mini_reading: {
    sun: 'Текст про Солнце.',
    moon: 'Текст про Луну.',
    asc: 'Текст про Асцендент.',
    summary: 'Начало полного разбора.',
  },
  wheel_url: `/api/v1/charts/${chart.chart_id}/wheel.svg?sig=test-signature`,
  wheel_png_url: `/api/v1/charts/${chart.chart_id}/wheel.png?sig=test-signature`,
  warnings: [],
  is_restored: false,
};

/** The same chart as the API returns it when the birth time is unknown. */
export const chartWithoutTime: ChartResult = {
  chart: {
    ...chart,
    birth: { date: '1994-05-17', time: null, time_known: false, time_precision: 'unknown', place: kazan },
    asc: null,
    mc: null,
    houses: null,
    planets: chart.planets.map((planet) => ({ ...planet, house: null })),
  },
  mini_reading: {
    sun: 'Текст про Солнце.',
    moon: 'Текст про Луну.',
    asc: 'Время рождения неизвестно — Асцендент не рассчитан',
    summary: 'Начало полного разбора.',
  },
  wheel_url: chartResult.wheel_url,
  wheel_png_url: chartResult.wheel_png_url,
  warnings: ['no_birth_time'],
  is_restored: false,
};

/** `Me` of a user who has the fixture chart and nothing bought. */
export const meWithChart: Me = { ...me, is_new: false, has_profile: true, has_chart: true, chart_id: chart.chart_id, onboarding_step: 'done' };

/** The same user with the full report bought: of the fixture chart, as the server names it. */
export const mePaid: Me = {
  ...meWithChart,
  entitlements: { ...entitlements, full_report: true, full_report_chart_id: chart.chart_id },
  report_access: { available: true, source: 'purchased', expires_at: null, chart_id: chart.chart_id },
};

/** The same user with the report opened by «всё включено» (a code): open for any chart, paid for none. */
export const meAllAccess: Me = {
  ...meWithChart,
  entitlements: { ...activatedAllAccess },
  report_access: { available: true, source: 'all_access', expires_at: '2026-12-12T12:00:00Z', chart_id: null },
};

/** The same user with one free report from a code: open for any chart, until it is used. */
export const meFreeReport: Me = {
  ...meWithChart,
  entitlements: { ...entitlements, source: 'partner', single_reports: 1 },
  report_access: { available: true, source: 'single_report', expires_at: null, chart_id: null },
};

/** The same user with a monthly subscription that renews. */
export const meSubscribed: Me = {
  ...meWithChart,
  subscription: { plan: 'month', is_active: true, expires_at: '2026-12-10T09:00:00Z', auto_renew: true },
  entitlements: { ...entitlements, is_active: true, plan: 'month', full_forecast: true, ask_per_day: 5, compat_per_month: 1 },
};

/** A Stars invoice for the full report at its usual price. */
export const reportInvoice: Invoice = {
  invoice_link: 'https://t.me/$test-invoice',
  plan_code: 'one_149',
  stars: 149,
  is_subscription: false,
  subscription_period_sec: null,
};

/** Fake authenticated tariff response; production code never embeds a copy of this catalogue. */
export const cataloguePlans: PlanOffer[] = [
  {
    plan_code: 'one_149',
    kind: 'one_off',
    stars: 149,
    period_sec: null,
    title: 'Полный разбор',
    subtitle: 'Все главы разбора по этой карте. Разовая покупка, без подписки.',
    includes: ['Все главы разбора по этой карте', 'PDF-файл'],
    test: false,
  },
  {
    plan_code: 'week_149',
    kind: 'subscription',
    stars: 149,
    period_sec: 604800,
    title: 'Подписка на неделю',
    subtitle: 'Полные прогнозы, вопросы карте и другое.',
    includes: ['Полные прогнозы каждый день', '5 вопросов карте в день'],
    test: false,
  },
  {
    plan_code: 'month_399',
    kind: 'subscription',
    stars: 399,
    period_sec: 2592000,
    title: 'Подписка на месяц',
    subtitle: 'Полные прогнозы, вопросы карте и другое.',
    includes: ['Полные прогнозы каждый день', '5 вопросов карте в день'],
    test: false,
  },
  {
    plan_code: 'year_2990',
    kind: 'subscription',
    stars: 2990,
    period_sec: 31536000,
    title: 'Подписка на год',
    subtitle: 'Всё, что в подписке на месяц.',
    includes: ['Полные прогнозы каждый день', '5 вопросов карте в день'],
    test: false,
  },
  {
    plan_code: 'compat_249',
    kind: 'one_off',
    stars: 249,
    period_sec: null,
    title: 'Совместимость',
    subtitle: 'Разбор пары по двум картам.',
    includes: ['Разбор пары по двум картам', 'PDF-файл'],
    test: false,
  },
  {
    plan_code: 'solar_590',
    kind: 'one_off',
    stars: 590,
    period_sec: null,
    title: 'Карта года',
    subtitle: 'Прогноз на год вперёд.',
    includes: ['Прогноз на год вперёд', 'PDF-файл'],
    test: false,
  },
];

export const testCataloguePlans: PlanOffer[] = [
  ...cataloguePlans,
  {
    plan_code: 'test_1',
    kind: 'subscription',
    stars: 1,
    period_sec: 604800,
    title: 'Тестовая подписка',
    subtitle: 'Проверка оплаты подписки.',
    includes: ['Полные прогнозы каждый день', '5 вопросов карте в день'],
    test: true,
  },
  {
    plan_code: 'test_report_1',
    kind: 'one_off',
    stars: 1,
    period_sec: null,
    title: 'Тестовый разбор',
    subtitle: 'Проверка оплаты разбора.',
    includes: ['Все главы разбора по этой карте', 'PDF-файл'],
    test: true,
  },
];

export const REPORT_ID = '00000000-0000-4000-8000-0000000000aa';

/** The year of the fixture chart (contract 1.7.0). The solar of a person born on 17 May 1994 falls on 17 May. */
export const SOLAR_ID = '00000000-0000-4000-8000-0000000000c1';
export const SOLAR_REPORT_ID = '00000000-0000-4000-8000-0000000000c2';

/** The five chapters of the year, in the order the server sends them (already sorted by `order`). */
export const solarSections: SolarSection[] = [
  { key: 'year_core', title: 'Соляр года', body_md: 'Текст главы о годе.', order: 0 },
  { key: 'year_work', title: 'Работа и деньги', body_md: 'Текст главы о работе.', order: 1 },
  { key: 'year_relations', title: 'Отношения', body_md: 'Текст главы об отношениях.', order: 2 },
  { key: 'year_energy', title: 'Энергия и здоровье', body_md: 'Текст главы об энергии.', order: 3 },
  { key: 'year_summary', title: 'Итог года', body_md: 'Текст итоговой главы.', order: 4 },
];

/** A year the server is still writing: no chapters, five of them to come. */
export const solarPending: Solar = {
  solar_id: SOLAR_ID,
  report_id: SOLAR_REPORT_ID,
  chart_id: chart.chart_id,
  status: 'pending',
  progress: 20,
  solar_year_start: '2026-05-17T04:12:00Z',
  solar_year_end: '2027-05-17T10:05:00Z',
  return_local: '17 мая 2026 г., 07:12',
  place_label: 'Казань, RU',
  houses_reliable: true,
  caveats: [],
  sections: [],
  warnings: [],
  is_paid: true,
  teaser: '',
  created_at: '2026-11-15T10:00:00Z',
  ready_at: null,
};

/** The same year, written and open to its owner. */
export const solarReady: Solar = {
  ...solarPending,
  status: 'ready',
  progress: 100,
  sections: solarSections,
  ready_at: '2026-11-15T10:05:00Z',
};

/** A year without a known birth time: the houses are counted, and are not to be relied on. */
export const solarNoBirthTime: Solar = {
  ...solarReady,
  houses_reliable: false,
  caveats: ['Время рождения указано как неизвестное: выводы по домам ограничены.'],
};

/**
 * The year of a person born in Donetsk, with the borders as the server sends them: two UTC moments and the
 * start in words.
 *
 * `return_local` here is deliberately worded in a zone two hours west of the birth place (`22:19` for
 * `21:19Z`): that is the sort of wording a device would print, and the screen must not use it — the borders
 * are read in the clock of the birth place, which the data names separately (`SOLAR_BIRTH_TZ`).
 */
export const solarBorders: Solar = {
  ...solarReady,
  solar_year_start: '2026-10-06T21:19:00Z',
  solar_year_end: '2027-10-07T03:07:05.289Z',
  return_local: '6 октября 2026 г., 22:19',
  place_label: 'Донецк, UA',
};

/** The zone of that birth place: UTC+3 in October, kept in the chart the server sent. */
export const SOLAR_BIRTH_TZ = 'Europe/Moscow';

/** A zone two hours east of it: the same moments must read differently, and only because the data says so. */
export const SOLAR_OTHER_TZ = 'Asia/Yekaterinburg';

/**
 * `422 solar_already_exists` as iteration 50 sends it: the answer names the year that exists, so the person
 * can be taken to it without a second order.
 *
 * `solar_id` is optional on purpose: the contract in this repository (1.7.0) does not declare it, and a
 * server before iteration 50 named only the order (`report_id`) — a year cannot be opened by that.
 */
export function solarAlreadyExists(options: { solarId?: string | null; status?: SolarStatus } = {}): ApiError {
  const { solarId = SOLAR_ID, status = 'ready' } = options;
  return apiError('VALIDATION_FAILED', {
    status: 422,
    serverMessage: 'Карта года на этот солярный год уже собрана — открой её',
    requestId: 'req-solar-422',
    details: {
      reason: 'solar_already_exists',
      report_id: SOLAR_REPORT_ID,
      ...(solarId === null ? {} : { solar_id: solarId }),
      status,
    },
  });
}

/** A failed year: the right came back, the rebuild is free. */
export const solarFailed: Solar = {
  ...solarPending,
  status: 'failed',
  progress: 100,
  ready_at: null,
};


/** Two chapters, the way a report in work has them: the first two of seven. */
export const sections: ReportSection[] = [
  { key: 'core', title: 'Ядро личности', body_md: 'Текст первой главы.', order: 0 },
  { key: 'emotions', title: 'Эмоции и внутренний мир', body_md: 'Текст второй главы.', order: 1 },
];

/** A paid report, queued: what the server knows right after the order. Tests spread it into the state they need. */
export const report: Report = {
  report_id: REPORT_ID,
  chart_id: chart.chart_id,
  status: 'queued',
  progress: 0,
  is_paid: true,
  teaser: '',
  sections: [],
  pdf_url: null,
};

/** The full forecast of `TODAY`, as a subscriber gets it. The fixture chart was born in Kazan: there it is 10 November. */
export const forecast: Forecast = {
  date: '2026-11-10',
  text: 'Первое предложение прогноза. Второе предложение. Третье предложение.',
  focus: 'career',
  is_paid: true,
};

/** The same day without a subscription: the short text, and no focus. */
export const freeForecast: Forecast = { date: '2026-11-10', text: 'Короткий прогноз на день.', focus: null, is_paid: false };

/** The day's questions of a subscriber: two of five asked. The limit lifts at midnight in Kazan. */
export const askQuota: Quota = { code: 'ask_daily', used: 2, limit: 5, reset_at: '2026-11-10T21:00:00Z' };

/** `Me` with a quota of questions, by default the one above. */
export function meAsking(quota: Partial<Quota> = {}, base: Me = meSubscribed): Me {
  return { ...base, quotas: [{ ...askQuota, ...quota }] };
}

export const askAnswer: AskAnswer = {
  answer: 'Ответ карты на вопрос.',
  based_on: ['Солнце в Тельце', 'Луна в Раке'],
};

export function apiError(code: ApiErrorCode, info: ConstructorParameters<typeof ApiError>[1] = {}): ApiError {
  return new ApiError(code, info);
}

/**
 * `422 report_already_owned`: the server's answer to an invoice for a report the user already has
 * (`apps/api/src/modules/billing/billing.service.ts`). Not a failure: the way to the report is the answer.
 */
export function reportAlreadyOwned(): ApiError {
  const message = 'Разбор для этой карты уже куплен — открой его';
  return apiError('VALIDATION_FAILED', {
    status: 422,
    serverMessage: message,
    requestId: 'req-422',
    details: { reason: 'report_already_owned', field_errors: [{ field: 'chart_id', message }] },
  });
}

/** `422 VALIDATION_FAILED` as the API sends it: the fields in `details.field_errors`, the first text as the message. */
export function rejection(...fieldErrors: FieldError[]): ApiError {
  return apiError('VALIDATION_FAILED', {
    status: 422,
    serverMessage: fieldErrors[0]?.message,
    requestId: 'req-422',
    details: { field_errors: fieldErrors },
  });
}

export const compatibilityList: CompatibilityList = {
  items: [],
  total: 0,
  limit: 20,
  offset: 0,
  quota: { kind: 'purchase', left: 1, resets_at: null },
};

export const compatibilityPending: Compatibility = {
  id: 'compatibility-1',
  status: 'pending',
  sections: [],
  warnings: [],
  created_at: '2026-11-10T12:00:00Z',
};

export const compatibilityReady: Compatibility = {
  ...compatibilityPending,
  status: 'ready',
  sections: [
    { key: 'clicks', title: 'Что совпадает', order: 1, text: 'Совпадение.' },
    { key: 'friction', title: 'Где трёт', order: 2, text: 'Трение.' },
    { key: 'scenario', title: 'Как вы разговариваете', order: 3, text: 'Диалог.' },
    { key: 'steps', title: 'Что сделать на этой неделе', order: 4, text: '— Шаг один. Разбор — инструмент саморефлексии, а не предсказание и не замена специалисту.' },
  ],
};

export function fakeApi() {
  return {
    getMe: vi.fn<Api['getMe']>().mockResolvedValue(me),
    resolveGeo: vi.fn<Api['resolveGeo']>().mockResolvedValue([kazan, kazanka]),
    createChart: vi.fn<Api['createChart']>().mockResolvedValue(chartResult),
    // A new user: the server has no chart to open.
    getCurrentChart: vi.fn<Api['getCurrentChart']>().mockResolvedValue(null),
    sendEvents: vi.fn<Api['sendEvents']>().mockResolvedValue(undefined),
    deleteMe: vi.fn<Api['deleteMe']>().mockResolvedValue(undefined),
    updateNotifications: vi.fn<Api['updateNotifications']>().mockImplementation((dailyForecast) => Promise.resolve({ daily_forecast: dailyForecast })),
    activateCode: vi.fn<Api['activateCode']>().mockResolvedValue(activatedAllAccess),
    cancelSubscription: vi.fn<Api['cancelSubscription']>().mockResolvedValue({ status: 'cancelled', auto_renew: false, current_period_end: meSubscribed.subscription.expires_at ?? '2026-12-10T09:00:00Z' }),
    getPlans: vi.fn<Api['getPlans']>().mockResolvedValue(cataloguePlans),
    createInvoice: vi.fn<Api['createInvoice']>().mockResolvedValue(reportInvoice),
    orderReport: vi.fn<Api['orderReport']>().mockResolvedValue(report),
    getReport: vi.fn<Api['getReport']>().mockResolvedValue(report),
    createSolar: vi.fn<Api['createSolar']>().mockResolvedValue(solarPending),
    getSolar: vi.fn<Api['getSolar']>().mockResolvedValue(solarReady),
    createReportPdf: vi.fn<Api['createReportPdf']>().mockResolvedValue({ status: 'ready', url: '/api/v1/files/pdf/report.pdf?sig=fresh', expires_at: '2026-11-16T10:00:00Z' }),
    getReportPdf: vi.fn<Api['getReportPdf']>().mockResolvedValue({ status: 'ready', url: '/api/v1/files/pdf/report.pdf?sig=fresh', expires_at: '2026-11-16T10:00:00Z' }),
    createShareCard: vi.fn<Api['createShareCard']>().mockResolvedValue({ url: '/api/v1/files/card/card.png?sig=secret', share_url: 'https://t.me/astro_soul_bot?start=sh_k7m2p9x4qz', expires_at: '2026-11-16T10:00:00Z', caption: 'Мне тут сделали разбор личности — залипательно' }),
    getCompatibilities: vi.fn<Api['getCompatibilities']>().mockResolvedValue(compatibilityList),
    orderCompatibility: vi.fn<Api['orderCompatibility']>().mockResolvedValue({ compatibility_id: 'compatibility-1', status: 'pending' }),
    getCompatibility: vi.fn<Api['getCompatibility']>().mockResolvedValue(compatibilityPending),
    // The server has prepared no forecast yet: so it is for every chart on its first day.
    getForecast: vi.fn<Api['getForecast']>().mockResolvedValue(null),
    getForecastToday: vi.fn<Api['getForecastToday']>().mockResolvedValue({ date: '2026-11-15', timezone: 'Europe/Amsterdam', status: 'facts_only', access: 'facts_only', sections: [], chars: 0, warnings: [], facts: { moon_sign: 'Овен', moon_phase: 'растущая', illumination: 0.5 }, disclaimer: 'Развлекательный текст.' }),
    listQuestions: vi.fn<Api['listQuestions']>().mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0, quota: { used: 0, limit: 3, resets_at: '2026-11-16T00:00:00Z' } }),
    createQuestion: vi.fn<Api['createQuestion']>().mockResolvedValue({ id: 'question-id', status: 'pending', quota: { used: 1, limit: 3, resets_at: '2026-11-16T00:00:00Z' } }),
    getQuestion: vi.fn<Api['getQuestion']>().mockResolvedValue({ id: 'question-id', status: 'pending', question: 'Как лучше распределить силы?', sections: [], chars: 0, warnings: [], topic: 'self', created_at: '2026-11-15T10:00:00Z', disclaimer: 'Развлекательный текст.', quota: { used: 1, limit: 3, resets_at: '2026-11-16T00:00:00Z' } }),
    ask: vi.fn<Api['ask']>().mockResolvedValue(askAnswer),
  };
}

/** Idempotency keys that are easy to tell apart: `key-1`, `key-2`, … Kept per chart and kind, like the real ones. */
export function fakeKeys(): IdempotencyKeys {
  const kept = new Map<string, string>();
  let made = 0;
  const create = (name: string) => {
    made += 1;
    const key = `key-${String(made)}`;
    kept.set(name, key);
    return key;
  };
  return {
    current: (chartId, type) => kept.get(`${type}.${chartId}`) ?? create(`${type}.${chartId}`),
    renew: (chartId, type) => create(`${type}.${chartId}`),
    forgetAll: () => {
      kept.clear();
    },
  };
}

export interface TrackedEvent {
  name: EventName;
  props?: object;
}

/** Stands in for the product analytics: keeps the events the app reports, in order. */
export function fakeAnalytics() {
  const events: TrackedEvent[] = [];
  const track: Track = (name, ...[props]) => {
    events.push(props === undefined ? { name } : { name, props });
  };
  return {
    track,
    events,
    names: () => events.map((event) => event.name),
    /** The event reported last. */
    last: () => events[events.length - 1],
    /** Forgets what was reported so far, to look only at what follows. */
    clear: () => {
      events.length = 0;
    },
  };
}

/**
 * The restart for newer legal texts, without a page to reload. `refusedVersion` is what
 * the start before this one left behind; `storage: false` is a browser that keeps nothing.
 */
export function fakeTermsReload(options: { refusedVersion?: string | null; storage?: boolean } = {}) {
  return {
    refusedVersion: options.refusedVersion ?? null,
    remember: vi.fn<TermsReload['remember']>().mockReturnValue(options.storage ?? true),
    reload: vi.fn<TermsReload['reload']>(),
  };
}

/** Where the app runs; the methods are always spies. */
type Host = Pick<Telegram, 'isTelegram' | 'initData' | 'startedWithCode' | 'hasNativeBackButton' | 'canPay' | 'bindMainButton' | 'canSwitchInlineQuery' | 'canOpenLink' | 'canOpenTelegramLink' | 'canShareToStory'>;

/** `invoice`: how Telegram closes every invoice it is asked to open; «paid» unless the test says otherwise. */
export function fakeTelegram(host: Partial<Host> & { invoice?: InvoiceOutcome | Promise<InvoiceOutcome> } = {}) {
  const { invoice = 'paid', ...where } = host;
  return {
    isTelegram: true,
    initData: 'query_id=test',
    startedWithCode: where.startedWithCode ?? false,
    hasNativeBackButton: true,
    canPay: true,
    ...where,
    setBackHandler: vi.fn<Telegram['setBackHandler']>(),
    ready: vi.fn<Telegram['ready']>(),
    share: vi.fn<Telegram['share']>(),
    close: vi.fn<Telegram['close']>(),
    openInvoice: vi.fn<Telegram['openInvoice']>().mockImplementation(() => Promise.resolve(invoice)),
    openLink: vi.fn<Telegram['openLink']>(),
    canSwitchInlineQuery: where.canSwitchInlineQuery ?? true,
    switchInlineQuery: vi.fn<Telegram['switchInlineQuery']>().mockReturnValue(true),
    canOpenLink: where.canOpenLink ?? true,
    canOpenTelegramLink: where.canOpenTelegramLink ?? true,
    openTelegramLink: vi.fn<Telegram['openTelegramLink']>().mockReturnValue(true),
    canShareToStory: where.canShareToStory ?? false,
    shareToStory: vi.fn<Telegram['shareToStory']>().mockReturnValue(true),
  };
}

/** A promise settled by the test, to hold a request "in flight". */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * user-event on fake timers, so the search debounce can be stepped through.
 * `shouldAdvanceTime` keeps Testing Library's own polling (findBy*, waitFor) alive.
 *
 * `manual`: a clock that moves only when the test moves it. For a test that says «not yet»
 * to the millisecond: the other clock also runs with the real one, and on a busy machine a
 * timer fires before the test expects it. Such a test must not wait with findBy* or waitFor
 * (they poll on a clock that now stands still): it lets time pass inside `act` and looks.
 */
export function setupUser({ manual = false }: { manual?: boolean } = {}) {
  if (manual) vi.useFakeTimers();
  else vi.useFakeTimers({ shouldAdvanceTime: true });
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
}
