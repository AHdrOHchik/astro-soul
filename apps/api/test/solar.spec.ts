import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { INIT_DATA_HEADER } from '../src/modules/auth/init-data';
import { AccessCodesService } from '../src/modules/grants/access-codes.service';
import { JsonLogger } from '../src/common/logger';
import { ReportsRepository } from '../src/modules/reports/reports.repository';
import { createTestContext, truncateAll, type TestContext } from './test-app';
import { signInitData } from './init-data-fixture';
import { FICTIONAL_USER, TEST_BOT_TOKEN } from './test-env';
import { makeFakeAstro } from './fake-astro';
import { makeFakeTelegram } from './fake-telegram';
import { solarForbiddenStub, solarStub } from './fixtures/solar-sections';
import {
  SOLAR_SECTIONS,
  validateSolarSection,
  type SolarSectionKey,
} from '../src/modules/solar/solar-validators';
import { SOLAR_UNKNOWN_TIME_CAVEAT } from '../src/modules/solar/solar-facts';
import type { LlmProvider, LlmRequest, LlmResponse } from '../src/modules/llm/llm.client';
import { costRubOf } from '../src/config/llm-models';
import { PROMPT_VERSION } from '../src/modules/reports/prompts';
import { STRUCTURE_VERSION } from '../src/modules/reports/validators';

/**
 * Карта года (соляр) на настоящем Postgres — итерация 48.
 *
 * Проверяется то, что нельзя проверить на движке: заказ, право, повтор,
 * идемпотентность и провал. Астрономия (момент возврата, допуск 0.0001°)
 * проверена в `packages/astro/tests/test_solar.py`: здесь числа приходят из
 * фикстуры настоящего движка, и второй их реализации в тестах нет.
 */

const BIRTH = {
  birth_date: '1994-05-17',
  birth_time: '14:20',
  time_precision: 'exact',
  birth_place: { name: 'Москва', country: 'RU', lat: 55.7558, lon: 37.6173, tz: 'Europe/Moscow' },
  consent: { accepted: true, version: '2026-11-10' },
};

const BIRTH_UNKNOWN_TIME = {
  ...BIRTH,
  birth_time: null,
  time_precision: 'unknown',
};

const USER_ID = 448_200_001;
const OTHER_USER = 448_200_002;

/** Какой главе принадлежит промпт: по уникальной фразе из правил главы. */
function sectionOfPrompt(prompt: string): SolarSectionKey {
  if (prompt.includes('про что этот год')) {
    return 'year_core';
  }
  if (prompt.includes('где в этом году прибавится')) {
    return 'year_work';
  }
  if (prompt.includes('с кем в этом году')) {
    return 'year_relations';
  }
  if (prompt.includes('на что уходит сила')) {
    return 'year_energy';
  }
  return 'year_summary';
}

let forbidden = false;

class SolarLlm implements LlmProvider {
  readonly name = 'solar-stub';
  readonly usage = { promptTokens: 700, completionTokens: 400 };

  complete(input: LlmRequest): Promise<LlmResponse> {
    const prompt = input.messages.map((message) => message.content).join('\n');
    const key = sectionOfPrompt(prompt);

    return Promise.resolve({
      content: forbidden ? solarForbiddenStub(key) : solarStub(key),
      model: this.name,
      usage: {
        ...this.usage,
        totalTokens: this.usage.promptTokens + this.usage.completionTokens,
        costRub: costRubOf(this.usage, 0.5),
      },
    });
  }
}

let ctx: TestContext;
let codes: AccessCodesService;

function initDataFor(id: number = USER_ID): string {
  return signInitData({ botToken: TEST_BOT_TOKEN, user: { ...FICTIONAL_USER, id } });
}

async function buildChart(
  body: Record<string, unknown> = BIRTH,
  id: number = USER_ID,
): Promise<string> {
  const response = await request(ctx.app.getHttpServer())
    .post('/api/v1/charts')
    .set(INIT_DATA_HEADER, initDataFor(id))
    .send(body)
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

/** Подарок: право выдано админом, а не куплено — как у кодов и «первых 50». */
async function giveGrant(id: number = USER_ID): Promise<string> {
  const userId = await userIdOf(id);
  const row = await ctx.db.queryOne<{ id: string }>(
    `INSERT INTO grants (user_id, kind, source) VALUES ($1, 'single_report', 'admin') RETURNING id::text AS id`,
    [userId],
  );

  return row?.id ?? '';
}

function orderSolar(
  chartId: unknown,
  key = 'solar-key-1',
  id: number = USER_ID,
): request.Test {
  return request(ctx.app.getHttpServer())
    .post('/api/v1/solar')
    .set(INIT_DATA_HEADER, initDataFor(id))
    .set('Idempotency-Key', key)
    .send(chartId === undefined ? {} : { chart_id: chartId });
}

/**
 * Заказ с произвольным (в том числе отсутствующим) `Idempotency-Key`.
 *
 * `orderSolar` всегда ставит заголовок — он проверяет успешные сценарии. Здесь
 * нужны именно отказы по ключу, поэтому заголовок управляемый: `null` —
 * не отправлять вовсе.
 */
function orderSolarWithKey(chartId: string, key: string | null): request.Test {
  const test = request(ctx.app.getHttpServer())
    .post('/api/v1/solar')
    .set(INIT_DATA_HEADER, initDataFor())
    .send({ chart_id: chartId });

  return key === null ? test : test.set('Idempotency-Key', key);
}

function readSolar(solarId: string, id: number = USER_ID): request.Test {
  return request(ctx.app.getHttpServer())
    .get(`/api/v1/solar/${solarId}`)
    .set(INIT_DATA_HEADER, initDataFor(id));
}

interface SolarBody {
  readonly solar_id: string;
  readonly report_id: string;
  readonly status: string;
  readonly sections: readonly { readonly key: string; readonly body_md: string }[];
  readonly houses_reliable: boolean;
  readonly caveats: readonly string[];
  readonly is_paid: boolean;
  readonly solar_year_start: string;
  readonly solar_year_end: string;
  /** Местное время возврата по поясу карты (строка для экрана). */
  readonly return_local: string | null;
}

/** Ждём готовности по `GET`, а не по БД: проверяем маршрут, а не строку. */
async function waitForSolar(solarId: string): Promise<SolarBody> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const response = await readSolar(solarId).expect(200);
    const body = response.body as SolarBody;

    if (body.status !== 'pending') {
      return body;
    }

    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  throw new Error(`карта года ${solarId} не собралась`);
}

async function grantRow(grantId: string): Promise<{ consumed_at: Date | null; report_id: string | null }> {
  const row = await ctx.db.queryOne<{ consumed_at: Date | null; report_id: string | null }>(
    `SELECT consumed_at, report_id::text AS report_id FROM grants WHERE id = $1`,
    [grantId],
  );

  return { consumed_at: row?.consumed_at ?? null, report_id: row?.report_id ?? null };
}

beforeAll(async () => {
  ctx = await createTestContext({
    astro: makeFakeAstro(),
    telegram: makeFakeTelegram(),
    llm: new SolarLlm(),
  });
  codes = ctx.app.get(AccessCodesService);
});

afterAll(async () => {
  await ctx.close();
});

beforeEach(async () => {
  forbidden = false;
  await truncateAll(ctx.db);
});

describe('фикстура и валидаторы', () => {
  it('подставные главы проходят собственные валидаторы — иначе тест проверял бы не то', () => {
    for (const key of SOLAR_SECTIONS) {
      const body = solarStub(key);
      const check = validateSolarSection(key, body, { housesReliable: true });

      expect(check.failures, `${key}: ${JSON.stringify(check.failures)}`).toEqual([]);
      expect(check.verdict).toBe('ok');
    }
  });

  it('обещание события в тексте валит главу', () => {
    const check = validateSolarSection('year_core', solarForbiddenStub('year_core'), {
      housesReliable: true,
    });

    expect(check.failures.map((failure) => failure.rule)).toContain('promised_event');
  });

  it('числовой дом при неизвестном времени рождения — провал', () => {
    // Дом — числом, внутри существущего абзаца: правила абзацев и
    // предложений тут не при чём, проверяется именно `house_claim`.
    const withHouse = solarStub('year_core').replace(
      'Солнце соляра вышло на первый план и делает год собраннее, чем предыдущий, — но требует выбора.',
      'Солнце соляра стоит в 10-м доме, и это про видимость и про чужие ожидания.',
    );

    expect(
      validateSolarSection('year_core', withHouse, { housesReliable: false }).failures.map(
        (failure) => failure.rule,
      ),
    ).toContain('house_claim');
    expect(
      validateSolarSection('year_core', withHouse, { housesReliable: true }).failures,
    ).toEqual([]);
  });
});

describe('заказ года', () => {
  it('без права — 402 report_not_paid и ни одной строки года', async () => {
    const chartId = await buildChart();

    const response = await orderSolar(chartId).expect(402);

    expect(response.body.details?.reason).toBe('report_not_paid');
    const rows = await ctx.db.query<{ count: string }>(`SELECT count(*)::text AS count FROM solar_returns`);
    expect(rows[0]?.count).toBe('0');
  });

  it('с правом — 202, пять глав, право израсходовано ровно один раз', async () => {
    const chartId = await buildChart();
    const grantId = await giveGrant();

    const accepted = await orderSolar(chartId).expect(202);
    const body = await waitForSolar(accepted.body.solar_id as string);

    expect(body.status).toBe('ready');
    expect(body.is_paid).toBe(true);
    expect(body.sections.map((section) => section.key)).toEqual([...SOLAR_SECTIONS]);
    // Обещанных событий нет — иначе валидатор не пропустил бы текст.
    expect(body.sections.every((section) => section.body_md.length > 0)).toBe(true);

    const grant = await grantRow(grantId);
    expect(grant.report_id).toBe(body.report_id);
    expect(grant.consumed_at).not.toBeNull();
  });

  it('повтор того же года другим ключом — 422 solar_already_exists, второго текста нет', async () => {
    const chartId = await buildChart();
    await giveGrant();
    const accepted = await orderSolar(chartId, 'solar-key-1').expect(202);
    await waitForSolar(accepted.body.solar_id as string);

    const repeat = await orderSolar(chartId, 'solar-key-2').expect(422);

    expect(repeat.body.details?.reason).toBe('solar_already_exists');
    expect(repeat.body.details?.report_id).toBe(accepted.body.report_id);

    const reports = await ctx.db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM reports WHERE kind = 'solar'`,
    );
    expect(reports[0]?.count).toBe('1');
  });

  it('тот же Idempotency-Key возвращает тот же заказ', async () => {
    const chartId = await buildChart();
    await giveGrant();

    const first = await orderSolar(chartId, 'same-key').expect(202);
    const second = await orderSolar(chartId, 'same-key').expect(202);

    expect(second.body.report_id).toBe(first.body.report_id);
  });

  it('без chart_id — 422 chart_required, на чужую карту — 422 chart_not_found', async () => {
    const missing = await orderSolar(undefined).expect(422);
    expect(missing.body.details?.reason).toBe('chart_required');

    const chartId = await buildChart();
    // Второй человек существует в базе (своя карта) — иначе «чужая карта»
    // проверялась бы на пользователе, которого нет.
    await buildChart(BIRTH, OTHER_USER);
    await giveGrant(OTHER_USER);

    const foreign = await orderSolar(chartId, 'foreign-key', OTHER_USER).expect(422);
    expect(foreign.body.details?.reason).toBe('chart_not_found');
  });

  it('два одновременных заказа в одном году — один год, второй получает 422', async () => {
    // Право «всё включено», а не подарок: подарок закрыл бы гонку занятием
    // права, и тогда проверялся бы не индекс `reports_solar_year_uniq`.
    const code = await codes.create({ kind: 'all_access', days: 7, maxActivations: 3 });
    await request(ctx.app.getHttpServer())
      .post('/api/v1/charts')
      .set(INIT_DATA_HEADER, initDataFor(USER_ID))
      .send(BIRTH)
      .expect(201);
    await request(ctx.app.getHttpServer())
      .post('/api/v1/me/activate-code')
      .set(INIT_DATA_HEADER, initDataFor(USER_ID))
      .send({ code: code.code })
      .expect(200);
    const chart = await ctx.db.queryOne<{ id: string }>(
      `SELECT id::text AS id FROM charts WHERE user_id = (SELECT id FROM users WHERE telegram_id = $1)`,
      [String(USER_ID)],
    );

    const [first, second] = await Promise.all([
      orderSolar(chart?.id, 'race-key-1'),
      orderSolar(chart?.id, 'race-key-2'),
    ]);

    expect([first.status, second.status].sort()).toEqual([202, 422]);
    const rejected = first.status === 422 ? first : second;
    expect(rejected.body.details?.reason).toBe('solar_already_exists');

    const reports = await ctx.db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM reports WHERE kind = 'solar'`,
    );
    expect(reports[0]?.count).toBe('1');
  });

  it('чужой год не читается: 404 solar_not_found', async () => {
    const chartId = await buildChart();
    await giveGrant();
    const accepted = await orderSolar(chartId).expect(202);

    await readSolar(accepted.body.solar_id as string, OTHER_USER).expect(404);
  });

  it('solar_id — это соляр, а не заказ: по report_id маршрут не открывается', async () => {
    const chartId = await buildChart();
    await giveGrant();
    const accepted = await orderSolar(chartId).expect(202);

    // Один солярный год — один соляр, но заказов на него могло быть
    // несколько (провал и бесплатная пересборка). Поэтому в пути стоит
    // `solar_returns.id`, а не `reports.id`: иначе после пересборки старая
    // ссылка вела бы на провалившийся заказ.
    expect(accepted.body.solar_id).not.toBe(accepted.body.report_id);

    const byReport = await readSolar(accepted.body.report_id as string);
    expect(byReport.status).toBe(404);
    expect(byReport.body.details?.reason).toBe('solar_not_found');

    const bySolar = await readSolar(accepted.body.solar_id as string).expect(200);
    expect(bySolar.body.solar_id).toBe(accepted.body.solar_id);
    expect(bySolar.body.report_id).toBe(accepted.body.report_id);
  });
});

describe('соляр как расчёт', () => {
  it('одна строка на карту и год, долготы сходятся с натальной картой', async () => {
    const chartId = await buildChart();
    await giveGrant();
    const accepted = await orderSolar(chartId).expect(202);
    const body = await waitForSolar(accepted.body.solar_id as string);

    const rows = await ctx.db.query<{
      natal_sun_longitude: string;
      return_sun_longitude: string;
      solar_year_start: Date;
      solar_year_end: Date;
      houses_reliable: boolean;
      place_label: string;
    }>(
      `SELECT natal_sun_longitude::text AS natal_sun_longitude,
              return_sun_longitude::text AS return_sun_longitude,
              solar_year_start, solar_year_end, houses_reliable, place_label
         FROM solar_returns`,
    );

    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    // Натальная долгота — из сохранённой карты, а не пересчитанная заново.
    const natal = await ctx.db.queryOne<{ sun: number }>(
      `SELECT (data::jsonb #>> '{internal,planets,0,longitude}')::float8 AS sun FROM charts WHERE id = $1`,
      [chartId],
    );
    expect(Number(row.natal_sun_longitude)).toBeCloseTo(Number(natal?.sun), 4);
    expect(Number(row.return_sun_longitude)).toBeCloseTo(Number(row.natal_sun_longitude), 3);
    expect(row.solar_year_end.getTime()).toBeGreaterThan(row.solar_year_start.getTime());
    expect(row.houses_reliable).toBe(true);
    expect(row.place_label).toBe('Москва, RU');

    expect(body.solar_year_start).not.toBe('');
  });

  it('время рождения неизвестно — дома помечены ненадёжными, оговорка в итоге и в ответе', async () => {
    const chartId = await buildChart(BIRTH_UNKNOWN_TIME);
    await giveGrant();

    const accepted = await orderSolar(chartId).expect(202);
    const body = await waitForSolar(accepted.body.solar_id as string);

    expect(body.status).toBe('ready');
    expect(body.houses_reliable).toBe(false);
    expect(body.caveats).toContain(SOLAR_UNKNOWN_TIME_CAVEAT);

    const summary = body.sections.find((section) => section.key === 'year_summary');
    // Оговорку пишет сервис, а не модель: она обязана быть в тексте всегда.
    expect(summary?.body_md).toContain(SOLAR_UNKNOWN_TIME_CAVEAT);
  });
});

describe('провал генерации', () => {
  it('`failed` в GET, право вернулось, повтор собирает год бесплатно', async () => {
    const chartId = await buildChart();
    const grantId = await giveGrant();

    forbidden = true;
    const accepted = await orderSolar(chartId, 'fail-key').expect(202);
    const failed = await waitForSolar(accepted.body.solar_id as string);

    expect(failed.status).toBe('failed');
    // `failed` — это 200 с машинным статусом, а не ошибка запроса.
    const grant = await grantRow(grantId);
    expect(grant.consumed_at).toBeNull();
    expect(grant.report_id).toBeNull();

    // Повтор после провала — не «уже есть»: год пересобирается, право то же.
    forbidden = false;
    const retry = await orderSolar(chartId, 'fail-key-2').expect(202);
    const ready = await waitForSolar(retry.body.solar_id as string);

    expect(ready.status).toBe('ready');
    expect(ready.is_paid).toBe(true);
    expect((await grantRow(grantId)).consumed_at).not.toBeNull();

    const rows = await ctx.db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM solar_returns`,
    );
    // Повтор не создал второй год: тот же солярный год — одна строка.
    expect(rows[0]?.count).toBe('1');
  });
});

describe('Idempotency-Key заказа года (итерация 50)', () => {
  /**
   * Пять случаев, каждый из которых до правки был дырой:
   *   • без заголовка маршрут отвечал `422` без причины — клиент не отличал
   *     «нет ключа» от «нет карты»;
   *   • пустая строка и строка из пробелов — тот же «нет ключа», но приходили
   *     от старых сборок клиента;
   *   • ключ длиннее 64 и ключ из одного символа проходили бы как валидные:
   *     `a` — это не ключ, а обрезанный заголовок или самодельный счётчик,
   *     который повторится у другого заказа и превратит его в «повтор первого».
   *
   * Ни один из отказов не должен создавать заказ или строку года: `422`
   * приходит до постановки в очередь.
   */
  const cases: readonly { readonly name: string; readonly key: string | null }[] = [
    { name: 'без заголовка', key: null },
    { name: 'пустая строка', key: '' },
    { name: 'строка из пробелов', key: '   ' },
    { name: 'длиннее 64 символов', key: 'k'.repeat(65) },
    { name: 'из одного символа', key: 'a' },
  ];

  for (const testCase of cases) {
    it(`${testCase.name} → 422 solar_request_invalid, заказа нет`, async () => {
      const chartId = await buildChart();
      await giveGrant();

      const response = await orderSolarWithKey(chartId, testCase.key).expect(422);

      expect(response.body.code).toBe('VALIDATION_FAILED');
      expect(response.body.details?.reason).toBe('solar_request_invalid');
      // Поле названо так же, как в остальных 422 маршрута: клиент подсвечивает
      // именно его, а не «что-то не то».
      expect(response.body.details?.field_errors?.[0]?.field).toBe('Idempotency-Key');

      const reports = await ctx.db.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM reports WHERE kind = 'solar'`,
      );
      expect(reports[0]?.count).toBe('0');

      const solar = await ctx.db.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM solar_returns`,
      );
      expect(solar[0]?.count).toBe('0');
    });
  }

  it('два символа — уже ключ: заказ проходит', async () => {
    const chartId = await buildChart();
    await giveGrant();

    // Граница снизу проверяется явно: без неё «от 2» можно случайно сделать
    // «от 3» и сломать чужие ключи вида `ab`.
    const accepted = await orderSolarWithKey(chartId, 'ab').expect(202);
    const body = await waitForSolar(accepted.body.solar_id as string);

    expect(body.status).toBe('ready');
  });
});

describe('упавший год и повторный заказ (п. 4 итерации 50)', () => {
  it('`solar_already_exists` несёт оба id, и год открывается по `solar_id`', async () => {
    const chartId = await buildChart();
    await giveGrant();
    const accepted = await orderSolar(chartId, 'both-ids-1').expect(202);
    await waitForSolar(accepted.body.solar_id as string);

    // Другой ключ — значит, запрос не «повтор», а новый заказ на тот же год.
    const repeat = await orderSolar(chartId, 'both-ids-2').expect(422);

    expect(repeat.body.details?.reason).toBe('solar_already_exists');
    // Оба идентификатора рядом: по `report_id` год не открывается (`404`), и
    // клиенту не из чего собрать ссылку. Выбранное решение — аддитивное поле
    // `solar_id` (контракт 1.7.1), а не приём `report_id` в `GET /solar/{id}`:
    // маршрут остаётся про соляр, и после пересборки старая ссылка не ведёт на
    // провалившийся заказ.
    expect(repeat.body.details?.report_id).toBe(accepted.body.report_id);
    expect(repeat.body.details?.solar_id).toBe(accepted.body.solar_id);

    const bySolar = await readSolar(repeat.body.details.solar_id as string).expect(200);
    expect(bySolar.body.solar_id).toBe(accepted.body.solar_id);
  });

  it('упавший год не тратит право дважды: одно право — один готовый год', async () => {
    const chartId = await buildChart();
    const grantId = await giveGrant();

    forbidden = true;
    const failedOrder = await orderSolar(chartId, 'double-spend-1').expect(202);
    expect((await waitForSolar(failedOrder.body.solar_id as string)).status).toBe('failed');

    forbidden = false;
    const retry = await orderSolar(chartId, 'double-spend-2').expect(202);
    expect((await waitForSolar(retry.body.solar_id as string)).status).toBe('ready');

    // Одно право: занято и погашено одним и тем же разбором. Второго права не
    // появилось, и «бесплатная пересборка» не выдала лишнего.
    const grants = await ctx.db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM grants WHERE user_id = (SELECT id FROM users WHERE telegram_id = $1)`,
      [String(USER_ID)],
    );
    expect(grants[0]?.count).toBe('1');

    const grant = await ctx.db.queryOne<{ consumed_at: Date | null; report_id: string | null }>(
      `SELECT consumed_at, report_id::text AS report_id FROM grants WHERE id = $1`,
      [grantId],
    );
    expect(grant?.report_id).toBe(retry.body.report_id);
    expect(grant?.consumed_at).not.toBeNull();
  });
});

describe('два готовых года на одну карту (миграция 0043)', () => {
  it('второй готовый год не падает на индексе, а «один разбор на карту» остаётся', async () => {
    const chartId = await buildChart();
    await giveGrant();
    const accepted = await orderSolar(chartId, 'year-two-1').expect(202);
    const first = await waitForSolar(accepted.body.solar_id as string);
    expect(first.status).toBe('ready');

    // Следующий год появляется через год — в тесте это одна вставка: копия
    // строки `solar_returns` со сдвигом даты и разбор на неё. Ровно это делает
    // код, когда человек заказывает год повторно через год.
    const nextYear = await ctx.db.queryOne<{ id: string }>(
      `INSERT INTO solar_returns
         (chart_id, user_id, solar_year_start, solar_year_end, natal_sun_longitude,
          return_sun_longitude, place_label, houses_reliable, tz, engine_version, chart_data, lat, lon)
       SELECT chart_id, user_id, solar_year_start + interval '1 year',
              solar_year_end + interval '1 year', natal_sun_longitude,
              return_sun_longitude, place_label, houses_reliable, tz, engine_version, chart_data, lat, lon
         FROM solar_returns
        WHERE id = $1
       RETURNING id::text AS id`,
      [first.solar_id],
    );

    const secondReport = await ctx.db.queryOne<{ id: string }>(
      `INSERT INTO reports
         (chart_id, user_id, kind, status, solar_return_id, prompt_version, report_structure_version)
       SELECT chart_id, user_id, 'solar', 'ready', $2, prompt_version, report_structure_version
         FROM reports
        WHERE id = $1
       RETURNING id::text AS id`,
      [first.report_id, nextYear?.id],
    );

    expect(secondReport?.id).toBeTruthy();

    const readySolar = await ctx.db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM reports WHERE chart_id = $1 AND kind = 'solar' AND status = 'ready'`,
      [chartId],
    );
    expect(readySolar[0]?.count).toBe('2');

    // Сужая индекс, важно не потерять исходное правило: два готовых **разбора**
    // на одну карту по-прежнему запрещены.
    const second = await ctx.db.queryOne<{ id: string }>(
      `INSERT INTO reports (chart_id, user_id, kind, status, prompt_version, report_structure_version)
       VALUES ($1, (SELECT id FROM users WHERE telegram_id = $2), 'report', 'ready', $3, $4)
       RETURNING id::text AS id`,
      [chartId, String(USER_ID), PROMPT_VERSION, STRUCTURE_VERSION],
    );
    expect(second?.id).toBeTruthy();

    const duplicate = await ctx.db
      .query(
        `INSERT INTO reports (chart_id, user_id, kind, status, prompt_version, report_structure_version)
         VALUES ($1, (SELECT id FROM users WHERE telegram_id = $2), 'report', 'ready', $3, $4)`,
        [chartId, String(USER_ID), PROMPT_VERSION, STRUCTURE_VERSION],
      )
      .then(() => null)
      .catch((error: unknown) => error);

    expect(duplicate).not.toBeNull();
    expect(String((duplicate as Error).message)).toContain('reports_one_ready_per_chart_kind');
  });
});

describe('стоимость года — из того же счётчика, что разбор (п. 7)', () => {
  it('`solar_ready` пишет токены, а `reports` — тот же месячный счётчик', async () => {
    const chartId = await buildChart();
    await giveGrant();

    const captured: { message: string; fields: Record<string, unknown> }[] = [];
    const spy = vi
      .spyOn(JsonLogger.prototype, 'info')
      .mockImplementation(function (
        this: JsonLogger,
        message: string,
        fields?: Record<string, unknown>,
      ) {
        captured.push({ message, fields: fields ?? {} });
      });

    try {
      const accepted = await orderSolar(chartId, 'tokens-1').expect(202);
      const body = await waitForSolar(accepted.body.solar_id as string);
      expect(body.status).toBe('ready');
    } finally {
      spy.mockRestore();
    }

    const ready = captured.find((entry) => entry.message === 'solar_ready');
    expect(ready).toBeDefined();
    // Год — это несколько вызовов модели (по главе), поэтому токены суммируются
    // по всем: 5 глав × 700/400 в фикстуре.
    expect(ready?.fields['tokens_in']).toBe(5 * 700);
    expect(ready?.fields['tokens_out']).toBe(5 * 400);
    expect(Number(ready?.fields['cost_rub'])).toBeGreaterThan(0);

    // Тот же счётчик, что у разбора: колонки `reports`, а не отдельная таблица
    // расходов года. Отдельного потолка для года не вводится.
    const row = await ctx.db.queryOne<{ tokens_in: string; tokens_out: string; cost: string }>(
      `SELECT llm_tokens_in::text AS tokens_in, llm_tokens_out::text AS tokens_out,
              llm_cost_rub::text AS cost
         FROM reports
        WHERE kind = 'solar' AND status = 'ready'`,
    );
    expect(Number(row?.tokens_in)).toBe(5 * 700);
    expect(Number(row?.tokens_out)).toBe(5 * 400);
    expect(Number(row?.cost)).toBeGreaterThan(0);

    const monthCost = await ctx.app.get(ReportsRepository).monthCostRub();
    expect(monthCost).toBeGreaterThanOrEqual(Number(row?.cost));
  });
});

describe('местное время возврата не зависит от пояса устройства (п. 8)', () => {
  it('`return_local` считается по поясу карты, а заголовки устройства его не меняют', async () => {
    const chartId = await buildChart();
    await giveGrant();
    const accepted = await orderSolar(chartId, 'tz-1').expect(202);
    const body = await waitForSolar(accepted.body.solar_id as string);

    expect(body.status).toBe('ready');
    expect(body.return_local).not.toBeNull();
    // Пояс устройства приходит (если приходит) заголовком; сервер обязан его
    // игнорировать — иначе у человека в Токио и в Москве был бы разный момент
    // возврата для одной и той же карты.
    const other = await request(ctx.app.getHttpServer())
      .get(`/api/v1/solar/${body.solar_id}`)
      .set(INIT_DATA_HEADER, initDataFor())
      .set('X-Timezone', 'Asia/Tokyo')
      .set('X-Timezone-Offset', '540')
      .expect(200);

    expect(other.body.return_local).toBe(body.return_local);
    expect(other.body.solar_year_start).toBe(body.solar_year_start);

    // И это именно местное время карты, а не сервера: та же строка, собранная
    // по `Europe/Moscow`, совпадает, а по `UTC` (пояс машины, где идут тесты) —
    // нет. Если бы сервис форматировал дату поясом процесса, вторая проверка
    // упала бы на машине в UTC.
    const yearStart = new Date(body.solar_year_start);
    const options: Intl.DateTimeFormatOptions = { timeStyle: 'short', dateStyle: 'long' };
    expect(body.return_local).toBe(yearStart.toLocaleString('ru-RU', { ...options, timeZone: 'Europe/Moscow' }));
    expect(body.return_local).not.toBe(yearStart.toLocaleString('ru-RU', { ...options, timeZone: 'UTC' }));
  });
});
