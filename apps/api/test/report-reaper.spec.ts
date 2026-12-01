import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { INIT_DATA_HEADER } from '../src/modules/auth/init-data';
import { PROMPT_VERSION } from '../src/modules/reports/prompts';
import { STRUCTURE_VERSION } from '../src/modules/reports/validators';
import { createTestContext, truncateAll, type TestContext } from './test-app';
import { signInitData } from './init-data-fixture';
import { FICTIONAL_USER, TEST_BOT_TOKEN } from './test-env';
import { makeFakeAstro } from './fake-astro';
import { makeFakeTelegram } from './fake-telegram';
import type { LlmProvider, LlmRequest, LlmResponse } from '../src/modules/llm/llm.client';
import type { JobRunResult } from '../src/modules/ops/jobs.service';

/**
 * Реапер брошенных заказов — итерация 50.
 *
 * Дефект, который проверяется. Право на разбор занимается на заказе и гасится
 * только на `ready`. Если процесс воркера умирает между этими точками, заказ
 * навсегда остаётся `queued/planning/writing`: текста нет, новую попытку
 * `POST /reports` не принимает (отвечает существующим заказом), а касса
 * отказывает `422 report_already_owned`, потому что право занято. Человек с
 * оплаченным доступом остаётся ни с чем — ни получить, ни купить.
 *
 * Тест воспроизводит ровно это состояние на настоящем Postgres: старый
 * `updated_at`, заказ в `writing`, право занято — и проверяет, что прогон джоба
 * освобождает и заказ, и право, а повторный заказ проходит.
 */

const JOBS_SECRET = 'test-jobs-secret-reaper-0123456789';
const USER_ID = 448_500_001;
/** Порог из env меньше дефолта (30) — чтобы тест проверял чтение env, а не константу. */
const THRESHOLD_MINUTES = 45;

/** Модель, которая падает: заказ после реапера должен приниматься заново. */
class DownLlm implements LlmProvider {
  readonly name = 'down-stub';
  readonly usage = { promptTokens: 0, completionTokens: 0 };

  complete(_input: LlmRequest): Promise<LlmResponse> {
    return Promise.reject(new Error('провайдер недоступен'));
  }
}

let ctx: TestContext;

function initDataFor(id: number = USER_ID): string {
  return signInitData({ botToken: TEST_BOT_TOKEN, user: { ...FICTIONAL_USER, id } });
}

async function userIdOf(): Promise<string> {
  await request(ctx.app.getHttpServer()).get('/api/v1/me').set(INIT_DATA_HEADER, initDataFor()).expect(200);
  const row = await ctx.db.queryOne<{ id: string }>(
    `SELECT id::text AS id FROM users WHERE telegram_id = $1`,
    [String(USER_ID)],
  );

  return row?.id ?? '';
}

const BIRTH = {
  birth_date: '1990-02-11',
  birth_time: '09:05',
  time_precision: 'exact',
  birth_place: { name: 'Москва', country: 'RU', lat: 55.7558, lon: 37.6173, tz: 'Europe/Moscow' },
  consent: { accepted: true, version: '2026-11-10' },
};

/**
 * Карта — через `POST /charts`, а не SQL-ом: заказу нужны настоящие `data`
 * (движок в фикстуре) и `input_hash`, иначе `POST /reports` падает на разборе
 * факторов. Фикстура карты не заменяет проверяемое: проверяются строки
 * `reports`/`grants`.
 */
async function buildChart(): Promise<string> {
  const response = await request(ctx.app.getHttpServer())
    .post('/api/v1/charts')
    .set(INIT_DATA_HEADER, initDataFor())
    .send(BIRTH)
    .expect(201);

  return response.body.chart.chart_id as string;
}

/**
 * Заказ в состоянии «воркер умер»: строка `writing`, право занято ею, а
 * последнее движение было `ageMinutes` минут назад.
 *
 * Через API такое состояние не получить (оно и есть дефект), поэтому строка
 * собирается SQL-ом — но ровно из тех колонок, которые пишет сам код.
 */
async function stuckOrder(
  ageMinutes: number,
  options: { readonly kind?: string; readonly status?: string } = {},
): Promise<{ reportId: string; grantId: string }> {
  const chartId = await buildChart();
  const userId = await userIdOf();

  const report = await ctx.db.queryOne<{ id: string }>(
    `INSERT INTO reports
       (chart_id, user_id, kind, status, prompt_version, report_structure_version, updated_at)
     VALUES ($1, $2, $3::report_kind, $4::report_status, $5, $6, now() - make_interval(mins => $7))
     RETURNING id::text AS id`,
    [chartId, userId, options.kind ?? 'report', options.status ?? 'writing', PROMPT_VERSION, STRUCTURE_VERSION, ageMinutes],
  );
  const reportId = report?.id ?? '';

  const grant = await ctx.db.queryOne<{ id: string }>(
    `INSERT INTO grants (user_id, kind, source, report_id)
     VALUES ($1, 'single_report', 'admin', $2)
     RETURNING id::text AS id`,
    [userId, reportId],
  );

  return { reportId, grantId: grant?.id ?? '' };
}

async function runJobs(query = ''): Promise<JobRunResult> {
  const response = await request(ctx.app.getHttpServer())
    .post(`/api/v1/internal/jobs/run${query}`)
    .set('X-Jobs-Secret', JOBS_SECRET)
    .expect(202);

  return response.body as JobRunResult;
}

async function reportRow(id: string): Promise<{ status: string; error_code: string | null } | null> {
  return ctx.db.queryOne<{ status: string; error_code: string | null }>(
    `SELECT status::text AS status, error_code FROM reports WHERE id = $1`,
    [id],
  );
}

async function grantRow(id: string): Promise<{ consumed_at: Date | null; report_id: string | null } | null> {
  return ctx.db.queryOne<{ consumed_at: Date | null; report_id: string | null }>(
    `SELECT consumed_at, report_id::text AS report_id FROM grants WHERE id = $1`,
    [id],
  );
}

beforeAll(async () => {
  ctx = await createTestContext({
    astro: makeFakeAstro(),
    telegram: makeFakeTelegram(),
    llm: new DownLlm(),
    env: { INTERNAL_JOB_SECRET: JOBS_SECRET, STALE_REPORT_MINUTES: String(THRESHOLD_MINUTES) },
  });
});

afterAll(async () => {
  await ctx.close();
});

beforeEach(async () => {
  await truncateAll(ctx.db);
});

describe('stale_reports_reaper', () => {
  it('заказ молчит дольше порога → failed, право свободно, повторный заказ проходит', async () => {
    const { reportId, grantId } = await stuckOrder(THRESHOLD_MINUTES + 15);

    // Исходное состояние — то самое, из-за которого человек «ни получить, ни
    // купить»: заказ жив, право занято.
    expect((await reportRow(reportId))?.status).toBe('writing');
    expect((await grantRow(grantId))?.report_id).toBe(reportId);

    const result = await runJobs();

    expect(result.stale_reports_reaped).toBe(1);
    expect(await reportRow(reportId)).toMatchObject({ status: 'failed', error_code: 'stale' });
    // Право возвращено: тот же `releaseClaim`, что и при провале генерации.
    expect(await grantRow(grantId)).toMatchObject({ report_id: null, consumed_at: null });

    // И дверь заказа снова открыта: `POST /reports` принимает новую попытку, а
    // не отвечает старым заказом.
    const again = await request(ctx.app.getHttpServer())
      .post('/api/v1/reports')
      .set(INIT_DATA_HEADER, initDataFor())
      .set('Idempotency-Key', 'reaper-repeat-1')
      .send({ chart_id: await chartOfUser(), type: 'full' })
      .expect(202);

    expect((again.body as { report_id: string }).report_id).not.toBe(reportId);
  });

  it('заказ моложе порога не трогаем: срок считается по последнему движению', async () => {
    const { reportId, grantId } = await stuckOrder(THRESHOLD_MINUTES - 5);

    const result = await runJobs();

    expect(result.stale_reports_reaped).toBe(0);
    expect((await reportRow(reportId))?.status).toBe('writing');
    expect((await grantRow(grantId))?.report_id).toBe(reportId);
  });

  it('повторный прогон ничего не находит: строка уже failed', async () => {
    const { reportId } = await stuckOrder(THRESHOLD_MINUTES + 60);

    expect((await runJobs()).stale_reports_reaped).toBe(1);
    // `failed` из выборки вышел — иначе каждый прогон заново освобождал бы
    // право и затирал `updated_at`, а по нему поддержка ищет свежие провалы.
    expect((await runJobs()).stale_reports_reaped).toBe(0);
    expect((await reportRow(reportId))?.status).toBe('failed');
  });

  it('готовый разбор не трогаем, даже если `updated_at` старый', async () => {
    const { reportId, grantId } = await stuckOrder(THRESHOLD_MINUTES + 600, { status: 'ready' });
    await ctx.db.query(`UPDATE grants SET consumed_at = now() WHERE id = $1`, [grantId]);

    const result = await runJobs();

    expect(result.stale_reports_reaped).toBe(0);
    expect((await reportRow(reportId))?.status).toBe('ready');
    expect((await grantRow(grantId))?.consumed_at).not.toBeNull();
  });

  it('солярный заказ реапится тем же джобом: вид разбора не важен', async () => {
    const { reportId, grantId } = await stuckOrder(THRESHOLD_MINUTES + 5, { kind: 'solar' });

    expect((await runJobs()).stale_reports_reaped).toBe(1);
    expect((await reportRow(reportId))?.status).toBe('failed');
    expect((await grantRow(grantId))?.report_id).toBeNull();
  });

  it('джоб вызывается по имени: `?job=stale_reports_reaper` — не 403 unknown_job', async () => {
    const { reportId } = await stuckOrder(THRESHOLD_MINUTES + 5);

    const result = await runJobs('?job=stale_reports_reaper');

    // Точечный прогон: только этот джоб, остальные поля результата — нули.
    expect(result.stale_reports_reaped).toBe(1);
    expect(result.subscriptions_expired).toBe(0);
    expect((await reportRow(reportId))?.status).toBe('failed');
  });

  it('без `updated_at` старше порога заказ «планируется» не бесконечно', async () => {
    // `planning` — вторая из трёх живых стадий; проверяем, что выборка не
    // ограничена одной `writing`.
    const { reportId } = await stuckOrder(THRESHOLD_MINUTES + 1, { status: 'planning' });

    expect((await runJobs()).stale_reports_reaped).toBe(1);
    expect((await reportRow(reportId))?.status).toBe('failed');
  });
});

/** Карта пользователя, заведённая фикстурой (у одной карты — один заказ). */
async function chartOfUser(): Promise<string> {
  const row = await ctx.db.queryOne<{ id: string }>(
    `SELECT c.id::text AS id
       FROM charts c JOIN users u ON u.id = c.user_id
      WHERE u.telegram_id = $1
      ORDER BY c.created_at DESC
      LIMIT 1`,
    [String(USER_ID)],
  );

  return row?.id ?? '';
}
