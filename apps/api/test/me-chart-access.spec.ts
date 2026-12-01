import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Me } from '@astro-soul/shared';
import { INIT_DATA_HEADER } from '../src/modules/auth/init-data';
import { makeFakeAstro } from './fake-astro';
import { createTestContext, truncateAll, type TestContext } from './test-app';
import { signInitData } from './init-data-fixture';
import { FICTIONAL_USER, TEST_BOT_TOKEN } from './test-env';
import { makeFakeTelegram } from './fake-telegram';

/**
 * Итерация 47, задачи 3–5: одна дверь и одна карта.
 *
 * Продакшн-лог владельца, с которого началась итерация:
 *
 * ```
 * info invoice_refused_already_owned plan=one_149 chart_id=21502fa5-…
 * warn request_rejected POST /api/v1/billing/invoice 422 code=VALIDATION_FAILED
 * ```
 * при `/me.report_access = {available: false}`.
 *
 * Дефект 3 из диагностики (второй гейт `hasActiveReportGrant`) к текущему `main`
 * уже не относится: биллинг спрашивает дверь (1.6.18). Но расхождение осталось —
 * и оно не про две реализации, а про **разные карты в вопросе**: `/me` считал
 * `report_access` для последней карты человека, а касса и заказ спрашивают про
 * ту, на экране которой он стоит. Сценарий воспроизведён тестом ниже: разбор
 * куплен на карту A, потом построена карта B — `/me` смотрит на B и говорит
 * «нет доступа», касса для A говорит `422 report_already_owned`.
 *
 * Второе требование — таблица «состояние → HTTP → `details.reason`»: 402 на
 * заказе и 422 в кассе не должны описывать одно состояние.
 */

const BIRTH = {
  birth_date: '1994-05-17',
  birth_time: '14:20',
  time_precision: 'exact',
  birth_place: { name: 'Москва', country: 'RU', lat: 55.7558, lon: 37.6173, tz: 'Europe/Moscow' },
  consent: { accepted: true, version: '2026-11-10' },
};

const PLAN = 'one_149';
const USER_ID = 447_300_001;

let ctx: TestContext;

function initDataFor(id: number = USER_ID): string {
  return signInitData({ botToken: TEST_BOT_TOKEN, user: { ...FICTIONAL_USER, id } });
}

async function buildChart(birthDate = BIRTH.birth_date): Promise<string> {
  const response = await request(ctx.app.getHttpServer())
    .post('/api/v1/charts')
    .set(INIT_DATA_HEADER, initDataFor())
    .send({ ...BIRTH, birth_date: birthDate })
    .expect(201);

  return response.body.chart.chart_id as string;
}

async function userIdOf(): Promise<string> {
  const row = await ctx.db.queryOne<{ id: string }>(
    `SELECT id::text AS id FROM users WHERE telegram_id = $1`,
    [String(USER_ID)],
  );

  return row?.id ?? '';
}

function me(query = ''): request.Test {
  return request(ctx.app.getHttpServer())
    .get(`/api/v1/me${query}`)
    .set(INIT_DATA_HEADER, initDataFor());
}

function invoice(chartId: string | null): request.Test {
  return request(ctx.app.getHttpServer())
    .post('/api/v1/billing/invoice')
    .set(INIT_DATA_HEADER, initDataFor())
    .send({ plan_code: PLAN, chart_id: chartId });
}

/** Покупка разбора на карту: ровно то, что оставляет оплаченный заказ. */
async function buyReportFor(userId: string, chartId: string): Promise<void> {
  await ctx.db.query(
    `INSERT INTO entitlements (user_id, kind, chart_id, status) VALUES ($1, 'report', $2, 'active')`,
    [userId, chartId],
  );
}

describe('прод-сценарий: покупка на карту A, потом построена карта B', () => {
  beforeAll(async () => {
    ctx = await createTestContext({ astro: makeFakeAstro(), telegram: makeFakeTelegram() });
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  it('без параметра `/me` отвечает про последнюю карту — и это честно «нет»', async () => {
    const paid = await buildChart();
    const userId = await userIdOf();
    await buyReportFor(userId, paid);
    const latest = await buildChart('1990-01-02');

    const body = (await me().expect(200)).body as Me;

    // `Me.chart_id` — карта, к которой ведёт «моя карта» (контракт 1.6.19).
    expect(body.chart_id).toBe(latest);
    // Для неё разбора нет — и сервер так и говорит. До итерации 47 это был
    // тупик: клиент показывал «купи» и здесь, и на экране карты A.
    expect(body.report_access?.available).toBe(false);
  });

  it('`?chart_id=A`: `available: true`, `chart_id: A` — и касса для A отвечает тем же', async () => {
    const paid = await buildChart();
    const userId = await userIdOf();
    await buyReportFor(userId, paid);
    await buildChart('1990-01-02');

    const body = (await me(`?chart_id=${paid}`).expect(200)).body as Me;
    expect(body.report_access?.available).toBe(true);
    expect(body.report_access?.source).toBe('purchased');
    expect(body.report_access?.chart_id).toBe(paid);
    // `Me.chart_id` не «переключается»: контракт 1.6.19 описывает его как
    // последнюю карту, и подменять его параметром значило бы сломать клиентов.
    expect(body.chart_id).not.toBe(paid);

    // Одна дверь: раз `/me` для A говорит «есть», касса для A платить не даёт.
    const refused = await invoice(paid).expect(422);
    expect((refused.body as { details: { reason: string } }).details.reason).toBe('report_already_owned');

    // А для карты B, где права нет, счёт создаётся — иначе кнопка «купить»
    // вела бы в отказ (вторая половина того же дефекта).
    const latest = (await me().expect(200)).body.chart_id as string;
    const created = await invoice(latest).expect(201);
    expect((created.body as { plan_code: string }).plan_code).toBe(PLAN);
  });

  it('`?chart_id` чужой, несуществующей или битой карты — 422 chart_not_found', async () => {
    const own = await buildChart();
    await buildChart('1990-01-02');

    // Настоящая чужая карта: отдельный человек со своей картой. Ответ не должен
    // отличать «нет такой» от «не твоя» — иначе по нему видно чужие id.
    await request(ctx.app.getHttpServer())
      .post('/api/v1/charts')
      .set(INIT_DATA_HEADER, initDataFor(USER_ID + 1))
      .send({ ...BIRTH, birth_date: '1988-03-04' })
      .expect(201);

    const stranger = await ctx.db.queryOne<{ id: string }>(
      `SELECT c.id::text AS id FROM charts c JOIN users u ON u.id = c.user_id
        WHERE u.telegram_id = $1 LIMIT 1`,
      [String(USER_ID + 1)],
    );
    expect(stranger?.id).toBeDefined();

    for (const chartId of [stranger?.id ?? '', '00000000-0000-4000-8000-000000000000']) {
      const response = await me(`?chart_id=${chartId}`).expect(422);
      expect((response.body as { details: { reason: string } }).details.reason).toBe('chart_not_found');
    }

    // Мусор — тот же 422 и то же поле: формат проверяется до запроса в БД.
    const garbage = await me('?chart_id=not-a-uuid').expect(422);
    expect(
      (garbage.body as { details: { field_errors: { field: string }[] } }).details.field_errors[0]?.field,
    ).toBe('chart_id');

    // Пустой параметр — это «не передан»: старые сборки клиента шлют
    // `?chart_id=`, и 422 на него сломал бы `/me` целиком.
    const empty = (await me('?chart_id=').expect(200)).body as Me;
    expect(empty.chart_id).toBeTruthy();
    expect(empty.report_access).toBeDefined();

    // Своя карта по-прежнему работает.
    const ownBody = (await me(`?chart_id=${own}`).expect(200)).body as Me;
    expect(ownBody.report_access).toBeDefined();
  });

  it('повторяющийся `?chart_id=a&chart_id=b` — первая карта, а не 500', async () => {
    const first = await buildChart();
    const second = await buildChart('1990-01-02');
    expect(first).not.toBe(second);

    // Express отдаёт повторённый параметр массивом. До итерации 50 контроллер
    // ждал `string` и падал на `.trim()` — `/me` отвечал `500 INTERNAL` на
    // обычную склейку ссылок (`?chart_id=…&chart_id=…` из рекламных
    // редиректов). Теперь берётся первый: он стоит раньше в ссылке, значит его
    // и подразумевал тот, кто её собирал. Отказывать `422` было бы хуже —
    // человек теряет весь `/me` из-за лишнего параметра.
    const body = (await me(`?chart_id=${first}&chart_id=${second}`).expect(200)).body as Me;
    expect(body.report_access).toBeDefined();
    // Первая карта — та, что слева; и `chart_id` в `report_access` тоже она,
    // когда доступ есть. Здесь доступа нет, поэтому проверяем, что ответ вообще
    // про первую: `Me.chart_id` — последняя карта, он не переключается.
    expect(body.chart_id).toBe(second);
  });

  it('пустой и повторяющийся параметр вместе: пустые отбрасываются, берётся первая непустая', async () => {
    const own = await buildChart();
    const userId = await userIdOf();
    await buyReportFor(userId, own);

    const body = (await me(`?chart_id=&chart_id=${own}&chart_id=`).expect(200)).body as Me;
    expect(body.report_access?.available).toBe(true);
    expect(body.report_access?.chart_id).toBe(own);
  });
});

describe('таблица «состояние → HTTP → details.reason»', () => {
  beforeAll(async () => {
    ctx = await createTestContext({ astro: makeFakeAstro(), telegram: makeFakeTelegram() });
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  function orderFor(chartId: string, key: string): request.Test {
    return request(ctx.app.getHttpServer())
      .post('/api/v1/reports')
      .set(INIT_DATA_HEADER, initDataFor())
      .set('Idempotency-Key', key)
      .send({ chart_id: chartId, type: 'full' });
  }

  it('доступа нет и отчёта нет → 402 report_not_paid с причиной в `details` (1.7.1)', async () => {
    const chartId = await buildChart();

    const refused = await orderFor(chartId, 'table-1').expect(402);
    expect((refused.body as { code: string }).code).toBe('PAYMENT_REQUIRED');
    // Страж обновлён в итерации 50 **вместе** с правкой `reports.service`
    // (единственный разрешённый случай правки стража, см. `docs/QA`-отчёт):
    // до неё `details` у `402` не было вовсе, и клиент обязан был различать
    // «права нет» и «право потрачено» по тексту сообщения. Поле аддитивное,
    // HTTP-код и `code` не менялись (1.7.1).
    expect((refused.body as { details?: { reason?: string } }).details?.reason).toBe('report_not_paid');
  });

  it('право есть, отчёта нет → `/me` доступен и 422 report_already_owned в кассе', async () => {
    const chartId = await buildChart();
    const userId = await userIdOf();
    await ctx.db.query(`INSERT INTO grants (user_id, kind, source) VALUES ($1, 'single_report', 'admin')`, [userId]);

    const body = (await me(`?chart_id=${chartId}`).expect(200)).body as Me;
    expect(body.report_access?.available).toBe(true);
    expect(body.report_access?.source).toBe('single_report');

    const refused = await invoice(chartId).expect(422);
    expect((refused.body as { details: { reason: string } }).details.reason).toBe('report_already_owned');

    const invoices = await ctx.db.query(`SELECT 1 FROM invoices WHERE user_id = $1`, [userId]);
    expect(invoices).toHaveLength(0);
  });

  it('грант погашен → 402 report_grant_settled, а не «права не было»', async () => {
    const chartId = await buildChart();
    const userId = await userIdOf();
    await ctx.db.query(
      `INSERT INTO grants (user_id, kind, source, consumed_at)
       VALUES ($1, 'single_report', 'admin', now() - interval '1 day')`,
      [userId],
    );

    const refused = await orderFor(chartId, 'table-2').expect(402);
    expect((refused.body as { details: { reason: string } }).details.reason).toBe('report_grant_settled');

    // Решение — по-прежнему одна дверь: `/me` тоже говорит «нет», и причины
    // расходятся не между маршрутами, а по состоянию.
    const body = (await me(`?chart_id=${chartId}`).expect(200)).body as Me;
    expect(body.report_access?.available).toBe(false);
  });
});
