# Round 50 — остаточные технические блокеры (бэкенд)

## Что и почему

Раунд 50 — не про новые функции, а про дыры, которые остались после 47–49 и
которые нельзя увидеть глазами в браузере. Каждая из них уже приводила или
привела бы к потере денег/права у человека, поэтому они закрыты минимальными
правками и закреплены тестами на настоящем Postgres.

1. **Брошенный заказ не умирал.** Право на разбор занимается на заказе (1.6.20)
   и гасится только на `ready`. Если процесс воркера умер между этими точками,
   заказ навсегда остаётся `queued/planning/writing`: текста нет, новая попытка
   `POST /reports` не создаётся, а касса отвечает `422 report_already_owned`,
   потому что право занято. Итог для человека с оплаченным доступом — **ни
   получить, ни купить**. Наблюдателя за таким состоянием в коде не было.
2. **Год не мог собраться во второй раз никогда.** В 0002 стоял уникальный
   индекс «один готовый разбор на карту» (`(chart_id, kind)`, `status='ready'`).
   В 0024 из него вывели совместимость, а в 0042 добавился `kind='solar'` — и
   второй солярный год на ту же карту падал на индексе в момент `ready`: текст
   собран, деньги потрачены, заказ `failed`, право возвращено, повтор падает
   так же. Дефект проявился бы ровно **через год** после релиза года.
3. **`402` без причины.** У `report_not_paid` `details` не было вовсе, у
   `report_grant_settled` — было. Клиент обязан был различать «права не было» и
   «право потрачено» по тексту сообщения, что контрактом не является.
4. **`422 solar_already_exists` без `solar_id`.** Год открывается только по
   `solar_returns.id`; в ответе был лишь `report_id`, подстановка которого в
   `GET /solar/{id}` даёт `404`. То есть «год уже есть» приходило без
   возможности его открыть.
5. **`Idempotency-Key` года** отвергался `422` без причины, а ключ из одного
   символа принимался как валидный — «повтор первого заказа» вместо нового.
6. **`GET /me?chart_id=a&chart_id=b` → `500`.** Express отдаёт повторённый
   параметр массивом, контроллер ждал строку и падал на `.trim()`.
7. **Стоимость года не измерялась.** В логе были `cost_rub` и `attempts`, но не
   токены: «сколько стоил год» приходилось оценивать по объёму текста, хотя
   `addCost` уже пишет `llm_tokens_in/out` в `reports`.

## Что сделано

**Реапер (п. 1)**

- `apps/api/src/modules/ops/jobs.service.ts` — джоб `stale_reports_reaper` в
  существующем `JobsService` (нового планировщика и нового модуля нет):
  ```sql
  WITH stale AS (
    SELECT id, kind::text, GREATEST(0, round(extract(epoch from now() - updated_at) / 60))::int
      FROM reports
     WHERE status IN ('queued','planning','writing')
       AND updated_at < now() - make_interval(mins => $1)
     ORDER BY updated_at LIMIT $2 FOR UPDATE SKIP LOCKED
  ), reaped AS (
    UPDATE reports r SET status = 'failed', error_code = 'stale', updated_at = now()
      FROM stale s WHERE r.id = s.id RETURNING r.id
  ) SELECT … FROM stale s JOIN reaped r ON r.id = s.id
  ```
  Потом `grants.releaseClaim(id)` — **та же** реализация возврата права, что при
  провале генерации (`GrantsRepository`, уже экспортирован `GrantsDataModule`,
  цикла нет). Три свойства идемпотентности: порог по `updated_at` (живой разбор
  трогает строку на каждом шаге через `saveProgress`/`addCost`), перевод в
  `failed` уводит строку из выборки, `SKIP LOCKED` разводит два экземпляра
  крона. Джоб идёт **первым** в прогоне: остальные джобы должны видеть уже
  освобождённое право. `?job=stale_reports_reaper` — в `JOB_NAMES`.
- `STALE_REPORT_MINUTES` в `config/env.ts`: `min(5).max(24*60).default(30)`, с
  комментарием «почему 30 и почему не по `created_at`»; в `.env.example`.

**Соляр (п. 4, 5, 9)**

- `migrations/0043_solar_ready_per_year.sql` — `DROP` + `CREATE UNIQUE INDEX
  reports_one_ready_per_chart_kind … WHERE status='ready' AND kind NOT IN
  ('compat','solar')`. Для `report`/`compat` правило не изменилось ни на йоту.
- `422 solar_already_exists` во всех трёх точках (предпроверка, гонка по
  индексу, `SolarGrantTaken`) несёт `report_id` **и** `solar_id`.
- `parseIdempotencyKey(value, { reason })`: причина попадает в `details.reason`
  (`solar_request_invalid`), плюс новый минимум `IDEMPOTENCY_KEY_MIN = 2`
  (`subscription.controller.ts` — те же правила, свой текст).
- `docs/SOLAR.md` — зафиксировано, **где создаётся строка года** (на заказе,
  `ON CONFLICT DO NOTHING`) и **что проверяет** `solar_already_exists` (живой
  заказ на `solar_returns`, а не строка года; частичный индекс по статусам).

**Дверь доступа и `details.reason` (п. 2, 3)**

- `reports.service.ts`: `402` теперь всегда с `reason` в теле, обе причины
  (`report_not_paid` | `report_grant_settled`). HTTP-код и `code` не менялись.
- `docs/REPORT-ACCESS.md`: одна строка «`report_access` не зависит от
  `subscription.is_active`; `plan: "none"` при активных `entitlements` — норма»,
  обновлена таблица «состояние → HTTP → `details.reason`».

**Мелочи (п. 8)**

- `GET /me`: повторяющийся `?chart_id` больше не роняет маршрут — берётся
  первый непустой (`?chart_id=&chart_id=X` → X).
- Админка: `AdminReportRow`/`AdminReportSummary` получают `solar_id` и
  `solar_year_start` (`to_char(… AT TIME ZONE 'UTC','YYYY-MM-DD')`) через
  `LEFT JOIN solar_returns`; `requeue` читает строку вторым запросом, потому что
  `UPDATE … RETURNING` не видит присоединённую таблицу.

**Диагностика и измерения (п. 6, 7)**

- `apps/api/scripts/grants-diagnose.ts` + `pnpm --filter @astro-soul/api run
  grants:diagnose` (`--json`): права по состояниям, погашено без `report_id`
  (до 0041 — сколько и у каких пользователей), занято мёртвым заказом, занято
  молчащим заказом (кандидаты реапера). **Только чтение** — тест сравнивает
  снимок таблиц до и после прогона.
- `solar_ready`/`solar_failed`: `tokens_in`/`tokens_out` рядом с `cost_rub`;
  `report_ready`/`report_failed` — те же поля. Счётчик — общий (`reports.
  llm_cost_rub`, `llm_tokens_in/out`), нового потолка нет.

### Единственная правка стража

`test/report-access-grants.spec.ts` (таблица «состояние → HTTP → `details.reason`»)
и `test/me-chart-access.spec.ts` фиксировали **отсутствие** `details` у `402
report_not_paid`. Это обещание 1.6.18, и п. 3 требует его изменить — поэтому оба
стража обновлены **вместе** с правкой `reports.service`, в них написано, почему.
Других изменений стражей в итерации нет.

## Как проверял

- Локальный Postgres: **`PostgreSQL 19.0 on x86_64-pc-linux-gnu, compiled by
  gcc (Ubuntu 7.5.0-3ubuntu1~18.04) 7.5.0, 64-bit`** (`SELECT version()`).
  В CI — **другая версия**: `postgres:16` (`.github/workflows/ci.yml`). Тесты
  гонялись на локальной 19.0, CI прогонит их на 16; специфичного для 19 в
  правках нет (`make_interval`, `FOR UPDATE SKIP LOCKED`, партиальный индекс,
  `to_char(… AT TIME ZONE …)` есть в обеих).
- Миграции: `применено 42, пропущено 0` → после 0043 `применено 1, пропущено 42`.
- API: полный прогон на реальном Postgres — **86 файлов / 1191 тест**, все
  зелёные (до правок было 84 / 1163). Новые файлы:
  - `test/report-reaper.spec.ts` — 7 тестов: старый `updated_at` → `failed` +
    `error_code='stale'` + право свободно + повторный `POST /reports` даёт **новый**
    заказ; моложе порога — не трогаем; повторный прогон — 0; `ready` не
    трогаем; `kind='solar'` реапится тем же джобом; `?job=` работает;
    `planning` тоже в выборке. Порог в тесте — `STALE_REPORT_MINUTES=45`, чтобы
    проверялось чтение env, а не дефолт.
  - `test/grants-diagnose.spec.ts` — 5 тестов: три группы считаются, **данные не
    меняются** (снимок `grants`+`reports` до/после), пустая база — нули, порог
    из контекста, вывод читается.
  - `test/solar.spec.ts` +13 тестов: пять случаев `Idempotency-Key`
    (нет/пусто/пробелы/65 символов/1 символ → `422 solar_request_invalid` и
    ноль строк заказа и года), граница «2 символа — уже ключ», оба id в
    `422 solar_already_exists` + `GET /solar/{solar_id}` → `200`, «упавший год
    не тратит право дважды» (одно право, `consumed_at` один раз), два готовых
    года на одну карту (миграция 0043) при сохранённом запрете двух готовых
    разборов, токены в `solar_ready` и в `reports.llm_tokens_*`
    (`monthCostRub()` их видит), `return_local` по поясу карты и независимость
    от заголовков устройства.
  - `test/me-chart-access.spec.ts` +2: повторяющийся `?chart_id` → `200` про
    первую карту; `?chart_id=&chart_id=X&chart_id=` → карта X.
  - `test/me-report-access.spec.ts` +1: `source='partner'`, `plan='none'` →
    `report_access.available=true`, `source='all_access'`; второй аккаунт с
    `single_report` — так же.
  - `test/admin-support.spec.ts` +1: `kind=solar` в ленте не падает, год и
    `solar_id` отдельными полями, соляр до 0042 — `null`.
- `pnpm typecheck` — чисто (api, shared, web, admin), `pnpm lint
  --max-warnings=0` — 0 ошибок.
- `rust`/`python` не трогал: правок в `packages/astro` нет.

## Что проверять QA

1. **Брошенный заказ.** Создать заказ и убить воркер (или руками `UPDATE
   reports SET updated_at = now() - interval '40 minutes'`), прогнать
   `POST /internal/jobs/run?job=stale_reports_reaper`: `stale_reports_reaped=1`,
   `GET /reports/{id}` → `failed`, `Me.report_access.available=true`,
   `POST /billing/invoice` создаёт счёт, `POST /reports` создаёт **новый** заказ.
2. **Живой заказ не убивается.** Заказ, который пишется прямо сейчас, при
   прогоне джоба остаётся `writing`: порог считается по `updated_at`, а
   `saveProgress` двигает его на каждом шаге.
3. **Второй год.** Заказать год, дождаться `ready`, затем (после сдвига года —
   руками в БД или через год) заказать снова: второй текст собирается, недельный
   `500` на индексе не появляется.
4. **Год уже есть.** Повтор другим ключом → `422 solar_already_exists`, в
   `details` есть `report_id` **и** `solar_id`, `GET /solar/{solar_id}` → `200`.
5. **Ключ года.** Без заголовка / пустой / 1 символ → `422
   solar_request_invalid`, заказ не создан, право не тронуто.
6. **`402`.** `POST /reports` без права → `402` + `details.reason=
   report_not_paid`; после потраченного права → `report_grant_settled`.
7. **`/me` с двумя `chart_id`.** `?chart_id=a&chart_id=b` → `200` (было `500`),
   ответ про первую карту.
8. **Админка.** `GET /admin/reports?kind=solar`: у строки есть `solar_id` и
   `solar_year_start` (`YYYY-MM-DD`), для обычного разбора — оба `null`.
9. **Диагностика.** `pnpm --filter @astro-soul/api run grants:diagnose` на
   копии прод-базы: числа, `user_id`, и ничего в базе не изменилось
   (`--json` — для сверки).

## Контракт

**`api.openapi.yaml` не менялся** (его коммитит владелец). Что нужно внести
патчем **1.7.1** (только добавления, ни одно существующее поле не меняется):

1. `Problem.details.reason` для `402` на `POST /reports` — уже допустимые
   значения `report_not_paid`/`report_grant_settled`, но теперь они приходят в
   теле **всегда** (до этого `report_not_paid` приходил без `details`).
2. `422 solar_already_exists` — новое необязательное поле `details.solar_id`
   (`uuid`, `solar_returns.id`), рядом с `details.report_id`.
3. `422` на `POST /solar` — `details.reason = solar_request_invalid` для
   ошибок `Idempotency-Key` (значение уже объявлено в 1.7.0, теперь оно
   приходит и на пустой/короткий ключ).
4. `JobRunResult` — необязательное поле `stale_reports_reaped` (целое).
5. `AdminReportSummary` — необязательные `solar_id` (`uuid|null`) и
   `solar_year_start` (`string|null`, `YYYY-MM-DD`).
6. `Idempotency-Key`: минимальная длина — 2 символа (было «до 64»). Одна и та
   же граница у `POST /reports`, `POST /solar` и `POST /subscription/cancel`.

**Выбранное решение по п. 9** — аддитивное `details.solar_id`; `GET
/solar/{id}` по-прежнему принимает **только** `solar_returns.id`. Причина: после
пересборки года `report_id` указывает на конкретный заказ, и ссылка на него
устаревает; `solar_id` стабилен.

## Вопросы к контракту

1. **Двойной учёт месячного потолка (не правил, нужно решение владельца).**
   `reports.repository.ts:monthCostRub()` суммирует **все** виды `reports` за
   месяц и сравнивается с `LLM_MONTHLY_CAP_RUB_REPORT` — туда же попадают
   совместимость и годы. При этом `compat.repository.ts` считает **свой**
   месяц только по `kind='compat'` и тоже сверяется с тем же потолком. Значит
   совместимость съедает месячный лимит разборов дважды (в своей проверке и в
   общей). Цифры: при `LLM_MONTHLY_CAP_RUB_REPORT=2000`, `LLM_COMPAT_CAP_RUB=25`
   и 80 совместимостях в месяц (2 000 ₽) общий потолок закрывается полностью, и
   разборы перестают собираться, хотя потрачено 0 ₽ на разборы. Вариантов два:
   (а) общий счётчик считать только по `kind='report'` (и годам — решить, входят
   ли они), (б) оставить общий как страховку и убрать отдельную проверку у
   совместимости. Это решение о деньгах, поэтому не менял.
2. **Потолок года.** Отдельного потолка у года **нет** (как и просили):
   `LLM_REPORT_CAP_RUB=80` и месячный `LLM_MONTHLY_CAP_RUB_REPORT=2000` — те же.
   Фактические токены года в тестах: 5 глав × 700/400 = 3 500 in / 2 000 out,
   стоимость в фикстуре 0,5 ₽/1k входа и 1,5 ₽/1k выхода → ≈ 4,75 ₽ на год
   против ≈ 0,8 ₽ одного вызова разбора. Цифры фикстурные; живого прогона не
   было (см. «Не проверено»). Вопрос владельцу: нужен ли отдельный месячный
   лимит именно на годы, если год дешевле разбора, но их можно заказать каждый
   день на разные карты.

## Не проверено

- **Версия Postgres в CI отличается от локальной**: тесты и миграции гонялись на
  `PostgreSQL 19.0` (`SELECT version()`), CI использует `postgres:16`. Прогон
  на 16 будет только в CI.
- **Живой LLM не вызывался ни разу.** Все модели в тестах — подставные
  (`DownLlm`, `SolarLlm`), поэтому качество текста, реальные токены, реальная
  стоимость и поведение провайдера при таймауте не проверены. «Стоимость года»
  измерена на фикстурных токенах.
- **На прод-данных не проверено ничего**: `grants:diagnose` не запускался на
  копии прод-базы, поэтому сколько прав погашено без `report_id` до 0041 —
  неизвестно. Скрипт для этого и написан; данных он не меняет.
- **Реапер не наблюдался в бою**: тест воспроизводит состояние «воркер умер», но
  как часто это случается на проде — вопрос к логам `report_failed`, а не к тесту.
- **Двойной учёт месячного потолка** (см. «Вопросы к контракту») оставлен как
  есть: правка меняет деньги, поэтому решение за владельцем.
- `apps/web`, `apps/admin`, `docker*`, `.github/**`, `api.openapi.yaml` по
  условиям раунда не трогались; типы для панели (`schema.gen.d.ts`) не
  перегенерированы, потому что контракт не менялся, — новые поля админского
  DTO появятся в типах после патча 1.7.1.
