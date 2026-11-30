import { Inject, Injectable } from '@nestjs/common';
import type { Chart, GeoPlace } from '@astro-soul/shared';
import { APP_ENV } from '../../config/env.module';
import type { AppEnv } from '../../config/env';
import { ApiError } from '../../common/api-error';
import { JsonLogger } from '../../common/logger';

/** Жёсткий таймаут вызова сайдкара (ТЗ: 2 с). */
export const ASTRO_TIMEOUT_MS = 2000;

/**
 * Таймаут сборки PDF и карточки. Не 2 с: это не расчёт карты, а рендер
 * документа — 5–15 с нормального времени, 60 с — потолок.
 */
export const PDF_TIMEOUT_MS = 60_000;

export interface AstroBirthInput {
  readonly birth_date: string;
  readonly birth_time: string | null;
  readonly time_precision: 'exact' | 'approximate' | 'unknown';
  readonly birth_place: GeoPlace;
}

/** Внутренние числа движка: в контракт не попадают, нужны транзитам и колесу. */
export interface AstroInternal {
  readonly planets: readonly { readonly key: string; readonly longitude: number; readonly speed: number }[];
  readonly houses: readonly number[] | null;
  readonly asc: number | null;
  readonly mc: number | null;
  readonly engine_mode: 'fallback' | 'swisseph';
  readonly house_system: string | null;
}

export interface AstroChartData {
  /** Ответ в форме контракта `Chart` (без chart_id и created_at). */
  readonly chart: Omit<Chart, 'chart_id' | 'created_at'>;
  readonly internal: AstroInternal;
  readonly input_hash: string;
  readonly omitted_planets: readonly string[];
}

export interface AstroTransitReport {
  readonly date: string;
  readonly positions: readonly Record<string, unknown>[];
  readonly aspects: readonly Record<string, unknown>[];
  readonly engine_version: string;
}

/**
 * Ответ `POST /solar` (итерация 48): момент возврата Солнца и карта соляра.
 *
 * `delta_deg` и `tolerance_deg` приходят наружу не для красоты: по ним API
 * пишет в лог, что соляр сошёлся с натальной долготой, и это единственное
 * место, где видно расхождение, если движок когда-нибудь поменяется.
 */
export interface AstroSolar {
  readonly deterministic: boolean;
  readonly solar_year_start: string;
  readonly solar_year_end: string;
  readonly return_utc: string;
  readonly return_local: string;
  readonly natal_sun_longitude: number;
  readonly return_sun_longitude: number;
  readonly delta_deg: number;
  readonly tolerance_deg: number;
  readonly steps: number;
  readonly houses_reliable: boolean;
  readonly natal_time_known: boolean;
  readonly engine_version: string;
  readonly engine_mode: 'fallback' | 'swisseph';
  readonly place: {
    readonly label: string;
    readonly name: string;
    readonly region: string | null;
    readonly country: string;
    readonly lat: number;
    readonly lon: number;
    readonly tz: string;
  };
  readonly chart: AstroChartData;
  readonly aspects_to_natal: readonly AstroSolarAspect[];
}

/** Аспект планеты соляра к натальной планете. */
export interface AstroSolarAspect {
  readonly solar: string;
  readonly natal: string;
  readonly type: string;
  readonly type_ru: string;
  readonly orb: number;
  readonly strength: number;
}

export type WheelTheme = 'dark' | 'light';

/** Вход `POST /pdf/build`: только безопасные строки, ни одного ПДн. */
export interface PdfBuildRequest {
  readonly subtitle: string;
  readonly chapters: readonly { readonly title: string; readonly paragraphs: readonly string[] }[];
  readonly actions: readonly string[];
  readonly link: string | null;
  readonly wheel_png_base64: string | null;
  readonly max_bytes: number;
}

export interface PdfBuildResponse {
  readonly pdf_base64: string;
  readonly bytes: number;
  readonly pages: number;
  readonly wheel_scale: number;
  readonly build_ms: number;
}

/** Вход `POST /card/build`: строки уже проверены API. */
export interface CardBuildRequest {
  readonly kind: 'day' | 'wheel' | 'insight' | 'identity' | 'moon';
  readonly title: string;
  readonly lines: readonly string[];
  readonly footer: string | null;
  readonly wheel_png_base64: string | null;
  readonly moon_illumination: number | null;
  /** Имя продукта — элемент шаблона сторис (итерация 37). Для `wheel`/`insight` — `null`. */
  readonly brand_name?: string | null;
  /** Подсказка для поиска в нижней безопасной зоне. */
  readonly brand_hint?: string | null;
  /** Дисклеймер: тот же текст, что у прогноза, но внутри картинки. */
  readonly disclaimer?: string | null;
  /** Приглашение внизу карточки `identity` («Узнал себя? …»). */
  readonly prompt?: string | null;
}

/**
 * `POST /moon/facts` (итерация 37): Луна на полдень дня без натальной карты.
 *
 * Отдельный тип, а не `AstroDayFacts`: у этого ответа нет ни транзитов, ни
 * окон, и делать вид, что они «могут быть», значит скрыть разницу между
 * персональным расчётом и вирусным входом.
 */
export interface AstroMoonFacts {
  readonly date: string;
  readonly timezone: string;
  readonly engine_version: string;
  readonly noon_utc: string;
  readonly moon: {
    readonly sign: string;
    readonly degree: number;
    readonly minute: number;
    readonly phase: string;
    readonly illumination: number;
    readonly retrograde: boolean;
  };
}

export interface CardBuildResponse {
  readonly png_base64: string;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Факты дня из `POST /forecast/facts` (итерация 30).
 *
 * Форма намеренно описана здесь, а не в контракте: клиенту эти поля не нужны —
 * он получает готовый текст и три факта для бесплатного экрана. Внутри API это
 * вход модели, поэтому типы живут рядом с клиентом.
 */
export interface AstroDayFacts {
  readonly date: string;
  readonly timezone: string;
  readonly timezone_note: string;
  readonly engine_version: string;
  readonly noon_utc: string;
  readonly moon: {
    readonly sign: string;
    readonly degree: number;
    readonly minute: number;
    readonly phase: string;
    readonly illumination: number;
    readonly retrograde: boolean;
  };
  readonly retrograde: readonly { readonly key: string; readonly name: string }[];
  readonly ruler: { readonly key: string; readonly name: string; readonly weekday: number };
  readonly transits: readonly Record<string, unknown>[];
  readonly windows: readonly Record<string, unknown>[];
}

/**
 * Клиент локального Python-сайдкара (`packages/astro`).
 *
 * Правила от владельца продукта: сайдкар слушает 127.0.0.1, таймаут 2 с,
 * при недоступности API отвечает 503 с `Problem.code=INTERNAL`, а не падает.
 */
@Injectable()
export class AstroClient {
  private readonly baseUrl: string | undefined;

  constructor(
    @Inject(APP_ENV) env: AppEnv,
    @Inject(JsonLogger) private readonly logger: JsonLogger,
  ) {
    this.baseUrl = env.ASTRO_SERVICE_URL;
  }

  get isConfigured(): boolean {
    return this.baseUrl !== undefined;
  }

  async createChart(input: AstroBirthInput): Promise<AstroChartData> {
    return this.post<AstroChartData>('/chart', input);
  }

  /**
   * `POST /solar` — соляр на год `year`.
   *
   * Год передаёт API, а не сайдкар: у движка нет часов, и «текущий год» — это
   * решение продукта (какой солярный год сейчас идёт), а не астрономия.
   */
  async solar(data: AstroChartData, year: number): Promise<AstroSolar> {
    return this.post<AstroSolar>('/solar', {
      data: { chart: data.chart, internal: data.internal, omitted_planets: data.omitted_planets },
      year,
    });
  }

  async transits(date: string, data: AstroChartData): Promise<AstroTransitReport> {
    return this.post<AstroTransitReport>('/transits', { date, data });
  }

  /**
   * `POST /synastry` — факты пары (`compatibility_facts` v1.0).
   *
   * Тип ответа намеренно `unknown`: разбирает его `parseCompatibilityFacts`
   * в модуле совместимости. Иначе астро-модуль пришлось бы импортировать в
   * compat, а compat-факты — в астро-клиент, и один цикл импортов тянул бы
   * за собой второй.
   */
  async synastry(a: AstroChartData, b: AstroChartData): Promise<unknown> {
    return this.post<unknown>('/synastry', {
      a: { chart: a.chart, internal: a.internal, omitted_planets: a.omitted_planets },
      b: { chart: b.chart, internal: b.internal, omitted_planets: b.omitted_planets },
    });
  }

  /**
   * `POST /forecast/facts` — детерминированные факты дня.
   *
   * Никакой модели здесь нет и быть не должно: это астрономия. Ответ побайтово
   * одинаков для одного входа, поэтому его можно хранить в `daily_forecasts`
   * и не пересчитывать при чтении.
   */
  async forecastFacts(date: string, timezone: string, data: AstroChartData): Promise<AstroDayFacts> {
    return this.post<AstroDayFacts>('/forecast/facts', {
      date,
      timezone,
      data: { chart: data.chart, internal: data.internal, omitted_planets: data.omitted_planets },
    });
  }

  /**
   * `POST /moon/facts` — знак, фаза и освещённость Луны на полдень дня.
   *
   * Лёгкий путь: карты нет вовсе, поэтому он годится для человека без профиля.
   * Тяжёлый `POST /forecast/facts` здесь не переиспользуется — он требует
   * натальных данных ради транзитов, которых на карточке «фаза Луны» нет.
   */
  async moonFacts(date: string, timezone: string): Promise<AstroMoonFacts> {
    return this.post<AstroMoonFacts>('/moon/facts', { date, timezone });
  }

  async wheelSvg(data: AstroChartData, theme: WheelTheme, size = 560): Promise<string> {
    const response = await this.post<{ svg: string }>('/wheel', { data, theme, size });
    return response.svg;
  }

  /**
   * `POST /wheel/png` — колесо растром (обложка PDF, карточка `wheel`).
   *
   * Отдельный маршрут, а не растеризация SVG: в сайдкаре нет librsvg, и
   * картинка рисуется тем же Pillow из тех же чисел движка.
   */
  async wheelPng(data: AstroChartData, theme: WheelTheme, size = 900): Promise<Buffer> {
    const response = await this.post<{ png_base64: string }>(
      '/wheel/png',
      { data, theme, size },
      PDF_TIMEOUT_MS,
    );

    return Buffer.from(response.png_base64, 'base64');
  }

  /**
   * `POST /pdf/build` — PDF разбора.
   *
   * Таймаут не общий (2 с): сборка документа занимает 5–15 с, и общий таймаут
   * отменял бы нормальную работу. Вызов идёт из фоновой задачи, а не из
   * HTTP-запроса, поэтому держать его дольше — нормально.
   */
  async buildPdf(input: PdfBuildRequest): Promise<PdfBuildResponse> {
    return this.post<PdfBuildResponse>('/pdf/build', input, PDF_TIMEOUT_MS);
  }

  /** `POST /card/build` — карточка шеринга (PNG). */
  async buildCard(input: CardBuildRequest): Promise<CardBuildResponse> {
    return this.post<CardBuildResponse>('/card/build', input, PDF_TIMEOUT_MS);
  }

  /** Для `/health`: сам факт ответа, без разбора тела. */
  async health(): Promise<'ok' | 'down'> {
    try {
      await this.request('/health', { method: 'GET' });
      return 'ok';
    } catch {
      return 'down';
    }
  }

  private async post<T>(path: string, body: unknown, timeoutMs = ASTRO_TIMEOUT_MS): Promise<T> {
    const response = await this.request(
      path,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      timeoutMs,
    );

    return (await response.json()) as T;
  }

  private async request(path: string, init: RequestInit, timeoutMs = ASTRO_TIMEOUT_MS): Promise<Response> {
    if (this.baseUrl === undefined) {
      throw this.unavailable('astro_not_configured');
    }

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      this.logger.error('astro_unavailable', {
        path,
        reason: error instanceof Error ? error.name : 'unknown',
      });
      throw this.unavailable('astro_unavailable');
    }

    if (!response.ok) {
      this.logger.error('astro_bad_status', { path, status: response.status });
      throw this.unavailable(`astro_status_${response.status}`);
    }

    return response;
  }

  private unavailable(reason: string): ApiError {
    // Наружу — единый INTERNAL/503: клиент не должен видеть внутренние детали.
    return new ApiError('INTERNAL', 503, { reason, logFields: { reason } });
  }
}
