import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { INIT_DATA_HEADER } from '../src/modules/auth/init-data';
import { PROMPT_VERSION } from '../src/modules/reports/prompts';
import { STRUCTURE_VERSION } from '../src/modules/reports/validators';
import { collect, formatReport, parseArgs } from '../scripts/grants-diagnose';
import { createTestContext, truncateAll, type TestContext } from './test-app';
import { signInitData } from './init-data-fixture';
import { FICTIONAL_USER, TEST_BOT_TOKEN } from './test-env';
import { makeFakeAstro } from './fake-astro';
import { makeFakeTelegram } from './fake-telegram';

/**
 * `grants:diagnose` — вопрос «на каких данных стоят права, которые никто не
 * может использовать» (итерация 50).
 *
 * Скрипт **только читает**. Тест проверяет три вещи:
 *   1. цифры считаются по живым строкам (погашено до 0041, занято мёртвым
 *      заказом, занято молчащим заказом);
 *   2. прогон ничего не меняет — ни `grants`, ни `reports`;
 *   3. вывод читается человеком: каждой группе — своя строка с числом.
 */

const USER_ID = 448_600_001;

const BIRTH = {
  birth_date: '1992-08-03',
  birth_time: '07:40',
  time_precision: 'exact',
  birth_place: { name: 'Москва', country: 'RU', lat: 55.7558, lon: 37.6173, tz: 'Europe/Moscow' },
  consent: { accepted: true, version: '2026-11-10' },
};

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

async function buildChart(): Promise<string> {
  const response = await request(ctx.app.getHttpServer())
    .post('/api/v1/charts')
    .set(INIT_DATA_HEADER, initDataFor())
    .send(BIRTH)
    .expect(201);

  return response.body.chart.chart_id as string;
}

async function seedReport(
  chartId: string,
  userId: string,
  status: string,
  ageMinutes = 0,
): Promise<string> {
  const row = await ctx.db.queryOne<{ id: string }>(
    `INSERT INTO reports
       (chart_id, user_id, kind, status, prompt_version, report_structure_version, updated_at)
     VALUES ($1, $2, 'report', $3::report_status, $4, $5, now() - make_interval(mins => $6))
     RETURNING id::text AS id`,
    [chartId, userId, status, PROMPT_VERSION, STRUCTURE_VERSION, ageMinutes],
  );

  return row?.id ?? '';
}

async function snapshot(): Promise<string> {
  const grants = await ctx.db.query<Record<string, unknown>>(
    `SELECT id, user_id, report_id, consumed_at, revoked_at FROM grants ORDER BY id`,
  );
  const reports = await ctx.db.query<Record<string, unknown>>(
    `SELECT id, status, error_code, updated_at FROM reports ORDER BY id`,
  );

  return JSON.stringify({ grants, reports });
}

beforeAll(async () => {
  ctx = await createTestContext({ astro: makeFakeAstro(), telegram: makeFakeTelegram() });
});

afterAll(async () => {
  await ctx.close();
});

beforeEach(async () => {
  await truncateAll(ctx.db);
});

describe('grants:diagnose — аргументы', () => {
  it('`--json` включает машиночитаемый вывод, мусор — ошибка', () => {
    expect(parseArgs(['--json'])).toEqual({ json: true });
    expect(parseArgs([])).toEqual({ json: false });
    expect(() => parseArgs(['--fix'])).toThrow(/--fix/);
  });
});

describe('grants:diagnose — что считает', () => {
  it('три группы прав считаются по живым строкам и данные не меняются', async () => {
    const chartId = await buildChart();
    const userId = await userIdOf();

    // 1. Погашено до 0041: `consumed_at` есть, ссылки на разбор нет.
    await ctx.db.query(
      `INSERT INTO grants (user_id, kind, source, consumed_at)
       VALUES ($1, 'single_report', 'admin', now() - interval '200 days')`,
      [userId],
    );

    // 2. Право занято заказом, который уже мёртв: провал не вернул его.
    const failed = await seedReport(chartId, userId, 'failed', 120);
    await ctx.db.query(
      `INSERT INTO grants (user_id, kind, source, report_id) VALUES ($1, 'single_report', 'partner', $2)`,
      [userId, failed],
    );

    // 3. Право занято заказом, который молчит дольше порога реапера.
    const stale = await seedReport(chartId, userId, 'writing', 120);
    await ctx.db.query(
      `INSERT INTO grants (user_id, kind, source, report_id) VALUES ($1, 'single_report', 'admin', $2)`,
      [userId, stale],
    );

    // 4. Свободное право — в группу «не используется» не попадает.
    await ctx.db.query(`INSERT INTO grants (user_id, kind, source) VALUES ($1, 'single_report', 'admin')`, [
      userId,
    ]);

    const before = await snapshot();
    const report = await collect({ db: ctx.db, staleMinutes: 30 });
    const after = await snapshot();

    // Главное обещание скрипта: он читает. Ни одна строка не изменилась.
    expect(after).toBe(before);

    expect(report.settled_without_report.total).toBe(1);
    expect(report.settled_without_report.users).toBe(1);
    expect(report.settled_without_report.top[0]).toMatchObject({ user_id: userId, grants: 1 });

    expect(report.claimed_by_dead_report.total).toBe(1);
    expect(report.claimed_by_dead_report.by_status).toEqual([{ status: 'failed', total: 1 }]);

    expect(report.claimed_by_stale_report.total).toBe(1);
    expect(report.claimed_by_stale_report.threshold_minutes).toBe(30);

    // Состояния по видам: одно свободное, одно погашенное, два занятых.
    expect(report.states).toEqual([
      { kind: 'single_report', state: 'claimed', total: 2 },
      { kind: 'single_report', state: 'consumed', total: 1 },
      { kind: 'single_report', state: 'free', total: 1 },
    ]);
  });

  it('на пустой базе отвечает нулями, а не падает', async () => {
    const report = await collect({ db: ctx.db, staleMinutes: 30 });

    expect(report.states).toEqual([]);
    expect(report.settled_without_report.total).toBe(0);
    expect(report.claimed_by_dead_report.total).toBe(0);
    expect(report.claimed_by_stale_report.total).toBe(0);
    expect(formatReport(report)).toContain('таких строк нет — доразмечать нечего');
  });

  it('порог реапера берётся из контекста, а не из константы', async () => {
    const chartId = await buildChart();
    const userId = await userIdOf();
    const order = await seedReport(chartId, userId, 'writing', 20);
    await ctx.db.query(
      `INSERT INTO grants (user_id, kind, source, report_id) VALUES ($1, 'single_report', 'admin', $2)`,
      [userId, order],
    );

    // Заказ 20 минут: при пороге 30 — живой, при пороге 10 — кандидат реапера.
    expect((await collect({ db: ctx.db, staleMinutes: 30 })).claimed_by_stale_report.total).toBe(0);
    expect((await collect({ db: ctx.db, staleMinutes: 10 })).claimed_by_stale_report.total).toBe(1);
  });
});

describe('grants:diagnose — вывод', () => {
  it('каждая группа — отдельной строкой с числом', async () => {
    const chartId = await buildChart();
    const userId = await userIdOf();
    await ctx.db.query(
      `INSERT INTO grants (user_id, kind, source, consumed_at) VALUES ($1, 'single_report', 'admin', now())`,
      [userId],
    );
    const failed = await seedReport(chartId, userId, 'failed', 10);
    await ctx.db.query(
      `INSERT INTO grants (user_id, kind, source, report_id) VALUES ($1, 'all_access', 'partner', $2)`,
      [userId, failed],
    );

    const text = formatReport(await collect({ db: ctx.db, staleMinutes: 30 }));

    expect(text).toContain('Права на разбор: где стоят');
    expect(text).toContain('Погашено без разбора');
    expect(text).toContain('Занято мёртвым заказом');
    expect(text).toContain('кандидаты stale_reports_reaper');
    expect(text).toContain(userId);
    expect(text).toContain('failed: 1');
  });
});
