import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DbService } from '../../db/db.service';

/**
 * Разборы глазами поддержки (контракт 1.6.16).
 *
 * В списке — идентификаторы, статус, код ошибки, стоимость и счётчик
 * перезапусков. Текста разбора и вопросов человека здесь нет: поддержке нужно
 * ответить «почему не собралось», а не читать чужой разбор.
 */
export interface AdminReportRow {
  readonly id: string;
  readonly user_id: string;
  readonly chart_id: string;
  readonly kind: string;
  readonly status: string;
  readonly error_code: string | null;
  /** `reports.attempts` — сколько попыток генерации уже было (не лимит). */
  readonly attempts: number;
  readonly llm_cost_rub: string;
  /**
   * Год соляра (итерация 50). `null` — обычный разбор или совместимость.
   *
   * Зачем в админке. `kind = 'solar'` в списке уже показывался, но одна и та
   * же карта встречается в нём несколько раз (2026, 2027…) — без даты года
   * поддержка видит «три одинаковых разбора», а не «три разных года». Вопрос
   * «за какой год» задают первым, поэтому год идёт отдельной строкой рядом с
   * `solar_id`, а не склеивается с `kind`.
   */
  readonly solar_id: string | null;
  readonly solar_year_start: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

export interface AdminReportFilter {
  readonly status: string | null;
  readonly kind: string | null;
  readonly userId: string | null;
  readonly limit: number;
}

/**
 * Колонки с префиксом `r.`: к `reports` присоединяется `solar_returns`, и без
 * префикса `id`/`created_at` стали бы неоднозначными.
 *
 * `LEFT JOIN ... ON sr.id = r.solar_return_id` — не `JOIN` через `chart_id`:
 * годы одной карты различаются именно ссылкой, и только она даёт «этот разбор —
 * за 2027». Старые строки соляров (до 0042) ссылку не имеют — `null`, и это
 * честно: года у них нет.
 *
 * Год отдаётся датой `YYYY-MM-DD` в UTC, а не полным `timestamptz`: панель
 * печатает его строкой заголовка, и время в ней читалось бы как ошибка
 * (а `::text` на `timestamptz` к тому же зависит от пояса сессии).
 */
const COLUMNS = `r.id::text AS id, r.user_id::text AS user_id, r.chart_id::text AS chart_id,
  r.kind::text AS kind, r.status::text AS status, r.error_code, r.attempts, r.llm_cost_rub::text,
  r.solar_return_id::text AS solar_id,
  to_char(sr.solar_year_start AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS solar_year_start,
  r.created_at, r.updated_at`;

const FROM = `reports r LEFT JOIN solar_returns sr ON sr.id = r.solar_return_id`;

@Injectable()
export class AdminReportsRepository {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  /**
   * Список с фильтрами. `LIMIT + 1` — чтобы отдать `truncated` без второго
   * `COUNT(*)` по `reports` (таблица растёт, а панели нужен первый экран).
   */
  async list(filter: AdminReportFilter): Promise<{ rows: readonly AdminReportRow[]; truncated: boolean }> {
    const rows = await this.db.query<AdminReportRow>(
      `SELECT ${COLUMNS}
         FROM ${FROM}
        WHERE ($1::text IS NULL OR r.status::text = $1)
          AND ($2::text IS NULL OR r.kind::text = $2)
          AND ($3::uuid IS NULL OR r.user_id = $3::uuid)
        ORDER BY r.updated_at DESC, r.id
        LIMIT $4`,
      [filter.status, filter.kind, filter.userId, filter.limit + 1],
    );

    return { rows: rows.slice(0, filter.limit), truncated: rows.length > filter.limit };
  }

  async byId(id: string): Promise<AdminReportRow | null> {
    return this.db.queryOne<AdminReportRow>(`SELECT ${COLUMNS} FROM ${FROM} WHERE r.id = $1`, [id]);
  }

  /**
   * Вернуть упавший разбор в очередь.
   *
   * `attempts` и лимит `MAX_ATTEMPTS` (`reports.service`) **не меняются**:
   * это счётчик попыток одной генерации, и перезапуск из панели не должен
   * ни обнулять его, ни обходить лимит. Меняются только `status`, `error_code`
   * и отметки времени — «разбор снова в очереди, ошибка забыта».
   *
   * Новых платежей не создаётся: перезапуск — это повтор уже оплаченной
   * работы, а не вторая покупка.
   */
  async requeue(
    client: PoolClient,
    id: string,
  ): Promise<AdminReportRow | null | 'not_failed'> {
    const current = await client.query<AdminReportRow>(
      `SELECT ${COLUMNS} FROM ${FROM} WHERE r.id = $1 FOR UPDATE OF r`,
      [id],
    );
    const row = current.rows[0];

    if (row === undefined) {
      return null;
    }

    if (row.status !== 'failed') {
      return 'not_failed';
    }

    // Два шага, а не `UPDATE ... RETURNING`: `RETURNING` видит только саму
    // таблицу `reports`, а в ответе нужны год соляра и `solar_id` из
    // `solar_returns`. Строка уже заблокирована `FOR UPDATE OF r` выше, так что
    // между `UPDATE` и дочитыванием её никто не изменит.
    const updated = await client.query<{ id: string }>(
      `UPDATE reports r
          SET status = 'queued',
              error_code = NULL,
              started_at = NULL,
              finished_at = NULL,
              updated_at = now()
        WHERE r.id = $1
        RETURNING r.id`,
      [id],
    );

    if (updated.rows[0] === undefined) {
      return null;
    }

    const fresh = await client.query<AdminReportRow>(
      `SELECT ${COLUMNS} FROM ${FROM} WHERE r.id = $1`,
      [id],
    );

    return fresh.rows[0] ?? null;
  }
}
