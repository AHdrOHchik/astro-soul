import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { Chart } from '@astro-soul/shared';
import { DbService } from '../../db/db.service';
import { validationStreak, type ReportHistoryRow } from './breaker';

/** Одна глава в `reports.chapters` — ровно то, что ждёт контракт в `sections`. */
export interface ReportChapter {
  readonly key: string;
  readonly title: string;
  readonly body_md: string;
  readonly order: number;
}

/**
 * Что нормализатор сделал с главой (итерация 18): коды из `normalize.ts`.
 * `null` — глава не потребовала правок (или запись старая).
 */
export interface SectionDiagnostics {
  readonly normalized: readonly string[];
  readonly warnings: readonly string[];
}

export interface ReportRow {
  readonly id: string;
  readonly chart_id: string;
  readonly user_id: string;
  readonly kind: string;
  readonly status: string;
  readonly chapters: ReportChapter[] | null;
  readonly llm_cost_rub: string;
  readonly error_code: string | null;
  readonly teaser: string | null;
  readonly model: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly refunded_at: Date | null;
  readonly normalization: Record<string, SectionDiagnostics> | null;
  /** Соляр, по которому написан год (итерация 48); у разбора — `null`. */
  readonly solar_return_id: string | null;
}

export interface ChartRowForReport {
  readonly id: string;
  /**
   * В `charts.data` лежит ответ движка целиком (`AstroChartData`), а карта
   * контракта — в поле `chart`. Ошибка «читаю data.planets» здесь стоила бы
   * 500 на заказе, поэтому форма описана явно.
   */
  readonly data: { readonly chart: Chart };
  readonly time_known: boolean;
}

const COLUMNS = `id, chart_id, user_id, kind::text AS kind, status::text AS status, chapters,
  llm_cost_rub, error_code, teaser, model, created_at, updated_at, refunded_at, normalization,
  solar_return_id`;

@Injectable()
export class ReportsRepository {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  /** Карта пользователя: чужая карта для него не существует (404, не 403). */
  async chartForUser(chartId: string, userId: string): Promise<ChartRowForReport | null> {
    return this.db.queryOne<ChartRowForReport>(
      `SELECT id, data, time_known FROM charts WHERE id = $1 AND user_id = $2`,
      [chartId, userId],
    );
  }

  /**
   * Заказ разбора по ключу идемпотентности.
   *
   * `kind = 'report'` появился в итерации 23: ключи у разбора и совместимости
   * живут в одном пространстве (`user_id`, `idempotency_key`), и без фильтра
   * повтор с тем же ключом вернул бы чужой заказ — человек вместо разбора
   * получил бы ссылку на совместимость.
   */
  async findByIdempotencyKey(userId: string, key: string): Promise<ReportRow | null> {
    return this.db.queryOne<ReportRow>(
      `SELECT ${COLUMNS} FROM reports
        WHERE user_id = $1 AND idempotency_key = $2 AND kind = 'report'`,
      [userId, key],
    );
  }

  /**
   * Доступ к полному разбору **именно этой** карты.
   *
   * Покупка без `chart_id` не «прикрепляется» к первой карте: скрытая
   * привязка платного товара — сюрприз для пользователя. Такой платёж
   * (до 1.5.2) просто не открывает разбор; новые покупки `one_149` без
   * `chart_id` не создаются — это проверяет `/billing/invoice`.
   */
  async hasReportEntitlement(userId: string, chartId: string): Promise<boolean> {
    const row = await this.db.queryOne<{ id: string }>(
      `SELECT id FROM entitlements
        WHERE user_id = $1
          AND kind = 'report'
          AND status = 'active'
          AND (expires_at IS NULL OR expires_at > now())
          AND chart_id = $2
        LIMIT 1`,
      [userId, chartId],
    );
    return row !== null;
  }

  /**
   * Ключ готового PDF разбора для `Report.pdf_url` (1.6.8).
   *
   * Возвращается именно ключ хранилища, а не ссылка: подпись живёт 24 часа,
   * поэтому её считает сервис в момент ответа. `null` — файла ещё нет (или он
   * собран другим движком/промптом: тогда это другой документ).
   */
  async readyPdfKey(
    reportId: string,
    engineVersion: string,
    promptVersion: string,
  ): Promise<string | null> {
    const row = await this.db.queryOne<{ storage_key: string }>(
      `SELECT storage_key FROM report_pdfs
        WHERE report_id = $1 AND engine_version = $2 AND prompt_version = $3
          AND status = 'ready' AND storage_key IS NOT NULL
        LIMIT 1`,
      [reportId, engineVersion, promptVersion],
    );

    return row?.storage_key ?? null;
  }

  async byId(id: string): Promise<ReportRow | null> {
    return this.db.queryOne<ReportRow>(
      `SELECT ${COLUMNS} FROM reports WHERE id = $1 AND kind = 'report'`,
      [id],
    );
  }

  /** Последний разбор по карте любого статуса: повторный заказ не плодит дубли. */
  async latestForChart(chartId: string, kind: string): Promise<ReportRow | null> {
    return this.db.queryOne<ReportRow>(
      `SELECT ${COLUMNS} FROM reports
        WHERE chart_id = $1 AND kind = $2::report_kind
        ORDER BY created_at DESC
        LIMIT 1`,
      [chartId, kind],
    );
  }

  async findReadyForChart(chartId: string, kind: string): Promise<ReportRow | null> {
    return this.db.queryOne<ReportRow>(
      `SELECT ${COLUMNS} FROM reports WHERE chart_id = $1 AND kind = $2::report_kind AND status = 'ready'`,
      [chartId, kind],
    );
  }

  /**
   * Создаёт заказ. Уникальный индекс `(user_id, idempotency_key)` — последняя
   * линия обороны: три тапа по кнопке приходят одновременно, и проигравший
   * гонку получает уже созданный разбор, а не второй.
   */
  async create(
    input: {
      readonly chartId: string;
      readonly userId: string;
      readonly kind: string;
      readonly idempotencyKey: string;
      readonly chartHash: string;
      readonly model: string;
      readonly promptVersion: string;
      readonly structureVersion: string;
      /** Версия блока `chart_facts` в промпте (v1.1 — полная карта, v1.2 — отбор). */
      readonly chartFactsVersion: string;
      /**
       * Соляр, по которому пишется год (итерация 48). У полного разбора и
       * совместимости — `undefined`: колонка остаётся `NULL`, и это правда.
       */
      readonly solarReturnId?: string | null;
    },
    /**
     * Транзакция вызывающего (итерация 47). Нужна заказу: строка разбора и
     * занятие одноразового права обязаны коммититься вместе, иначе «право
     * занято, а разбора нет» или наоборот.
     */
    client?: PoolClient,
  ): Promise<{ readonly row: ReportRow; readonly inserted: boolean }> {
    const sql = `INSERT INTO reports
         (chart_id, user_id, kind, status, idempotency_key, chart_hash, model, prompt_version,
          report_structure_version, chart_facts_version, solar_return_id)
       VALUES ($1, $2, $3::report_kind, 'queued', $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
       RETURNING ${COLUMNS}`;

    const params = [
      input.chartId,
      input.userId,
      input.kind,
      input.idempotencyKey,
      input.chartHash,
      input.model,
      input.promptVersion,
      input.structureVersion,
      input.chartFactsVersion,
      input.solarReturnId ?? null,
    ];

    const inserted =
      client === undefined
        ? await this.db.queryOne<ReportRow>(sql, params)
        : ((await client.query<ReportRow>(sql, params)).rows[0] ?? null);

    if (inserted !== null) {
      return { row: inserted, inserted: true };
    }

    const existing = await this.findByIdempotencyKey(input.userId, input.idempotencyKey);
    if (existing === null) {
      throw new Error('reports: конфликт ключа идемпотентности без второй строки');
    }
    // `inserted: false` — строку создал кто-то другой (тот же ключ
    // идемпотентности). Право занимать нельзя: разбор не наш.
    return { row: existing, inserted: false };
  }

  async start(id: string): Promise<void> {
    await this.db.query(
      `UPDATE reports SET status = 'planning', started_at = now(), updated_at = now() WHERE id = $1`,
      [id],
    );
  }

  async savePlan(id: string, plan: unknown): Promise<void> {
    await this.db.query(`UPDATE reports SET plan = $2::jsonb, updated_at = now() WHERE id = $1`, [
      id,
      JSON.stringify(plan),
    ]);
  }

  /** Сохраняет главы и прогресс целиком: `GET` во время генерации видит их сразу. */
  async saveProgress(input: {
    readonly id: string;
    readonly status: 'writing' | 'ready';
    readonly chapters: readonly ReportChapter[];
    readonly teaser: string | null;
    readonly digests?: readonly string[];
    readonly validation?: unknown;
    readonly sectionStatus?: unknown;
    readonly normalization?: unknown;
  }): Promise<void> {
    await this.db.query(
      `UPDATE reports
          SET status = $2::report_status,
              chapters = $3::jsonb,
              teaser = COALESCE($4, teaser),
              digests = COALESCE($5::jsonb, digests),
              validation = COALESCE($6::jsonb, validation),
              section_status = COALESCE($7::jsonb, section_status),
              normalization = COALESCE($8::jsonb, normalization),
              updated_at = now(),
              finished_at = CASE WHEN $2 = 'ready' THEN now() ELSE finished_at END
        WHERE id = $1`,
      [
        input.id,
        input.status,
        JSON.stringify(input.chapters),
        input.teaser,
        input.digests === undefined ? null : JSON.stringify(input.digests),
        input.validation === undefined ? null : JSON.stringify(input.validation),
        input.sectionStatus === undefined ? null : JSON.stringify(input.sectionStatus),
        input.normalization === undefined ? null : JSON.stringify(input.normalization),
      ],
    );
  }

  /** Стоимость копится по факту вызовов: деньги списаны, даже если глава не прошла. */
  /**
   * Стоимость и токены — из одного `usage` одного вызова.
   *
   * Раньше рядом жила `llm_cost_usd`, которая не считалась вовсе (всегда 0):
   * две «стоимости» в одной строке противоречили друг другу. Теперь формула
   * одна — рубли по цене модели, а `llm_tokens_in/out` объясняют сумму.
   */
  async addCost(
    id: string,
    usage: { readonly costRub: number; readonly promptTokens: number; readonly completionTokens: number },
    attempts: number,
  ): Promise<void> {
    await this.db.query(
      `UPDATE reports
          SET llm_cost_rub = llm_cost_rub + $2,
              llm_tokens_in = llm_tokens_in + $3,
              llm_tokens_out = llm_tokens_out + $4,
              attempts = attempts + $5,
              updated_at = now()
        WHERE id = $1`,
      [id, usage.costRub, usage.promptTokens, usage.completionTokens, attempts],
    );
  }

  /** Диагностика неудачной попытки: главы не трогаем, статус не меняем. */
  async saveDiagnostics(
    id: string,
    sectionStatus: unknown,
    validation: unknown,
    normalization: unknown = null,
  ): Promise<void> {
    await this.db.query(
      `UPDATE reports SET section_status = $2::jsonb, validation = $3::jsonb,
              normalization = COALESCE($4::jsonb, normalization), updated_at = now()
        WHERE id = $1`,
      [id, JSON.stringify(sectionStatus), JSON.stringify(validation), normalization === null ? null : JSON.stringify(normalization)],
    );
  }

  async fail(id: string, errorCode: string): Promise<void> {
    await this.db.query(
      `UPDATE reports SET status = 'failed', error_code = $2, finished_at = now(), updated_at = now()
        WHERE id = $1 AND status IN ('queued', 'planning', 'writing')`,
      [id, errorCode],
    );
  }

  async owned(id: string, userId: string): Promise<ReportRow | null> {
    return this.db.queryOne<ReportRow>(
      `SELECT ${COLUMNS} FROM reports
        WHERE id = $1 AND user_id = $2 AND kind = 'report'`,
      [id, userId],
    );
  }

  /**
   * Серия провалов валидации подряд по истории разборов — вход circuit
   * breaker'а (`breaker.ts`).
   *
   * Считается по последним строкам, а не SQL-окном: серия короткая (обычно
   * 0–3), и «ведущие строки с кодом провала» проще прочитать кодом, чем
   * выражать рекурсией в запросе. `validation`, записанный до итерации 17,
   * тоже считается — иначе брейкер не увидел бы прогон 16.11.2026.
   */
  /**
   * Серия провалов валидации **разборов**.
   *
   * `kind = 'report'` появился в итерации 23: до совместимости в `reports`
   * других видов не было, и запрос без фильтра был корректен. Теперь без него
   * провал четырёх разделов совместимости закрывал бы продажу разборов —
   * то есть чужой брейкер. У совместимости свой такой же запрос в
   * `compat.repository.ts`.
   */
  async validationStreak(limit = 20): Promise<{ streak: number; lastFailedAt: Date | null }> {
    const rows = await this.db.query<ReportHistoryRow>(
      `SELECT error_code, updated_at
         FROM reports
        WHERE kind = 'report'
        ORDER BY created_at DESC
        LIMIT $1`,
      [limit],
    );
    return validationStreak(rows);
  }

  /** Расход на LLM за текущий календарный месяц, рубли. */
  async monthCostRub(): Promise<number> {
    const row = await this.db.queryOne<{ sum: string }>(
      `SELECT COALESCE(SUM(llm_cost_rub), 0)::text AS sum
         FROM reports
        WHERE created_at >= date_trunc('month', now())`,
    );
    return Number(row?.sum ?? 0);
  }
}
