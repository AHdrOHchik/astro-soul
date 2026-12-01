import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { ApiError, notFound, reasonOptions, validationFailed } from '../../common/api-error';
import { JsonLogger } from '../../common/logger';
import { APP_ENV } from '../../config/env.module';
import type { AppEnv } from '../../config/env';
import { DbService } from '../../db/db.service';
import type { VerifiedInitData } from '../auth/init-data';
import { AstroClient, type AstroChartData, type AstroSolar } from '../astro/astro.client';
import { AccessService } from '../entitlements/access.service';
import { LLM_PROVIDER } from '../llm/llm.module';
import { LlmError, type LlmMessage, type LlmProvider, type LlmResponse } from '../llm/llm.client';
import { UsersRepository } from '../users/users.repository';
import { breakerState, BREAKER_THRESHOLD, type BreakerState } from '../reports/breaker';
import type { FailureCode } from '../reports/failure-codes';
import { ReportsRepository, type ReportRow } from '../reports/reports.repository';
import { MAX_ATTEMPTS, RAW_EXCERPT_LENGTH } from '../reports/reports.service';
import { parseIdempotencyKey } from '../reports/reports.dto';
import { parseSolarRequest } from './solar.dto';
import { SOLAR_FACTS_VERSION, factsLength, solarFacts, SOLAR_UNKNOWN_TIME_CAVEAT } from './solar-facts';
import {
  SOLAR_PROMPT_VERSION,
  SOLAR_STRUCTURE_VERSION,
  SOLAR_SYSTEM_PROMPT,
  solarSectionPrompt,
} from './solar-prompts';
import { SolarRepository, type SolarReportRow, type SolarRow } from './solar.repository';
import {
  SOLAR_ACCEPT_MIN_CHARS,
  SOLAR_CONTRACT_WARNINGS,
  SOLAR_RANGES,
  SOLAR_SECTIONS,
  SOLAR_SECTION_TITLES,
  finalizeSolarSection,
  trimSolarSection,
  validateSolarSection,
  type SolarSectionKey,
  type SolarWarning,
} from './solar-validators';

/**
 * Годовой разбор (`kind = 'solar'`) — итерация 48.
 *
 * Два разных дела в одном сервисе, и это осознанно:
 *
 *   1. **Соляр** — астрономия. Момент возврата Солнца считает движок
 *      (`POST /solar`), здесь он выбирается по часам сервера, проверяется и
 *      сохраняется в `solar_returns`. Детерминированно: тот же год даёт тот же
 *      момент, поэтому повторный расчёт упирается в `UNIQUE (chart_id,
 *      solar_year_start)` и ничего не дублирует.
 *   2. **Текст года** — конвейер. Заказ, статусы, стоимость, брейкер и
 *      списание права взяты те же, что у полного разбора: это одна машинерия
 *      (`reports`, `grants`), а не второй бюджет и не второй счётчик.
 *
 * Чего здесь нет и не должно появиться: своего лимита стоимости (потолок —
 * `LLM_REPORT_CAP_RUB`, тот же), своего брейкера (`REPORT_BREAKER_ENABLED`),
 * своей таблицы заказов и своего эндпоинта выдачи готового текста.
 */

/** Статус в контракте: `queued|planning|writing` — это `pending`. */
type SolarStatus = 'pending' | 'ready' | 'failed';

/** Провал года: код короче, чем список причин, но длиннее, чем «ошибка». */
type SolarFailureCode =
  | FailureCode
  | LlmError['code']
  | 'provider'
  | 'cost_cap'
  | 'monthly_cap'
  | 'chart_missing'
  | 'engine';

class SolarFailure extends Error {
  constructor(readonly code: SolarFailureCode) {
    super(code);
    this.name = 'SolarFailure';
  }
}

interface Budget {
  readonly reportId: string;
  costRub: number;
  attempts: number;
  /** Сумма токенов за все вызовы года — для лога, не для решений. */
  tokensIn: number;
  tokensOut: number;
}

interface SectionWrite {
  readonly ok: boolean;
  readonly body?: string;
  readonly code?: SolarFailureCode;
  readonly regenerated?: boolean;
}

interface ValidationEntry {
  readonly key: SolarSectionKey;
  readonly attempt: number;
  readonly code: string;
  readonly severity: 'error';
  readonly failures: readonly string[];
  readonly chars: number;
  readonly min: number;
  readonly max: number;
  readonly verdict: string;
  readonly raw_excerpt: string;
}

export interface SolarSectionView {
  readonly key: string;
  readonly title: string;
  readonly body_md: string;
  readonly order: number;
}

export interface SolarWarningView {
  readonly section: string;
  readonly code: string;
}

/** Тело ответа `POST /solar` и `GET /solar/{id}` (контракт — в PR). */
export interface SolarView {
  readonly solar_id: string;
  readonly report_id: string;
  readonly chart_id: string;
  readonly type: 'solar';
  readonly status: SolarStatus;
  readonly progress: number;
  readonly solar_year_start: string;
  readonly solar_year_end: string;
  readonly return_local: string | null;
  readonly place_label: string | null;
  readonly houses_reliable: boolean;
  /** Оговорки, которые нельзя терять: их читает и фронт, и PDF. */
  readonly caveats: readonly string[];
  readonly created_at: string;
  readonly ready_at: string | null;
  readonly sections: readonly SolarSectionView[];
  readonly warnings: readonly SolarWarningView[];
  readonly is_paid: boolean;
}

@Injectable()
export class SolarService {
  constructor(
    @Inject(SolarRepository) private readonly repo: SolarRepository,
    @Inject(ReportsRepository) private readonly reports: ReportsRepository,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(DbService) private readonly db: DbService,
    @Inject(UsersRepository) private readonly users: UsersRepository,
    @Inject(AstroClient) private readonly astro: AstroClient,
    @Inject(LLM_PROVIDER) private readonly llm: LlmProvider,
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Inject(JsonLogger) private readonly logger: JsonLogger,
  ) {}

  // --- заказ ---------------------------------------------------------------

  async order(
    auth: VerifiedInitData,
    idempotencyHeader: string | undefined,
    body: unknown,
  ): Promise<SolarView> {
    // Причина отказа — своя (`solar_request_invalid`): контракт года обещает
    // `details.reason`, по которому клиент отличает «нет заголовка» от «нет
    // карты» и от «год уже есть».
    const idempotencyKey = parseIdempotencyKey(idempotencyHeader, {
      reason: 'solar_request_invalid',
    });
    const input = parseSolarRequest(body);
    const userId = this.users.userIdFor(auth.telegramUserId);

    const chart = await this.repo.chartForUser(input.chart_id, userId);
    if (chart === null) {
      // 422, а не 404: `chart_not_found` в контракте года — ошибка валидации
      // заказа, и фронт лечит её выбором карты, а не «обнови приложение».
      throw validationFailed({
        message: 'Такой карты нет. Построй карту заново',
        ...reasonOptions('chart_not_found'),
      });
    }

    // Повтор с тем же ключом отдаёт тот же заказ, даже если право уже
    // израсходовано: человек ничего не заказывает заново, он повторяет запрос.
    const byKey = await this.repo.findByIdempotencyKey(userId, idempotencyKey);
    if (byKey !== null) {
      const solar =
        byKey.solar_return_id === null
          ? undefined
          : ((await this.repo.solarById(byKey.solar_return_id)) ?? undefined);

      return this.view(byKey, (await this.access.reportAccess(userId, { chartId: chart.id })).available, solar);
    }

    // Право спрашиваем до расчёта: незачем гонять движок для человека, у
    // которого года всё равно нет.
    const access = await this.access.reportAccess(userId, { chartId: chart.id });
    if (!access.available) {
      const settled = await this.access.hasSettledReportGrant(userId);
      // Причина отказа — часть контракта года: `report_not_paid` и
      // `report_grant_settled` лечатся по-разному (купить / активировать код),
      // и клиенту не нужно угадывать по тексту сообщения.
      const reason = settled ? 'report_grant_settled' : 'report_not_paid';

      throw new ApiError('PAYMENT_REQUIRED', 402, {
        message: settled
          ? 'Бесплатный разбор уже использован. Карта года — отдельная покупка'
          : 'Карта года — отдельная покупка. Оформи её на экране разбора',
        reason,
        details: { reason },
      });
    }

    const birthDate = chart.data.chart.birth?.date ?? '';
    const payload = await this.currentSolar(chart.data, birthDate);
    if (payload === null) {
      throw validationFailed({
        message: 'Карта года появится после первого дня рождения — возврат Солнца ещё не наступил',
        ...reasonOptions('solar_not_available'),
      });
    }

    const solar = await this.repo.upsertSolar({
      userId,
      chartId: chart.id,
      solarYearStart: new Date(payload.solar_year_start),
      solarYearEnd: new Date(payload.solar_year_end),
      natalSunLongitude: payload.natal_sun_longitude,
      returnSunLongitude: payload.return_sun_longitude,
      placeLabel: payload.place.label,
      lat: payload.place.lat,
      lon: payload.place.lon,
      housesReliable: payload.houses_reliable,
      tz: payload.place.tz,
      engineVersion: payload.engine_version,
      chartData: payload,
    });

    // Второй заказ на тот же год. Провал — не «уже есть»: провалившийся год
    // пересобирается бесплатно (право вернулось человеку на `failed`).
    const existing = await this.repo.reportForSolar(solar.id);
    if (existing !== null && existing.status !== 'failed' && existing.status !== 'refunded') {
      throw validationFailed({
        message: 'Карта года на этот солярный год уже собрана — открой её',
        reason: 'solar_already_exists',
        // `solar_id` обязателен рядом с `report_id` (итерация 50): открывается
        // год именно по нему (`GET /solar/{solar_id}` принимает
        // `solar_returns.id`, а не `reports.id`). Без него клиент получал
        // «год уже есть» и не мог его открыть: собрать `solar_id` из
        // `report_id` нельзя — это другой объект, и маршрут ответил бы `404`.
        details: {
          reason: 'solar_already_exists',
          report_id: existing.id,
          solar_id: solar.id,
          status: existing.status,
        },
      });
    }

    // Тот же брейкер, что у разборов, и та же переменная окружения: год не
    // должен продаваться, пока валидаторы валят его на каждой карте.
    const breaker = await this.breaker();
    if (this.env.REPORT_BREAKER_ENABLED === '1' && breaker.open) {
      this.logger.warn('solar_breaker_open', {
        streak: breaker.streak,
        threshold: BREAKER_THRESHOLD,
        retry_after_ms: breaker.retry_after_ms,
      });
      throw new ApiError('UPSTREAM_LLM', 503, {
        message: 'Разборы временно не собираются — мы уже разбираемся. Попробуй позже',
        reason: 'solar_breaker_open',
        details: { reason: 'solar_breaker_open', retry_after_ms: breaker.retry_after_ms },
      });
    }

    const facts = solarFacts(payload, chart.data.chart);

    let report: ReportRow;
    try {
      report = await this.db.withTransaction(async (client) => {
        const created = await this.reports.create(
          {
            chartId: chart.id,
            userId,
            kind: 'solar',
            idempotencyKey,
            chartHash: createHash('sha256').update(facts).digest('hex'),
            model: this.llm.name,
            promptVersion: SOLAR_PROMPT_VERSION,
            structureVersion: SOLAR_STRUCTURE_VERSION,
            chartFactsVersion: SOLAR_FACTS_VERSION,
            solarReturnId: solar.id,
          },
          client,
        );

        if (!created.inserted) {
          return created.row;
        }

        if (access.source !== 'single_report') {
          return created.row;
        }

        const claimed = await this.access.claimReportGrant(client, userId, created.row.id);
        if (!claimed) {
          // Право занял другой заказ между проверкой и созданием: строку года
          // откатываем, чтобы не запускать генерацию впустую.
          throw new SolarGrantTaken(created.row.id, solar.id);
        }

        return created.row;
      });
    } catch (error) {
      if (!(error instanceof SolarGrantTaken)) {
        // Гонка двух заказов на один солярный год с разными ключами: индекс
        // `reports_solar_year_uniq` не даёт создать второй живой заказ, и
        // правильный ответ — «год уже есть», а не 500.
        if (isUniqueViolation(error)) {
          const existing = await this.repo.reportForSolar(solar.id);

          throw validationFailed({
            message: 'Карта года на этот солярный год уже собирается',
            reason: 'solar_already_exists',
            details: {
              reason: 'solar_already_exists',
              solar_id: solar.id,
              ...(existing === null ? {} : { report_id: existing.id, status: existing.status }),
            },
          });
        }

        throw error;
      }

        const inFlight = await this.repo.reportForSolar(error.solarId);
      if (inFlight !== null && inFlight.status !== 'failed' && inFlight.status !== 'refunded') {
        throw validationFailed({
          message: 'Карта года на этот солярный год уже собирается',
          reason: 'solar_already_exists',
          details: {
            reason: 'solar_already_exists',
            report_id: inFlight.id,
            solar_id: error.solarId,
            status: inFlight.status,
          },
        });
      }

      this.logger.warn('solar_grant_taken', {
        user_id: userId,
        chart_id: chart.id,
        note: 'право уже занято другим заказом — вторая генерация не запускается',
      });

      throw new ApiError('PAYMENT_REQUIRED', 402, {
        message: 'Бесплатный разбор уже использован. Карта года — отдельная покупка',
        reason: 'report_grant_settled',
        details: { reason: 'report_grant_settled' },
      });
    }

    this.logger.info('solar_queued', {
      solar_id: solar.id,
      report_id: report.id,
      year_start: payload.solar_year_start,
      delta_deg: payload.delta_deg,
      houses_reliable: payload.houses_reliable,
      facts_chars: factsLength(facts),
      model: this.llm.name,
    });

    void this.run(report.id).catch((error: unknown) => {
      this.logger.error('solar_runner_crashed', {
        report_id: report.id,
        error: error instanceof Error ? error.message : String(error),
      });
    });

    return this.view(report, access.available, solar);
  }

  async get(auth: VerifiedInitData, solarId: string): Promise<SolarView> {
    const userId = this.users.userIdFor(auth.telegramUserId);

    // Идентификатор в пути — соляр (`solar_returns.id`), а не заказ. Солярный
    // год на карту один, а заказов на него могло быть несколько (провал и
    // бесплатная пересборка); «какой именно заказ показывать» — дело сервера,
    // и это последний. `solar_id` в ответе — тот же самый соляр, поэтому
    // ссылка из ответа всегда открывается этим маршрутом.
    const solar = await this.repo.solarById(solarId);
    if (solar === null) {
      throw notFound({
        message: 'Такой карты года нет. Обнови приложение',
        ...reasonOptions('solar_not_found'),
      });
    }

    const report = await this.repo.reportForSolar(solar.id);

    // Чужой соляр неотличим от несуществующего — как и чужая карта.
    if (report === null || report.user_id !== userId) {
      throw notFound({
        message: 'Такой карты года нет. Обнови приложение',
        ...reasonOptions('solar_not_found'),
      });
    }

    const access = await this.access.reportAccess(userId, {
      chartId: report.chart_id.length === 0 ? undefined : report.chart_id,
    });

    // Границы года и оговорка про дома живут в `solar_returns`: без этой
    // строки ответ читался бы как «домов нет», а не «дома посчитаны, но
    // опираться на них нельзя».
    return this.view(report, access.available, solar);
  }

  /** Серия провалов **года** — отдельно от разборов и совместимости. */
  async breaker(): Promise<BreakerState> {
    const { streak, lastFailedAt } = await this.repo.validationStreak();
    return breakerState(streak, lastFailedAt);
  }

  // --- выбор года -----------------------------------------------------------

  /**
   * Солярный год, который идёт сейчас.
   *
   * Год выбирают часы сервера, а не клиент: «карта года» — это про текущий
   * период. Возврат этого календарного года мог ещё не наступить (день
   * рождения впереди) — тогда идёт год, начавшийся в прошлом году.
   *
   * `null` — у человека ещё не было ни одного возврата (родился в этом году):
   * это не ошибка расчёта, а отсутствие продукта, и отвечать надо 422.
   */
  private async currentSolar(data: AstroChartData, birthDate: string): Promise<AstroSolar | null> {
    const now = new Date();
    const birthYear = Number(birthDate.slice(0, 4));
    const candidate = now.getUTCFullYear();

    if (candidate <= birthYear) {
      return null;
    }

    const current = await this.astro.solar(data, candidate);
    if (new Date(current.solar_year_start) <= now) {
      return current;
    }

    const previousYear = candidate - 1;
    if (previousYear <= birthYear) {
      return null;
    }

    const previous = await this.astro.solar(data, previousYear);
    if (new Date(previous.solar_year_start) > now) {
      // Такого быть не может: между двумя возвратами всегда есть «сейчас».
      // Если случилось — движок и часы разошлись, и молча отдавать год нельзя.
      throw new Error('solar: ни текущий, ни прошлый соляр не начался');
    }

    return previous;
  }

  // --- конвейер -------------------------------------------------------------

  private async run(reportId: string): Promise<void> {
    const budget: Budget = { reportId, costRub: 0, attempts: 0, tokensIn: 0, tokensOut: 0 };
    const sectionStatus: Partial<Record<SolarSectionKey, 'ok' | 'regenerated' | 'failed'>> = {};
    const validation: ValidationEntry[] = [];
    const normalization: Record<string, { normalized: string[]; warnings: string[] }> = {};

    try {
      const report = await this.repo.reportById(reportId);
      if (report === null || report.solar_return_id === null) {
        return;
      }

      const solar = await this.repo.solarById(report.solar_return_id);
      const chart = await this.repo.chartForUser(report.chart_id, report.user_id);
      if (solar === null || chart === null) {
        throw new SolarFailure('chart_missing');
      }

      const payload = solar.chart_data as AstroSolar;
      const facts = solarFacts(payload, chart.data.chart);
      const housesReliable = solar.houses_reliable;

      await this.reports.start(reportId);

      const written: string[] = [];
      const sections: { key: SolarSectionKey; title: string; body_md: string; order: number }[] = [];

      for (const key of SOLAR_SECTIONS) {
        const section = await this.section(key, {
          reportId,
          facts,
          housesReliable,
          unknownTime: !payload.natal_time_known,
          previous: written,
          budget,
          validation,
          normalization,
        });

        if (!section.ok || section.body === undefined) {
          sectionStatus[key] = 'failed';
          throw new SolarFailure(section.code ?? 'format');
        }

        sectionStatus[key] = section.regenerated === true ? 'regenerated' : 'ok';
        // Оговорку про неизвестное время добавляет **сервис**, а не модель:
        // это факт расчёта, и переписывать его моделью нельзя.
        const body =
          key === 'year_summary' && !housesReliable
            ? `${section.body}\n\n${SOLAR_UNKNOWN_TIME_CAVEAT}`
            : section.body;

        sections.push({ key, title: SOLAR_SECTION_TITLES[key], body_md: body, order: sections.length });
        written.push(body);
      }

      const teaser = this.teaserOf(sections[0]?.body_md ?? '');

      await this.reports.saveProgress({
        id: reportId,
        status: 'ready',
        chapters: sections,
        teaser,
        validation,
        sectionStatus,
        normalization,
      });

      // Право гасится только на `ready` — то же правило, что у разбора
      // (1.6.20): провал выше до этой строки не доходит. Ошибка списания не
      // делает готовый текст провалившимся: он уже есть у человека.
      await this.settleGrant(report);

      this.logger.info('solar_ready', {
        report_id: reportId,
        solar_id: solar.id,
        attempts: budget.attempts,
        // Фактические токены и стоимость года (итерация 50). До этого в логе
        // была только оценка по объёму текста; теперь — то, что вернул
        // провайдер, сумму по всем вызовам года.
        cost_rub: budget.costRub,
        tokens_in: budget.tokensIn,
        tokens_out: budget.tokensOut,
        sections: sections.length,
        chars: sections.map((section) => section.body_md.length),
        houses_reliable: housesReliable,
        prompt_version: SOLAR_PROMPT_VERSION,
      });
    } catch (error) {
      const code: SolarFailureCode =
        error instanceof SolarFailure
          ? error.code
          : error instanceof LlmError
            ? error.code
            : 'provider';

      this.logger.error('solar_failed', {
        report_id: reportId,
        code,
        attempts: budget.attempts,
        cost_rub: budget.costRub,
        tokens_in: budget.tokensIn,
        tokens_out: budget.tokensOut,
        error: error instanceof Error ? error.message : String(error),
      });

      await this.reports.fail(reportId, code);
      await this.reports.saveDiagnostics(reportId, sectionStatus, validation, normalization);

      // Право возвращается человеку (обещание 1.6.17): провал года не съедает
      // подарок, и повторный заказ пересоберёт текст бесплатно.
      try {
        const released = await this.access.releaseReportGrant(reportId);
        if (released) {
          this.logger.info('solar_grant_released', { report_id: reportId, code });
        }
      } catch (releaseError) {
        this.logger.error('solar_grant_release_failed', {
          report_id: reportId,
          error: releaseError instanceof Error ? releaseError.message : String(releaseError),
        });
      }
    }
  }

  private async settleGrant(report: { id: string; user_id: string; chart_id: string }): Promise<void> {
    try {
      const settled = await this.access.settleReportGrant(report.id, report.user_id, report.chart_id);
      if (settled) {
        this.logger.info('solar_grant_consumed', { report_id: report.id, chart_id: report.chart_id });
      }
    } catch (error) {
      this.logger.error('solar_grant_settle_failed', {
        report_id: report.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Одна глава: вызов → нормализация → проверка → (перегенерация) → обрезка. */
  private async section(
    key: SolarSectionKey,
    context: {
      readonly reportId: string;
      readonly facts: string;
      readonly housesReliable: boolean;
      readonly unknownTime: boolean;
      readonly previous: readonly string[];
      readonly budget: Budget;
      readonly validation: ValidationEntry[];
      readonly normalization: Record<string, { normalized: string[]; warnings: string[] }>;
    },
  ): Promise<SectionWrite> {
    const range = SOLAR_RANGES.find((item) => item.key === key);
    const min = range?.min ?? 0;
    const max = range?.max ?? Number.MAX_SAFE_INTEGER;

    let lastCode: SolarFailureCode = 'format';
    let lastChars = 0;

    /** «Коротко» повторяем один раз: второй короткий текст отдаём как есть. */
    const shortAttempts = Math.max(1, Math.min(2, MAX_ATTEMPTS));

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const messages: LlmMessage[] = [
        { role: 'system', content: SOLAR_SYSTEM_PROMPT },
        {
          role: 'user',
          content: solarSectionPrompt({
            key,
            facts: context.facts,
            previousSummary: this.summaryOf(context.previous),
            unknownTime: context.unknownTime,
          }),
        },
      ];

      const response = await this.call(context.budget, messages);
      const applied: string[] = [];
      let warnings: SolarWarning[] = [];

      let body = finalizeSolarSection(stripCodeFence(response.content));
      let check = validateSolarSection(key, body, {
        housesReliable: context.housesReliable,
        previous: context.previous,
      });

      // «Слишком длинно» чинится обрезкой: текст уже написан, и второй вызов
      // модели ради объёма — это деньги за ту же мысль.
      if (check.verdict === 'too_long') {
        const cut = trimSolarSection(body, max);
        if (cut !== null) {
          body = finalizeSolarSection(cut);
          applied.push('trimmed');
          check = validateSolarSection(key, body, {
            housesReliable: context.housesReliable,
            previous: context.previous,
          });
        }
      }

      lastChars = body.length;
      const empty = body === '';
      const hardFailures = check.failures;
      const shortOnly =
        hardFailures.length > 0 && hardFailures.every((failure) => failure.rule === 'too_short');
      const shortAcceptable =
        shortOnly && attempt >= shortAttempts && lastChars >= SOLAR_ACCEPT_MIN_CHARS;

      if (!empty && (hardFailures.length === 0 || shortAcceptable)) {
        warnings = [...check.warnings];
        const codes = warnings.map((warning) => warning.code);
        if (applied.length > 0 || codes.length > 0) {
          context.normalization[key] = { normalized: applied, warnings: codes };
        }

        if (shortAcceptable) {
          this.logger.warn('solar_section_short_accepted', {
            report_id: context.reportId,
            section: key,
            attempt,
            chars: lastChars,
            min,
          });
        }

        this.logger.info('solar_section_ok', {
          report_id: context.reportId,
          section: key,
          attempt,
          chars: lastChars,
          min,
          max,
          normalized: applied,
          warnings: codes,
          checks: check.checks,
        });

        return { ok: true, body, regenerated: attempt > 1 };
      }

      const firstRule = empty ? 'empty' : (hardFailures[0]?.rule ?? 'format');
      lastCode = this.codeOf(firstRule);

      context.validation.push({
        key,
        attempt,
        code: lastCode,
        severity: 'error',
        failures:
          hardFailures.length > 0
            ? hardFailures.map((failure) => `${failure.rule}: ${failure.detail}`)
            : ['empty: модель вернула пустой текст'],
        chars: lastChars,
        min,
        max,
        verdict: check.verdict,
        // Сырой ответ — 2 000 знаков: в промпте только числа карты, ПДн нет.
        raw_excerpt: response.content.trim().slice(0, RAW_EXCERPT_LENGTH),
      });

      this.logger.warn('solar_section_rejected', {
        report_id: context.reportId,
        section: key,
        attempt,
        code: lastCode,
        chars: lastChars,
        failures: hardFailures.map((failure) => failure.rule),
      });

      if (shortOnly && attempt >= shortAttempts) {
        break;
      }
    }

    this.logger.warn('solar_section_dropped', { report_id: context.reportId, section: key, code: lastCode });

    return { ok: false, code: lastCode };
  }

  /** Правило валидатора → код провала (контракт кодов не расширяем). */
  private codeOf(rule: string): FailureCode {
    if (rule === 'too_short') {
      return 'too_short';
    }
    if (rule === 'paragraphs' || rule === 'sentences') {
      return 'paragraphs';
    }
    if (rule === 'repeats') {
      return 'repeats';
    }
    if (rule.startsWith('forbidden') || rule === 'promised_event' || rule === 'dates') {
      return 'forbidden_terms';
    }
    if (rule === 'repeated_opener') {
      return 'repeated_opener';
    }
    if (rule === 'too_long') {
      return 'too_long';
    }
    return 'format';
  }

  /** Короткая сводка написанного — чтобы глава не начиналась так же. */
  private summaryOf(previous: readonly string[]): string {
    if (previous.length === 0) {
      return 'Глава первая.';
    }
    return previous
      .map((body, index) => {
        const first = body.split(/(?<=[.!?])\s+/u)[0] ?? '';
        return `${index + 1}. ${first.slice(0, 180)}`;
      })
      .join('\n');
  }

  /** Первые 400 знаков `year_core` — тизер до оплаты, как у полного разбора. */
  private teaserOf(body: string): string | null {
    const text = body.trim();
    if (text === '') {
      return null;
    }
    if (text.length <= 400) {
      return text;
    }
    const slice = text.slice(0, 400);
    const boundary = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
    return boundary > 0 ? slice.slice(0, boundary + 1) : slice;
  }

  /** Один вызов провайдера: потолок проверяется до следующего вызова. */
  private async call(budget: Budget, messages: readonly LlmMessage[]): Promise<LlmResponse> {
    const capRub = this.env.LLM_REPORT_CAP_RUB;
    if (budget.costRub >= capRub) {
      throw new SolarFailure('cost_cap');
    }

    const monthCost = await this.reports.monthCostRub();
    if (monthCost >= this.env.LLM_MONTHLY_CAP_RUB_REPORT) {
      throw new SolarFailure('monthly_cap');
    }

    const response = await this.llm.complete({ messages });
    budget.costRub = Math.round((budget.costRub + response.usage.costRub) * 10_000) / 10_000;
    budget.attempts += 1;
    // Токены копим рядом со стоимостью: в лог идут оба числа, а в `reports`
    // они уже пишутся `addCost` — тот же счётчик, что у разбора, второго нет.
    budget.tokensIn += response.usage.promptTokens;
    budget.tokensOut += response.usage.completionTokens;

    await this.reports.addCost(
      budget.reportId,
      {
        costRub: response.usage.costRub,
        promptTokens: response.usage.promptTokens,
        completionTokens: response.usage.completionTokens,
      },
      1,
    );

    if (budget.costRub > capRub) {
      throw new SolarFailure('cost_cap');
    }

    return response;
  }

  // --- форма ответа ---------------------------------------------------------

  private view(report: ReportRow | SolarReportRow, paid: boolean, solar?: SolarRow): SolarView {
    const status: SolarStatus =
      report.status === 'ready'
        ? 'ready'
        : report.status === 'failed' || report.status === 'refunded'
          ? 'failed'
          : 'pending';

    const chapters = report.chapters ?? [];
    const progress =
      status === 'ready'
        ? 100
        : status === 'pending'
          ? Math.min(95, 5 + Math.round((chapters.length / SOLAR_SECTIONS.length) * 90))
          : 0;

    const sections: SolarSectionView[] = paid
      ? chapters.map((chapter, index) => ({
          key: chapter.key,
          title: chapter.title,
          body_md: chapter.body_md,
          order: chapter.order ?? index,
        }))
      : [];

    const warnings: SolarWarningView[] =
      status === 'ready'
        ? Object.entries(report.normalization ?? {}).flatMap(([section, diagnostics]) =>
            (diagnostics?.warnings ?? [])
              .filter((code) => (SOLAR_CONTRACT_WARNINGS as readonly string[]).includes(code))
              .map((code) => ({ section, code })),
          )
        : [];

    const caveats: string[] = [];
    if (solar !== undefined && !solar.houses_reliable) {
      caveats.push(SOLAR_UNKNOWN_TIME_CAVEAT);
    }

    return {
      solar_id: solar?.id ?? report.solar_return_id ?? '',
      report_id: report.id,
      chart_id: report.chart_id,
      type: 'solar',
      status,
      progress,
      solar_year_start: solar === undefined ? '' : solar.solar_year_start.toISOString(),
      solar_year_end: solar === undefined ? '' : solar.solar_year_end.toISOString(),
      return_local:
        solar === undefined || solar.tz === null
          ? null
          : this.localOf(solar.solar_year_start, solar.tz),
      place_label: solar?.place_label ?? null,
      houses_reliable: solar?.houses_reliable ?? true,
      caveats,
      created_at: report.created_at.toISOString(),
      ready_at: status === 'ready' ? report.updated_at.toISOString() : null,
      sections,
      warnings,
      ...(report.teaser === null || paid ? {} : { teaser: report.teaser }),
      is_paid: paid,
    };
  }

  /** Местное время возврата по поясу места рождения, а не по поясу сервера. */
  private localOf(moment: Date, tz: string): string {
    try {
      return moment.toLocaleString('ru-RU', { timeZone: tz, timeStyle: 'short', dateStyle: 'long' });
    } catch {
      return moment.toISOString();
    }
  }
}

/** Нарушение уникального индекса (`23505`): второй живой заказ на тот же год. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === '23505'
  );
}

/** Право занял другой заказ: разбор откатывается вместе с транзакцией. */
class SolarGrantTaken extends Error {
  constructor(
    readonly reportId: string,
    readonly solarId: string,
  ) {
    super('solar_grant_taken');
    this.name = 'SolarGrantTaken';
  }
}

/** Модель иногда оборачивает текст в ```markdown — это не часть главы. */
function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:markdown|md)?\s*([\s\S]*?)\s*```$/u.exec(trimmed);
  return fenced?.[1] ?? trimmed;
}
