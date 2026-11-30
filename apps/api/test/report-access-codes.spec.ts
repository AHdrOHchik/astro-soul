import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Me } from '@astro-soul/shared';
import { INIT_DATA_HEADER } from '../src/modules/auth/init-data';
import { AccessService, type AccessFeature } from '../src/modules/entitlements/access.service';
import { AccessCodesService } from '../src/modules/grants/access-codes.service';
import { makeFakeAstro } from './fake-astro';
import { createTestContext, truncateAll, type TestContext } from './test-app';
import { signInitData } from './init-data-fixture';
import { FICTIONAL_USER, TEST_BOT_TOKEN } from './test-env';
import { makeFakeTelegram } from './fake-telegram';

/**
 * Итерация 47, задача 1: активированный код **действительно даёт разбор**.
 *
 * Проверяется не «грант записался в таблицу», а вся цепочка до экрана:
 * `POST /me/activate-code` → строка в `grants` с правильным `kind` → `GET /me` →
 * `report_access.available === true`. Причина — жалоба владельца: «код
 * активирован, а приложение говорит „нужно купить“». Дверь (`reportAccess`)
 * читает не флаг `entitlements.full_report`, а три источника, и код обязан
 * попасть в один из них **сразу**, а не после первого разбора.
 *
 * Отдельный случай — код, активированный **до** карты: там право честно ждёт
 * (`starts_at IS NULL`), и «доступа нет» — правильный ответ до первой карты.
 * Он тоже здесь: иначе «тест зелёный» ничего не значил бы для новичка, который
 * ввёл код на онбординге.
 */

const BIRTH = {
  birth_date: '1994-05-17',
  birth_time: '14:20',
  time_precision: 'exact',
  birth_place: { name: 'Москва', country: 'RU', lat: 55.7558, lon: 37.6173, tz: 'Europe/Moscow' },
  consent: { accepted: true, version: '2026-11-10' },
};

const USER_ID = 447_100_001;
const USER_BEFORE_CHART = 447_100_002;

const ALL_FEATURES: readonly AccessFeature[] = ['full_forecast', 'report', 'compat', 'ask', 'solar'];

let ctx: TestContext;
let codes: AccessCodesService;
let access: AccessService;

function initDataFor(id: number = USER_ID): string {
  return signInitData({ botToken: TEST_BOT_TOKEN, user: { ...FICTIONAL_USER, id } });
}

function buildChart(id: number = USER_ID): request.Test {
  return request(ctx.app.getHttpServer())
    .post('/api/v1/charts')
    .set(INIT_DATA_HEADER, initDataFor(id))
    .send(BIRTH);
}

function activate(code: string, id: number = USER_ID): request.Test {
  return request(ctx.app.getHttpServer())
    .post('/api/v1/me/activate-code')
    .set(INIT_DATA_HEADER, initDataFor(id))
    .send({ code });
}

async function readMe(id: number = USER_ID): Promise<Me> {
  const response = await request(ctx.app.getHttpServer())
    .get('/api/v1/me')
    .set(INIT_DATA_HEADER, initDataFor(id))
    .expect(200);

  return response.body as Me;
}

async function userIdOf(id: number): Promise<string> {
  const row = await ctx.db.queryOne<{ id: string }>(
    `SELECT id::text AS id FROM users WHERE telegram_id = $1`,
    [String(id)],
  );

  return row?.id ?? '';
}

beforeAll(async () => {
  ctx = await createTestContext({ astro: makeFakeAstro(), telegram: makeFakeTelegram() });
  codes = ctx.app.get(AccessCodesService);
  access = ctx.app.get(AccessService);
});

afterAll(async () => {
  await ctx.close();
});

beforeEach(async () => {
  await truncateAll(ctx.db);
});

describe('код «всё включено»: активация открывает разбор', () => {
  it('в `grants` строка с нужным `kind`, а `/me.report_access` сразу `available`', async () => {
    await buildChart().expect(201);
    const userId = await userIdOf(USER_ID);
    const code = await codes.create({ kind: 'all_access', days: 14, maxActivations: 3 });

    const activated = await activate(code.code).expect(200);
    expect(activated.body.entitlements.all_access_until).not.toBeNull();

    const grant = await ctx.db.queryOne<{
      kind: string;
      starts_at: Date | null;
      expires_at: Date | null;
      days: number | null;
    }>(`SELECT kind, starts_at, expires_at, days FROM grants WHERE user_id = $1`, [userId]);

    // 1. Строка есть и она та, что нужна: право «всё включено» на 14 дней,
    //    срок уже идёт (карта построена до активации).
    expect(grant?.kind).toBe('all_access');
    expect(grant?.days).toBe(14);
    expect(grant?.starts_at).not.toBeNull();
    expect(grant?.expires_at).not.toBeNull();

    // 2. `/me` отвечает «доступ есть», источник — «всё включено», срок отдаётся.
    const me = await readMe();
    expect(me.report_access).toBeDefined();
    expect(me.report_access?.available).toBe(true);
    expect(me.report_access?.source).toBe('all_access');
    expect(me.report_access?.expires_at).not.toBeNull();
    // `chart_id: null` — право, а не покупка: карта не оплачена (1.6.19).
    expect(me.report_access?.chart_id).toBeNull();

    // 3. И все пять фич двери открыты, а не четыре из пяти: дефект round44 был
    //    именно в пропущенном флаге, и «совместимость открылась, разбор нет» —
    //    его симптом.
    for (const feature of ALL_FEATURES) {
      expect(await access.hasAccess(userId, feature)).toBe(true);
    }
  });

  it('право, активированное до карты, ждёт её — и открывается на первой карте', async () => {
    // Код введён на онбординге: карты ещё нет.
    const code = await codes.create({ kind: 'all_access', days: 7, maxActivations: 3 });
    await activate(code.code, USER_BEFORE_CHART).expect(200);

    const pending = await readMe(USER_BEFORE_CHART);
    // Ждём карту — значит доступа ещё нет; это не дефект, а обещание «дни не
    // сгорают на экране ввода даты рождения».
    expect(pending.report_access?.available).toBe(false);
    expect(pending.report_access?.source).toBeNull();

    await buildChart(USER_BEFORE_CHART).expect(201);

    // `POST /charts` запускает ожидающие права (`startPendingFor`): после первой
    // карты срок пошёл, и дверь говорит «да».
    const after = await readMe(USER_BEFORE_CHART);
    expect(after.report_access?.available).toBe(true);
    expect(after.report_access?.source).toBe('all_access');
    expect(after.report_access?.expires_at).not.toBeNull();
  });
});

describe('код «один разбор»: активация открывает разбор до генерации', () => {
  it('`single_report` виден двери сразу после активации, а не после первого разбора', async () => {
    await buildChart().expect(201);
    const userId = await userIdOf(USER_ID);
    const code = await codes.create({ kind: 'single_report', maxActivations: 3 });

    await activate(code.code).expect(200);

    const grant = await ctx.db.queryOne<{ kind: string; consumed_at: Date | null; report_id: string | null }>(
      `SELECT kind, consumed_at, report_id FROM grants WHERE user_id = $1`,
      [userId],
    );

    // 1. Строка `single_report`, ничем не занята и не израсходована: до заказа
    //    разбора право обязано быть свободным.
    expect(grant?.kind).toBe('single_report');
    expect(grant?.consumed_at).toBeNull();
    expect(grant?.report_id).toBeNull();

    // 2. Дверь видит его как источник доступа **до** генерации — до итерации 43
    //    здесь стояло «только после готового разбора», и код не давал ничего.
    const me = await readMe();
    expect(me.report_access?.available).toBe(true);
    expect(me.report_access?.source).toBe('single_report');
    // У права нет срока: оно живёт до использования.
    expect(me.report_access?.expires_at).toBeNull();
    expect(me.report_access?.chart_id).toBeNull();

    // 3. `full_report` при этом остаётся `false`: право — не покупка (1.6.19).
    expect(me.entitlements.full_report).toBe(false);
    expect(me.entitlements.single_reports).toBe(1);
  });

  it('второй код того же вида добавляет второе право, а не заменяет первое', async () => {
    await buildChart().expect(201);
    const userId = await userIdOf(USER_ID);
    const first = await codes.create({ kind: 'single_report', maxActivations: 3 });
    const second = await codes.create({ kind: 'single_report', maxActivations: 3 });

    await activate(first.code).expect(200);
    await activate(second.code).expect(200);

    const me = await readMe();
    // Два подарка — это два разбора: счётчик `single_reports` не «схлопывается».
    expect(me.entitlements.single_reports).toBe(2);
    expect(me.report_access?.available).toBe(true);

    const rows = await ctx.db.query<{ kind: string }>(
      `SELECT kind FROM grants WHERE user_id = $1 ORDER BY created_at`,
      [userId],
    );
    expect(rows).toHaveLength(2);
  });
});
