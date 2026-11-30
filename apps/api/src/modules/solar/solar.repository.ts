import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { AstroChartData } from '../astro/astro.client';
import { DbService } from '../../db/db.service';
import { validationStreak, type ReportHistoryRow } from '../reports/breaker';
import type { ReportChapter, SectionDiagnostics } from '../reports/reports.repository';

/**
 * Хранилище соляров и заказов года.
 *
 * Заказы лежат в той же таблице `reports` (`kind = 'solar'`), что разбор и
 * совместимость: статусы, стоимость, главы и идемпотентность — одна
 * машинерия на все продукты, и второй таблицы заказов быть не должно.
 * Отдельно живёт только `solar_returns` — она про астрономию, а не про заказ.
 */

/** Строка `solar_returns` в объёме, нужном сервису и ответу. */
export interface SolarRow {
  readonly id: string;
  readonly user_id: string;
  readonly chart_id: string;
  readonly solar_year_start: Date;
  readonly solar_year_end: Date;
  readonly natal_sun_longitude: string;
  readonly return_sun_longitude: string;
  readonly place_label: string | null;
  readonly lat: string | null;
  readonly lon: string | null;
  readonly houses_reliable: boolean;
  readonly tz: string | null;
  readonly engine_version: string | null;
  readonly chart_data: unknown;
  readonly created_at: Date;
}

/** Заказ года: `reports` + ссылка на соляр. */
export interface SolarReportRow {
  readonly id: string;
  readonly chart_id: string;
  readonly user_id: string;
  readonly status: string;
  readonly chapters: ReportChapter[] | null;
  readonly error_code: string | null;
  readonly teaser: string | null;
  readonly model: string | null;
  readonly prompt_version: string;
  readonly llm_cost_rub: string;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly normalization: Record<string, SectionDiagnostics> | null;
  readonly solar_return_id: string | null;
}

const SOLAR_COLUMNS = `id, user_id, chart_id, solar_year_start, solar_year_end,
  natal_sun_longitude::text AS natal_sun_longitude,
  return_sun_longitude::text AS return_sun_longitude,
  place_label, lat::text AS lat, lon::text AS lon, houses_reliable, tz, engine_version,
  chart_data, created_at`;

const REPORT_COLUMNS = `id, chart_id, user_id, status::text AS status, chapters, error_code,
  teaser, model, prompt_version, llm_cost_rub, created_at, updated_at, normalization,
  solar_return_id`;

@Injectable()
export class SolarRepository {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  // --- карты ---------------------------------------------------------------

  /** Карта владельца. Чужая карта для человека не существует. */
  async chartForUser(
    chartId: string,
    userId: string,
  ): Promise<{ id: string; data: AstroChartData } | null> {
    return this.db.queryOne<{ id: string; data: AstroChartData }>(
      `SELECT id, data FROM charts WHERE id = $1 AND user_id = $2`,
      [chartId, userId],
    );
  }

  // --- соляры --------------------------------------------------------------

  /**
   * Запись соляра. `ON CONFLICT (chart_id, solar_year_start) DO UPDATE` — это
   * и есть защита от двойного расчёта: два одновременных заказа дают одну
   * строку, а не две, и второй получает тот же `id`.
   *
   * Поля обновляются, потому что расчёт детерминирован: если движок обновится
   * и момент сдвинется, в базе должна остаться **последняя** правда, а не
   * первая. Уже проданный разбор при этом не переписывается — он ссылается на
   * эту строку и читает её.
   */
  async upsertSolar(
    input: {
      readonly userId: string;
      readonly chartId: string;
      readonly solarYearStart: Date;
      readonly solarYearEnd: Date;
      readonly natalSunLongitude: number;
      readonly returnSunLongitude: number;
      readonly placeLabel: string;
      readonly lat: number;
      readonly lon: number;
      readonly housesReliable: boolean;
      readonly tz: string;
      readonly engineVersion: string;
      readonly chartData: unknown;
    },
    client?: PoolClient,
  ): Promise<SolarRow> {
    const sql = `INSERT INTO solar_returns
         (user_id, chart_id, solar_year_start, solar_year_end, natal_sun_longitude,
          return_sun_longitude, place_label, lat, lon, houses_reliable, tz,
          engine_version, chart_data)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)
       ON CONFLICT (chart_id, solar_year_start) DO UPDATE
          SET solar_year_end = EXCLUDED.solar_year_end,
              natal_sun_longitude = EXCLUDED.natal_sun_longitude,
              return_sun_longitude = EXCLUDED.return_sun_longitude,
              place_label = EXCLUDED.place_label,
              lat = EXCLUDED.lat,
              lon = EXCLUDED.lon,
              houses_reliable = EXCLUDED.houses_reliable,
              tz = EXCLUDED.tz,
              engine_version = EXCLUDED.engine_version,
              chart_data = EXCLUDED.chart_data
       RETURNING ${SOLAR_COLUMNS}`;

    const params = [
      input.userId,
      input.chartId,
      input.solarYearStart,
      input.solarYearEnd,
      input.natalSunLongitude,
      input.returnSunLongitude,
      input.placeLabel,
      input.lat,
      input.lon,
      input.housesReliable,
      input.tz,
      input.engineVersion,
      JSON.stringify(input.chartData),
    ];

    const row =
      client === undefined
        ? await this.db.queryOne<SolarRow>(sql, params)
        : ((await client.query<SolarRow>(sql, params)).rows[0] ?? null);

    if (row === null) {
      throw new Error('solar: соляр не записан');
    }

    return row;
  }

  async solarById(id: string): Promise<SolarRow | null> {
    return this.db.queryOne<SolarRow>(
      `SELECT ${SOLAR_COLUMNS} FROM solar_returns WHERE id = $1`,
      [id],
    );
  }

  /** Соляр, который сейчас идёт или уже был: по карте и началу года. */
  async solarForStart(chartId: string, start: Date): Promise<SolarRow | null> {
    return this.db.queryOne<SolarRow>(
      `SELECT ${SOLAR_COLUMNS} FROM solar_returns
        WHERE chart_id = $1 AND solar_year_start = $2`,
      [chartId, start],
    );
  }

  // --- заказы --------------------------------------------------------------

  async reportById(id: string): Promise<SolarReportRow | null> {
    return this.db.queryOne<SolarReportRow>(
      `SELECT ${REPORT_COLUMNS} FROM reports WHERE id = $1 AND kind = 'solar'`,
      [id],
    );
  }

  async owned(id: string, userId: string): Promise<SolarReportRow | null> {
    return this.db.queryOne<SolarReportRow>(
      `SELECT ${REPORT_COLUMNS} FROM reports
        WHERE id = $1 AND user_id = $2 AND kind = 'solar'`,
      [id, userId],
    );
  }

  async findByIdempotencyKey(userId: string, key: string): Promise<SolarReportRow | null> {
    return this.db.queryOne<SolarReportRow>(
      `SELECT ${REPORT_COLUMNS} FROM reports
        WHERE user_id = $1 AND idempotency_key = $2 AND kind = 'solar'`,
      [userId, key],
    );
  }

  /**
   * Заказ года по конкретному соляру. Ключ — не «последний заказ карты»
   * (как у полного разбора), а именно год: соляр на 2026 и 2027 — разные
   * продукты, и второй не должен считаться повтором первого.
   */
  async reportForSolar(solarReturnId: string): Promise<SolarReportRow | null> {
    return this.db.queryOne<SolarReportRow>(
      `SELECT ${REPORT_COLUMNS} FROM reports
        WHERE solar_return_id = $1 AND kind = 'solar'
        ORDER BY created_at DESC
        LIMIT 1`,
      [solarReturnId],
    );
  }

  /**
   * Серия провалов **соляров**. Свой запрос, а не `ReportsRepository`:
   * там `kind = 'report'`, и чужая серия закрывала бы продажу года
   * (ровно та же причина, по которой свой запрос завёл `compat`).
   */
  async validationStreak(limit = 20): Promise<{ streak: number; lastFailedAt: Date | null }> {
    const rows = await this.db.query<ReportHistoryRow>(
      `SELECT error_code, updated_at
         FROM reports
        WHERE kind = 'solar'
        ORDER BY created_at DESC
        LIMIT $1`,
      [limit],
    );
    return validationStreak(rows);
  }
}
