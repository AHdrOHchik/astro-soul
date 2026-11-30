import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { AstroClient } from '../src/modules/astro/astro.client';
import { TelegramClient } from '../src/modules/telegram/telegram.client';
import { DbService } from '../src/db/db.service';
import { PlansRepository } from '../src/modules/billing/plans.repository';
import { LLM_PROVIDER } from '../src/modules/llm/llm.module';
import type { LlmProvider } from '../src/modules/llm/llm.client';
import { applyRequestContext } from '../src/common/request-id.middleware';
import { applyTestEnv } from './test-env';

export interface TestContext {
  readonly app: INestApplication;
  readonly db: DbService;
  close(): Promise<void>;
}

export interface TestContextOptions {
  /** Подмена сайдкара движка: в тестах не поднимаем Python-процесс. */
  readonly astro?: Pick<
    AstroClient,
    | 'createChart'
    | 'transits'
    | 'synastry'
    | 'wheelSvg'
    | 'wheelPng'
    | 'buildPdf'
    | 'buildCard'
    | 'health'
    | 'isConfigured'
    | 'forecastFacts'
    | 'solar'
  >;
  /** Подмена Bot API: никаких сетевых вызовов в тестах. */
  readonly telegram?: Pick<
    TelegramClient,
    | 'sendPush'
    | 'createInvoiceLink'
    | 'answerPreCheckoutQuery'
    | 'sendMessage'
    | 'sendPhoto'
    | 'answerInlineQuery'
    | 'getMe'
    | 'refundStarPayment'
    | 'editUserStarSubscription'
    // 1.6.17: переустановка вебхука из панели и её проверка.
    | 'getWebhookInfo'
    | 'setWebhook'
  >;
  /** Подмена провайдера LLM: в тестах не тратим деньги и не ходим в сеть. */
  readonly llm?: LlmProvider;
  /** Точечные переопределения окружения (например, включить лимиты запросов). */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * Подмена каталога: нужна, чтобы проверить поведение на строке, которую
   * схема БД физически не пропустит (например, `invoice_title` в 33 символа
   * при `CHECK 1..32`). Так проверяется наш ответ `409`, а не то, что
   * ограничение нельзя нарушить.
   */
  readonly plans?: Pick<PlansRepository, 'getPlan' | 'listPlans' | 'getSubscriptionPlan'>;
}

/** Поднимает настоящее приложение (с БД и middleware), как в проде. */
export async function createTestContext(options: TestContextOptions = {}): Promise<TestContext> {
  applyTestEnv();

  for (const [key, value] of Object.entries(options.env ?? {})) {
    process.env[key] = value;
  }

  const builder = Test.createTestingModule({ imports: [AppModule] });
  if (options.astro !== undefined) {
    builder.overrideProvider(AstroClient).useValue(options.astro);
  }
  if (options.telegram !== undefined) {
    builder.overrideProvider(TelegramClient).useValue(options.telegram);
  }
  if (options.llm !== undefined) {
    builder.overrideProvider(LLM_PROVIDER).useValue(options.llm);
  }
  if (options.plans !== undefined) {
    builder.overrideProvider(PlansRepository).useValue(options.plans);
  }

  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication({ logger: false });

  app.setGlobalPrefix('api/v1');
  // Как в main.ts: сервис за прокси, и `req.ip` — клиент, а не прокси. Нужно
  // тесту лимита входа в панель: без этого все запросы supertest приходят с
  // одного адреса, и «считать по IP» нечем проверить.
  (app.getHttpAdapter().getInstance() as { set: (key: string, value: unknown) => void }).set(
    'trust proxy',
    1,
  );
  // Как в main.ts: request_id появляется до разбора тела (QA-12b).
  applyRequestContext(app);
  await app.init();

  const db = app.get(DbService);

  return {
    app,
    db,
    async close(): Promise<void> {
      await app.close();
    },
  };
}

const TABLES = [
  'events',
  'quotas',
  // Итерация 30: прогноз дня и «спроси карту». Перечислены явно, хотя FK с
  // `ON DELETE CASCADE` до них и так дотягивается: тест, который чистит данные,
  // не должен зависеть от того, что каскад не забыли в схеме.
  'daily_forecasts',
  'questions',
  'question_usage',
  // Итерация 32: PDF и карточки шеринга. Строки каскадятся от `reports` и
  // `users`, но `share_cards` ни к чему не привязана — её чистим явно, иначе
  // кэш по содержимому «переживает» тесты и второй прогон видит готовый файл.
  'report_pdfs',
  'share_cards',
  // Итерация 39: журнал пушей и агрегаты циклов. Ни к чему не привязаны
  // каскадом, поэтому без явной чистки счётчики суточных метрик переезжали
  // из теста в тест и «1 потерянный пуш» превращался в «5».
  'push_log',
  'push_runs',
  // Партнёр совместимости: у него нет FK на `charts`, но есть на `users`,
  // поэтому TRUNCATE users не всегда доходит до него в том же порядке.
  'compat_partners',
  // Итерация 39: бесплатный доступ по праву. Каскады от `users` до них
  // дотягиваются, но `access_codes` ни к чему не привязана — её чистим явно,
  // иначе код «на 1 активацию» из прошлого теста остаётся исчерпанным.
  'grants',
  'access_codes',
  'founders',
  'referrals',
  'entitlements',
  // Итерация 40: сессии панели и журнал аудита. К `users` не привязаны вовсе:
  // без явной чистки вход из прошлого теста «держит» счётчик сессий в `/health`,
  // а запись журнала попадает в ленту следующего теста.
  'admin_sessions',
  'admin_audit',
  // Итерация 41: история цен. Ключ `plan_price_history` не каскадится от
  // `users`, но привязана к `plans`, а `plans` не чистится: без явной чистки
  // история одного теста попадала бы в ленту следующего.
  'plan_price_history',
  'payments',
  'invoices',
  'subscriptions',
  'asks',
  'forecasts',
  'reports',
  'charts',
  'profiles',
  'users',
] as const;

export async function truncateAll(db: DbService): Promise<void> {
  await db.query(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`);
}
