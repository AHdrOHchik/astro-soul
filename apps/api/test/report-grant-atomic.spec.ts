import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { INIT_DATA_HEADER } from '../src/modules/auth/init-data';
import { makeFakeAstro } from './fake-astro';
import { createTestContext, truncateAll, type TestContext } from './test-app';
import { signInitData } from './init-data-fixture';
import { FICTIONAL_USER, TEST_BOT_TOKEN } from './test-env';
import { makeFakeTelegram } from './fake-telegram';
import type { LlmProvider, LlmRequest, LlmResponse } from '../src/modules/llm/llm.client';

/**
 * Итерация 47, задача 2: одно право — один разбор.
 *
 * Что было до этой итерации (воспроизведено здесь же на первом прогоне):
 * `single_report` списывался только на `ready`, то есть заказ право **не
 * занимал**. Два одновременных `POST /reports` по одному подарку проходили оба:
 * модель собирала два текста (деньги на LLM — дважды), второй расход ничего не
 * находил (`report_grant_missing`), и текст всё равно отдавался. Один подарок =
 * два бесплатных разбора.
 *
 * Теперь заказ **занимает** право (`grants.report_id`) в той же транзакции, что
 * и строку разбора, а `consumed_at` ставится на `ready`. Провал генерации
 * возвращает право — обещание 1.6.17 «право на разбор, а не на попытку»
 * сохраняется, и это проверяется отдельным блоком ниже.
 */

const BIRTH = {
  birth_date: '1994-05-17',
  birth_time: '14:20',
  time_precision: 'exact',
  birth_place: { name: 'Москва', country: 'RU', lat: 55.7558, lon: 37.6173, tz: 'Europe/Moscow' },
  consent: { accepted: true, version: '2026-11-10' },
};

const USER_ID = 447_200_001;

class ReadyProvider implements LlmProvider {
  readonly name = 'ready-stub';
  calls = 0;

  complete(input: LlmRequest): Promise<LlmResponse> {
    this.calls += 1;
    const prompt = input.messages.map((message) => message.content).join('\n');

    if (prompt.includes('Ответ — строго JSON')) {
      return Promise.resolve(
        this.answer(
          JSON.stringify({
            thesis: 'Ты держишь фокус на главном и не любишь суету.',
            focuses: [
              { topic: 'спокойная сила', factor: 'Солнце в Тельце', angle: 'устойчивость' },
              { topic: 'реакция на спешку', factor: 'Марс в Козероге', angle: 'терпение' },
            ],
            avoid: ['не повторять про силу'],
          }),
        ),
      );
    }

    const sentences = [
      'Ты выбираешь устойчивый темп и редко меняешь его под внешним давлением.',
      'Там, где другие торопятся, ты сначала проверяешь основание и только потом идёшь.',
      'Это выглядит медленным со стороны и оказывается быстрым по результату.',
      'Твоя сила в повторяемости: ты возвращаешься к начатому и доводишь до конца.',
      'Спешка выбивает тебя из ритма сильнее, чем объём работы.',
      'Ты замечаешь детали, которые остальные пропускают, и это экономит тебе месяцы.',
      'Ясность для тебя важнее внешнего одобрения, и это видно по решениям.',
    ];
    return Promise.resolve(this.answer(sentences.join(' ')));
  }

  private answer(content: string): LlmResponse {
    return {
      content,
      model: this.name,
      usage: { promptTokens: 800, completionTokens: 200, totalTokens: 1_000, costRub: 0.3 },
    };
  }
}

class FailingProvider implements LlmProvider {
  readonly name = 'failing-stub';

  complete(_input: LlmRequest): Promise<LlmResponse> {
    void _input;
    return Promise.reject(new Error('provider: соединение закрыто'));
  }
}

let ctx: TestContext;

function initDataFor(id: number = USER_ID): string {
  return signInitData({ botToken: TEST_BOT_TOKEN, user: { ...FICTIONAL_USER, id } });
}

async function buildChart(id: number = USER_ID, birthDate = BIRTH.birth_date): Promise<string> {
  const response = await request(ctx.app.getHttpServer())
    .post('/api/v1/charts')
    .set(INIT_DATA_HEADER, initDataFor(id))
    .send({ ...BIRTH, birth_date: birthDate })
    .expect(201);

  return response.body.chart.chart_id as string;
}

async function userIdOf(id: number = USER_ID): Promise<string> {
  const row = await ctx.db.queryOne<{ id: string }>(
    `SELECT id::text AS id FROM users WHERE telegram_id = $1`,
    [String(id)],
  );

  return row?.id ?? '';
}

/** Подарок: право выдано админом, а не куплено (так выглядят коды и «первые 50»). */
async function giveGrant(userId: string): Promise<string> {
  const row = await ctx.db.queryOne<{ id: string }>(
    `INSERT INTO grants (user_id, kind, source) VALUES ($1, 'single_report', 'admin') RETURNING id::text AS id`,
    [userId],
  );

  return row?.id ?? '';
}

function order(chartId: string, key: string, id: number = USER_ID): request.Test {
  return request(ctx.app.getHttpServer())
    .post('/api/v1/reports')
    .set(INIT_DATA_HEADER, initDataFor(id))
    .set('Idempotency-Key', key)
    .send({ chart_id: chartId, type: 'full' });
}

async function reportsOf(userId: string): Promise<readonly { id: string; status: string; chart_id: string }[]> {
  return ctx.db.query<{ id: string; status: string; chart_id: string }>(
    `SELECT id::text AS id, status::text AS status, chart_id::text AS chart_id
       FROM reports WHERE user_id = $1 AND kind = 'report' ORDER BY created_at`,
    [userId],
  );
}

/**
 * Расход ставится **после** записи `ready` (сначала текст, потом деньги —
 * ошибка расхода не должна превращать готовый разбор в `failed`), поэтому
 * ждать надо именно `consumed_at`, а не статус. Тот же урок, что в
 * `report-single-grant.spec.ts`: `expect(undefined?.consumed_at).not.toBeNull()`
 * однажды «позеленел», не проверив ничего.
 */
async function waitForConsumption(grantId: string): Promise<{ consumed_at: Date | null; report_id: string | null }> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const row = await grantRow(grantId);

    if (row?.consumed_at !== null && row?.consumed_at !== undefined) {
      return row;
    }

    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  throw new Error(`право ${grantId} не израсходовано`);
}

async function waitForSettled(userId: string): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const rows = await reportsOf(userId);
    const busy = rows.some((row) => row.status === 'queued' || row.status === 'planning' || row.status === 'writing');

    if (!busy) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  throw new Error('разборы не дошли до конечного статуса');
}

async function grantRow(grantId: string): Promise<{
  consumed_at: Date | null;
  report_id: string | null;
} | null> {
  return ctx.db.queryOne<{ consumed_at: Date | null; report_id: string | null }>(
    `SELECT consumed_at, report_id::text AS report_id FROM grants WHERE id = $1`,
    [grantId],
  );
}

describe('одно право — один разбор', () => {
  beforeAll(async () => {
    ctx = await createTestContext({
      astro: makeFakeAstro(),
      telegram: makeFakeTelegram(),
      llm: new ReadyProvider(),
      env: { REPORT_BREAKER_ENABLED: '0' },
    });
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  it('два одновременных заказа по разным картам: проходит один, второй — 402, разбор один', async () => {
    const first = await buildChart();
    const second = await buildChart(USER_ID, '1990-01-02');
    const userId = await userIdOf();
    const grantId = await giveGrant(userId);

    // Ровно то, что делает человек с двумя картами: два заказа «одновременно»,
    // по одному подарку. До итерации 47 оба отвечали `202`.
    const [left, right] = await Promise.all([order(first, 'parallel-1'), order(second, 'parallel-2')]);

    const statuses = [left.status, right.status].sort();
    expect(statuses).toEqual([202, 402]);

    const refused = left.status === 402 ? left : right;
    expect(refused.body.code).toBe('PAYMENT_REQUIRED');
    expect(refused.body.details.reason).toBe('report_grant_settled');

    await waitForSettled(userId);

    // Разбор один: вторая генерация не запускалась (иначе это дважды деньги за
    // LLM и два бесплатных текста).
    const reports = await reportsOf(userId);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.status).toBe('ready');

    // Право израсходовано ровно один раз и привязано к тому разбору, за который
    // оно заплачено.
    const grant = await waitForConsumption(grantId);
    expect(grant.consumed_at).not.toBeNull();
    expect(grant.report_id).toBe(reports[0]?.id);

    // Материализованное право (`entitlements`) — тоже одно: иначе PDF и `is_paid`
    // считались бы по двум строкам.
    const entitlements = await ctx.db.query(`SELECT 1 FROM entitlements WHERE user_id = $1 AND kind = 'report'`, [
      userId,
    ]);
    expect(entitlements).toHaveLength(1);
  });

  it('после готового разбора второй бесплатно не открывается: 402 report_grant_settled', async () => {
    const first = await buildChart();
    const second = await buildChart(USER_ID, '1990-01-02');
    const userId = await userIdOf();
    const grantId = await giveGrant(userId);

    const created = await order(first, 'once-1').expect(202);
    await waitForSettled(userId);

    const grant = await waitForConsumption(grantId);
    expect(grant.consumed_at).not.toBeNull();
    expect(grant.report_id).toBe(created.body.report_id as string);

    // Вторая карта: права больше нет, значит и разбора нет.
    const refused = await order(second, 'once-2');
    expect(refused.status).toBe(402);
    // Причина названа: «право потрачено» лечится покупкой, «права не было» —
    // активацией кода, и клиент не должен угадывать по тексту (задача 4).
    expect(refused.body.details.reason).toBe('report_grant_settled');

    const reports = await reportsOf(userId);
    expect(reports).toHaveLength(1);
  });

  it('двойной тап по одной карте не создаёт второй разбор', async () => {
    const chartId = await buildChart();
    const userId = await userIdOf();
    await giveGrant(userId);

    const [left, right] = await Promise.all([order(chartId, 'tap-1'), order(chartId, 'tap-2')]);
    await waitForSettled(userId);

    // Оба ответа — про один и тот же разбор: второй тап не наказывает человека
    // отказом, но и не запускает вторую генерацию.
    const ids = [left, right].map((response) => response.body.report_id as string | undefined);
    const reports = await reportsOf(userId);
    expect(reports).toHaveLength(1);
    expect(ids.filter((id) => id === reports[0]?.id).length).toBeGreaterThanOrEqual(1);
  });

  it('пока текст собирается, право занято, но `/me` про эту карту говорит «доступ есть»', async () => {
    const chartId = await buildChart();
    const userId = await userIdOf();
    const grantId = await giveGrant(userId);

    await order(chartId, 'inflight-1').expect(202);

    // Заявка стоит сразу после ответа `202` — если повезло поймать состояние до
    // `ready`. Гонка с фоновым раннером не мешает проверке: обе ветки
    // (`report_id` заполнен или уже `consumed_at`) дают `available: true`.
    const me = await request(ctx.app.getHttpServer())
      .get(`/api/v1/me?chart_id=${chartId}`)
      .set(INIT_DATA_HEADER, initDataFor())
      .expect(200);

    expect(me.body.report_access.available).toBe(true);
    // Источник — подарок: `purchased` означал бы, что человек заплатил.
    expect(me.body.report_access.source).toBe('single_report');
    expect(me.body.report_access.chart_id).toBe(chartId);

    await waitForSettled(userId);
    const grant = await waitForConsumption(grantId);
    expect(grant.consumed_at).not.toBeNull();
  });
});

describe('провал генерации возвращает право', () => {
  let failing: TestContext;

  beforeAll(async () => {
    failing = await createTestContext({
      astro: makeFakeAstro(),
      telegram: makeFakeTelegram(),
      llm: new FailingProvider(),
      env: { REPORT_BREAKER_ENABLED: '0' },
    });
  });

  afterAll(async () => {
    await failing.close();
  });

  beforeEach(async () => {
    await truncateAll(failing.db);
  });

  it('занятое право освобождается: `report_id` и `consumed_at` снова NULL', async () => {
    const previous = ctx;
    ctx = failing;

    try {
      const chartId = await buildChart();
      const userId = await userIdOf();
      const grantId = await giveGrant(userId);

      await order(chartId, 'fail-1').expect(202);
      await waitForSettled(userId);

      const reports = await reportsOf(userId);
      expect(reports[0]?.status).toBe('failed');

      // 1.6.17 в силе: «право на разбор, а не на попытку». Заявка снята,
      // расход не поставлен — подарок вернулся человеку.
      const grant = await grantRow(grantId);
      expect(grant?.report_id).toBeNull();
      expect(grant?.consumed_at).toBeNull();

      // И права в `entitlements` нет: доступ не выдавался.
      const entitlements = await failing.db.query(
        `SELECT 1 FROM entitlements WHERE user_id = $1 AND kind = 'report'`,
        [userId],
      );
      expect(entitlements).toHaveLength(0);

      // Повторный заказ право найдёт снова.
      const again = await order(chartId, 'fail-2');
      expect(again.status).toBe(202);
    } finally {
      ctx = previous;
    }
  });
});
