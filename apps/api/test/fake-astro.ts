import { createHash } from 'node:crypto';
import { ApiError } from '../src/common/api-error';
import type {
  AstroChartData,
  AstroDayFacts,
  AstroMoonFacts,
  AstroSolar,
  CardBuildRequest,
  CardBuildResponse,
  PdfBuildRequest,
  PdfBuildResponse,
  WheelTheme,
} from '../src/modules/astro/astro.client';
import { engineChartPayload } from './fixtures/chart-payload';
import { compatFactsPayload } from './fixtures/compat-facts';
import { solarPayload } from './fixtures/solar-payload';

/**
 * Подмена сайдкара в интеграционных тестах: без Python-процесса и сети.
 * Числа — настоящие, из `packages/astro` (`test/fixtures/chart-payload.ts`).
 */
export interface FakeAstro {
  isConfigured: boolean;
  createChart(input: unknown): Promise<AstroChartData>;
  transits(date: string, data: AstroChartData): Promise<never>;
  synastry(a: AstroChartData, b: AstroChartData): Promise<unknown>;
  wheelSvg(data: AstroChartData, theme: WheelTheme, size?: number): Promise<string>;
  wheelPng(data: AstroChartData, theme: WheelTheme, size?: number): Promise<Buffer>;
  buildPdf(input: PdfBuildRequest): Promise<PdfBuildResponse>;
  buildCard(input: CardBuildRequest): Promise<CardBuildResponse>;
  health(): Promise<'ok' | 'down'>;
  forecastFacts(date: string, timezone: string, data: AstroChartData): Promise<AstroDayFacts>;
  moonFacts(date: string, timezone: string): Promise<AstroMoonFacts>;
  solar(data: AstroChartData, year: number): Promise<AstroSolar>;
}

/** Виды карточек на общем шаблоне сторис (1.6.12). */
const STORIES_KINDS: readonly CardBuildRequest['kind'][] = ['day', 'identity', 'moon'];

/** Знаки и фазы — те же подписи, что отдаёт `packages/astro` (`daily.PHASES`). */
const FAKE_SIGNS = [
  'Овен',
  'Телец',
  'Близнецы',
  'Рак',
  'Лев',
  'Дева',
  'Весы',
  'Скорпион',
  'Стрелец',
  'Козерог',
  'Водолей',
  'Рыбы',
] as const;

const FAKE_PHASES = [
  'новолуние',
  'растущий серп',
  'первая четверть',
  'растущая Луна',
  'полнолуние',
  'убывающая Луна',
  'последняя четверть',
  'убывающий серп',
] as const;

/** Луна зависит от дня месяца — чтобы разные даты давали разные карточки. */
function fakeMoon(date: string): AstroMoonFacts['moon'] {
  const dayNumber = Number(date.slice(8, 10));

  return {
    sign: FAKE_SIGNS[dayNumber % 12] ?? 'Овен',
    degree: dayNumber % 30,
    minute: 44,
    phase: FAKE_PHASES[dayNumber % 8] ?? 'новолуние',
    illumination: 0.777,
    retrograde: false,
  };
}

export function makeFakeAstro(
  options: {
    readonly down?: boolean;
    /** Свой ответ `POST /synastry`: по умолчанию — эталонная карта сама с собой. */
    readonly facts?: unknown;
  } = {},
): FakeAstro {
  const data = engineChartPayload as unknown as AstroChartData;

  return {
    isConfigured: true,
    createChart(input: unknown): Promise<AstroChartData> {
      if (options.down === true) {
        return Promise.reject(new ApiError('INTERNAL', 503, { reason: 'astro_unavailable' }));
      }

      // Движок обязан эхом вернуть time_precision — подмена делает то же самое,
      // иначе тесты не заметят, что поле потерялось по дороге.
      const precision = (input as { time_precision?: 'exact' | 'approximate' | 'unknown' })
        .time_precision;
      const birthTime = (input as { birth_time?: string | null }).birth_time ?? null;

      return Promise.resolve({
        ...data,
        // Настоящий движок хэширует вход: от этого зависит идемпотентность
        // POST /charts (201 против 200). Подмена обязана вести себя так же.
        input_hash: `sha256:${createHash('sha256').update(JSON.stringify(input ?? null)).digest('hex')}`,
        chart: {
          ...data.chart,
          birth: {
            ...data.chart.birth,
            time: birthTime,
            time_known: birthTime !== null,
            ...(precision === undefined ? {} : { time_precision: precision }),
          },
        },
      });
    },
    synastry(): Promise<unknown> {
      if (options.down === true) {
        return Promise.reject(new ApiError('INTERNAL', 503, { reason: 'astro_unavailable' }));
      }
      // Факты посчитаны настоящим движком (`fixtures/compat-facts.ts`):
      // подмена не выдумывает углы, иначе валидаторы проверяли бы воздух.
      return Promise.resolve(options.facts ?? compatFactsPayload);
    },
    /**
     * Соляр: числа из настоящего движка (`fixtures/solar-payload.ts`), но
     * границы года сдвинуты на запрошенный год. Без этого тест «текущий
     * солярный год» проходил бы только до 17.05.2027 — то есть был бы
     * проверкой календаря, а не кода.
     */
    solar(data: AstroChartData, year: number): Promise<AstroSolar> {
      if (options.down === true) {
        return Promise.reject(new ApiError('INTERNAL', 503, { reason: 'astro_unavailable' }));
      }

      const base = solarPayload as unknown as AstroSolar;
      const timeKnown = data.chart.birth?.time_known !== false;

      return Promise.resolve({
        ...base,
        solar_year_start: `${year}-05-17T04:12:38.947228Z`,
        solar_year_end: `${year + 1}-05-17T09:49:39.788021Z`,
        return_utc: `${year}-05-17T04:12:38.947228Z`,
        return_local: `${year}-05-17T07:12:38.947228+03:00`,
        natal_time_known: timeKnown,
        houses_reliable: timeKnown,
        chart: timeKnown
          ? base.chart
          : { ...base.chart, chart: { ...base.chart.chart, birth: { ...base.chart.chart.birth, time: null, time_known: false } } },
      });
    },
    transits(): Promise<never> {
      return Promise.reject(new Error('транзиты в этих тестах не используются'));
    },
    wheelSvg(_data: AstroChartData, theme: WheelTheme): Promise<string> {
      if (options.down === true) {
        return Promise.reject(new ApiError('INTERNAL', 503, { reason: 'astro_unavailable' }));
      }
      // Валидный SVG с размерами: конвертер в PNG обязан его растеризовать.
      return Promise.resolve(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 560" width="560" height="560" data-theme="${theme}">` +
          '<circle cx="280" cy="280" r="200" fill="none" stroke="#8b7fd4"/></svg>',
      );
    },
    /**
     * `POST /wheel/png`: настоящий PNG-заголовок, а не заглушка-строка.
     *
     * Минимальный валидный PNG (1×1) собирается здесь же, чтобы тесты могли
     * проверить хотя бы сигнатуру файла и что в хранилище легли именно байты, а
     * не base64-текст. Размер колеса в подмене не важен: он проверяется в
     * `packages/astro`.
     */
    wheelPng(_data: AstroChartData, theme: WheelTheme): Promise<Buffer> {
      if (options.down === true) {
        return Promise.reject(new ApiError('INTERNAL', 503, { reason: 'astro_unavailable' }));
      }

      // 1×1 PNG, тёмный или светлый пиксель — от темы, чтобы подмена была
      // чувствительна к аргументу.
      const pixel = theme === 'dark' ? 'ff1a1230' : 'ffffffff';
      return Promise.resolve(
        Buffer.from(
          `89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cf${pixel}0000000049454e44ae426082`,
          'hex',
        ),
      );
    },
    /**
     * `POST /pdf/build`: документ-«заглушка» с теми же полями, что отдаёт
     * сайдкар. Байты — валидный префикс PDF, чтобы проверка «в хранилище лежит
     * PDF, а не текст» была настоящей.
     */
    buildPdf(input: PdfBuildRequest): Promise<PdfBuildResponse> {
      if (options.down === true) {
        return Promise.reject(new ApiError('INTERNAL', 503, { reason: 'astro_unavailable' }));
      }

      const pdf = Buffer.from(
        `%PDF-1.4\n% ${input.chapters.length} chapters, ${input.actions.length} actions\n%%EOF\n`,
        'utf8',
      );

      return Promise.resolve({
        pdf_base64: pdf.toString('base64'),
        bytes: pdf.byteLength,
        pages: Math.max(1, input.chapters.length + 1),
        wheel_scale: input.wheel_png_base64 === null ? 0 : 1,
        build_ms: 1,
      });
    },
    /** `POST /card/build`: PNG нужного карточке размера (1080×1920 / 1080×1080). */
    buildCard(input: CardBuildRequest): Promise<CardBuildResponse> {
      if (options.down === true) {
        return Promise.reject(new ApiError('INTERNAL', 503, { reason: 'astro_unavailable' }));
      }

      // Карточка-сторис обязана нести имя продукта: без него сервер до
      // сайдкара не доходит, а подмена повторяет это правило, чтобы тест
      // «пустой BRAND_NAME ⇒ 503» не проходил случайно.
      if (STORIES_KINDS.includes(input.kind) && (input.brand_name ?? '') === '') {
        return Promise.reject(new ApiError('INTERNAL', 400, { reason: 'brand_name_missing' }));
      }

      const width = 1080;
      const height = input.kind === 'insight' ? 1080 : 1920;
      const png = Buffer.concat([
        Buffer.from('89504e470d0a1a0a', 'hex'),
        Buffer.from(`${input.kind}:${String(height)}`, 'utf8'),
      ]);

      return Promise.resolve({
        png_base64: png.toString('base64'),
        bytes: png.byteLength,
        width,
        height,
      });
    },
    /**
     * `POST /forecast/facts`: та же форма, что у сайдкара, и та же главная
     * гарантия — одинаковый вход даёт одинаковый ответ. Даты и пояса разные в
     * разных тестах, поэтому значения зависят от них, но детерминированно.
     */
    forecastFacts(date: string, timezone: string): Promise<AstroDayFacts> {
      if (options.down === true) {
        return Promise.reject(new ApiError('INTERNAL', 503, { reason: 'astro_unavailable' }));
      }

      return Promise.resolve({
        date,
        timezone,
        timezone_note: 'часовой пояс места рождения',
        engine_version: '1.1.0',
        noon_utc: `${date}T09:00:00Z`,
        moon: fakeMoon(date),
        retrograde: [{ key: 'saturn', name: 'Сатурн' }],
        ruler: { key: 'venus', name: 'Венера', weekday: 5 },
        transits: [
          {
            transit_name: 'Юпитер',
            natal_name: 'Солнце',
            type_ru: 'квадрат',
            orb: 0.09,
          },
        ],
        windows: [
          { from: `${date}T00:00:00`, to: `${date}T06:00:00`, label: 'транзит Луны к Венере' },
          { from: `${date}T06:00:00`, to: `${date}T12:00:00`, label: 'транзит Луны к Меркурию' },
        ],
      });
    },
    /**
     * `POST /moon/facts`: тот же расчёт Луны, что у `forecastFacts`, но без
     * транзитов и окон — карточке `moon` не нужна карта. Значения совпадают с
     * `forecastFacts` для той же даты намеренно: тест «фаза и знак те же, что у
     * прогноза» иначе проверял бы расхождение двух выдумок.
     */
    moonFacts(date: string, timezone: string): Promise<AstroMoonFacts> {
      if (options.down === true) {
        return Promise.reject(new ApiError('INTERNAL', 503, { reason: 'astro_unavailable' }));
      }

      return Promise.resolve({
        date,
        timezone,
        engine_version: '1.1.0',
        noon_utc: `${date}T09:00:00Z`,
        moon: fakeMoon(date),
      });
    },
    health(): Promise<'ok' | 'down'> {
      return Promise.resolve(options.down === true ? 'down' : 'ok');
    },
  };
}
