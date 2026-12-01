# Round 48 — карта года (соляр) и годовой разбор

## Что и почему

Карта года нужна потому, что человек, у которого уже есть разбор личности, хочет
знать не «кто я», а «на что смотреть в этом году», — и честнее считать это по
астрономии возврата Солнца, чем по календарю; карта при этом строится на **место
рождения**, потому что дома соляра зависят от широты, и соляр по текущему городу
был бы другим соляром.

## Что сделано

**Движок (`packages/astro`)**

- `astro/solar.py`: `solarReturn` (момент возврата, UTC + подтверждающая
  долгота), `solarWindow` (границы года), `solarChart` (карта на момент
  возврата тем же движком и с тем же местом), `aspectsToNatal` (аспекты планет
  соляра к натальным).
- Натальная долгота **не пересчитывается**: приходит из сохранённой карты.
  Поиск — бисекция по `f(t) = долгота(t) − натальная` в окне ±3 суток,
  внутренний допуск 1e-6°, приёмка `|Δ| ≤ 0,0001°` подтверждается по тому
  моменту, который уходит в БД. `NaN`/`inf`/вне `0..360`/год рождения — ошибка.
- `POST /solar` в сайдкаре: границы года, `return_utc`/`return_local`,
  `natal_sun_longitude`/`return_sun_longitude`/`delta_deg`/`tolerance_deg`,
  `houses_reliable`, `natal_time_known`, `place`, карта соляра, аспекты.
  Год передаёт API: у движка нет часов, `now()` в расчёте запрещён.

**Хранение**

- `migrations/0042_solar_returns.sql`: таблица `solar_returns` с
  `UNIQUE (chart_id, solar_year_start)` (она же защита от двойного расчёта) и
  новая nullable-колонка `reports.solar_return_id`. Только добавления, `DROP` и
  `NOT NULL` на существующие таблицы нет.
- Сверх минимального списка добавлены `houses_reliable`, `tz`,
  `engine_version`, `chart_data`: без первого нельзя честно сказать «дома
  ненадёжны», без `tz` — показать местное время возврата, без `chart_data` —
  собрать колесо и PDF по тем же числам, что читал текст. Обоснование — в
  комментариях миграции.

**Заказ и конвейер (`apps/api/src/modules/solar`)**

- `POST /solar` (`202`) и `GET /solar/{id}`; заказы — строки `reports` с
  `kind = 'solar'`, поэтому статусы, стоимость, главы, идемпотентность и
  выдача — та же машинерия, что у разбора.
- Право — по правилам итерации 47 и без новых: **занято** на заказе
  (`claimReportGrant`), **погашено** на `ready` (`settleReportGrant`),
  **возвращено** на провале (`releaseReportGrant`). Второго бюджета, второго
  счётчика и второго брейкера нет: `LLM_REPORT_CAP_RUB`,
  `LLM_MONTHLY_CAP_RUB_REPORT`, `REPORT_BREAKER_ENABLED` — те же.
- Повтор с тем же `Idempotency-Key` → тот же заказ. Повтор другим ключом в том
  же солярном году → `422 solar_already_exists` + `details.report_id`. `failed`
  → пересборка бесплатно (право уже вернулось).
- Текст: пять глав (тема года, дело и деньги, отношения, ресурс, итог), свой
  промпт `solar_prompts_v1.0`, свои валидаторы: запрещённые темы — общим списком
  `forbiddenTopicIn`, плюс отдельный список года (обещание события, срок,
  сезон, «тебя ждёт», «гарантир*»), обязательная ссылка на карту (`chart_refs`),
  запрет **числовых** домов при неизвестном времени рождения. Оговорку про
  неизвестное время в итог дописывает сервис, а не модель.
- Год, который сейчас идёт, выбирают часы сервера (`year`, затем `year−1`);
  у человека без единого завершённого возврата — `422 solar_not_available`.

**Идентификаторы ответа (правка по ревью контракта)**

- `GET /solar/{solar_id}` принимает **соляр** (`solar_returns.id`), а не заказ.
  Солярный год на карту один, а заказов на него могло быть несколько (провал
  и бесплатная пересборка), и «какой заказ показывать» — дело сервера: он
  отдаёт последний. `Solar.solar_id` — тот же соляр, `Solar.report_id` —
  заказ; ссылка из `POST` открывается этой ручкой сколько угодно раз, а
  подстановка `report_id` в путь даёт `404` (проверено тестом).
- `404` от `GET /solar/{solar_id}` теперь несёт `details.reason =
  solar_not_found`: `notFound({reason})` клал причину только в лог, и клиент
  не мог отличить «года нет» от «страницы нет».

**Починка, найденная в CI (вне объёма итерации)**

- `apps/api/test/questions.spec.ts` падал на повторном прогоне в CI:
  `quota.used = 0` при только что списанной попытке. Причина не в тесте:
  `markFailed` и `refundQuota` шли двумя запросами, и между ними вопрос уже
  `failed`, а попытка ещё списана — следующий вопрос успевал списать новую,
  после чего прилетал возврат предыдущей. Теперь это одна транзакция
  (`QuestionsRepository.failAndRefund`, один запрос с CTE), `markFailed` у вопросов удалён:
  второго пути записи того же состояния больше нет.

**Документация**: `docs/SOLAR.md` (определение, точность, место, хранение,
коды), раздел про год в `docs/REPORT-ACCESS.md`, запись в `CHANGELOG.md`,
QA-отчёт `docs/qa/reports/round48-solar.md`.

## Ветка и `main`

Пока PR висел, в `main` приехал фронтенд-раунд 48 (PR #95: тарифы в кабинете и
нижняя панель). Ветка **слита с `main`**: обе записи `CHANGELOG` сохранены —
сначала бэкенд, затем фронтенд, — а конфликт был только в файле changelog.
После слияния: `pnpm typecheck` чисто, `apps/web` — 60 файлов / 1032 теста,
`apps/admin` — 248; контракт 1.7.0 остаётся источником типов для обоих.

## Как проверял

- `packages/astro`: `pytest` — **146 passed** (было 118, добавлено 28),
  `ruff check .` — чисто. Новые файлы: `tests/test_solar.py`,
  `tests/test_solar_service.py`.
- API на **реальном Postgres 19**: полный прогон — **84 файла / 1164 теста**,
  все зелёные. Новый файл `apps/api/test/solar.spec.ts` — 14 тестов: 402 без
  права, 202 и `consumed_at` ровно один раз, `422 solar_already_exists` без
  второй строки, тот же ключ → тот же заказ,
  `chart_required`/`chart_not_found`/`solar_not_found`, гонка двух заказов в
  одном году (один `202`, один `422`, одна строка `reports`), `solar_id ≠
  report_id` и `GET` по `report_id` → `404`, одна строка `solar_returns` с
  долготами из карты, неизвестное время → `houses_reliable: false` + оговорка
  в тексте, провал → `failed` + право вернулось + бесплатная пересборка.
- `tsc --noEmit` (api) — 0 ошибок; `eslint . --max-warnings=0` — 0 ошибок.
- Правило «одна дверь» не нарушено: `report-access-guard.spec.ts` дополнен
  `modules/solar/solar.service.ts` — год спрашивает `reportAccess`, а не свою
  копию решения.

## Что проверять QA

1. **Соляр считается туда, куда надо.** `POST /solar` на карту с известным
   временем: `solar_year_start` рядом с днём рождения (±3 суток),
   `return_local` — по поясу места рождения, а не сервера, `delta_deg` по
   модулю ≤ `tolerance_deg`.
2. **Место рождения, а не текущий город.** Сменить город в профиле (если
   появится) — соляр не должен поменяться. В `solar_returns.place_label` —
   место рождения.
3. **Неизвестное время.** Карта без времени: `houses_reliable: false`,
   `caveats` содержит оговорку, в тексте итога — та же фраза, и в главах нет
   «в 10-м доме».
4. **Повтор и право.** Два разных `Idempotency-Key` в одном году → один текст и
   `422 solar_already_exists`; один подарок (`single_report`) не даёт двух
   годов; после `failed` право доступно и год пересобирается бесплатно.
5. **Коды.** `chart_required`, `chart_not_found`, `solar_already_exists`,
   `report_not_paid`, `report_grant_settled` — с `details.reason`; провал
   генерации — `200 status=failed`, а не 5xx.
6. **Текст.** Нет обещаний и сроков («весной», «к концу года», «обязательно
   произойдёт»), нет тем здоровья/детей/доходов, каждая глава называет факторы
   соляра.

## Контракт

**Сделано: `api.openapi.yaml` поднят с 1.6.19 до 1.7.0** (новые маршруты и
новые коды — минор, не патч). Правки в файле:

- `POST /api/v1/solar` и `GET /api/v1/solar/{solar_id}` в `paths:`;
- схемы `SolarRequest` и `Solar`, тег `solar`;
- абзац 1.7.0 в `info.description` и новые причины в описании
  `Problem.details.reason`;
- `schema.gen.d.ts` перегенерированы в `apps/admin` и `apps/web`,
  `packages/shared/src/contracts/generated.ts` — тоже (`gen:contracts`);
- `FALLBACK_CONTRACT_VERSION` в `apps/admin/src/env.ts` поднят до `1.7.0`:
  тест `routes.contract.test.ts` сверяет версию в шапке контракта с версией,
  которую показывает панель, и без этого падал бы.

Ниже — то, что в контракте теперь сказано словами (и что проверять при
ревью контракта):

1. **`POST /api/v1/solar`** — заголовок `Idempotency-Key` обязателен; тело
   `SolarRequest { chart_id: uuid }`; ответ `202` — `Solar` (ниже).
   Ошибки: `402` (`report_not_paid`, `report_grant_settled`), `422`
   (`chart_required`, `chart_not_found`, `solar_already_exists`,
   `solar_not_available`, `solar_request_invalid`), `503`
   (`solar_breaker_open`).
2. **`GET /api/v1/solar/{solar_id}`** → `200 Solar`; `404 solar_not_found`.
3. **Схема `Solar`**:

```yaml
Solar:
  type: object
  required:
    [
      solar_id,
      report_id,
      chart_id,
      type,
      status,
      progress,
      solar_year_start,
      solar_year_end,
      houses_reliable,
      caveats,
      sections,
      warnings,
      is_paid,
      created_at,
      ready_at,
    ]
  properties:
    solar_id: { type: string, format: uuid }
    report_id: { type: string, format: uuid }
    chart_id: { type: string, format: uuid }
    type: { const: solar }
    status: { enum: [pending, ready, failed] }
    progress: { type: integer, minimum: 0, maximum: 100 }
    solar_year_start: { type: string, format: date-time }
    solar_year_end: { type: string, format: date-time }
    return_local: { type: [string, "null"] } # местное время места рождения
    place_label: { type: [string, "null"] }
    houses_reliable: { type: boolean }
    caveats: { type: array, items: { type: string } }
    sections:
      type: array
      items:
        type: object
        required: [key, title, body_md, order]
        properties:
          key:
            {
              enum:
                [
                  year_core,
                  year_work,
                  year_relations,
                  year_energy,
                  year_summary,
                ],
            }
          title: { type: string }
          body_md: { type: string }
          order: { type: integer }
    warnings:
      type: array
      items:
        type: object
        required: [section, code]
        properties:
          section: { type: string }
          code: { enum: [trimmed, paragraphs, repeats, format] }
    is_paid: { type: boolean }
    teaser: { type: string }
    created_at: { type: string, format: date-time }
    ready_at: { type: [string, "null"], format: date-time }
```

4. **`Problem.details.reason`** — новые значения: `chart_required`,
   `chart_not_found` (у года это `422`, а не `404`), `solar_already_exists`,
   `solar_not_available`, `solar_request_invalid`, `report_not_paid`,
   `report_grant_settled`, `solar_breaker_open`, `solar_not_found`.
5. **`kind`** — в контракт отдаётся как `Solar.type: 'solar'`; в БД это
   `reports.kind = 'solar'` (значение enum появилось ещё в 0002, новых
   миграций enum не нужно). `Report.kind` у обычного разбора не меняется.
6. `POST /reports` с `type: 'solar'` **не меняется**: он по-прежнему отвечает
   `422 report_type_not_implemented`, чтобы старые сборки не получили полугод.

## Вопросы к контракту

1. **Цена и тариф.** В БД цены карты года нет: в коде цен нет вовсе (правило
   «цена только из БД»), поэтому продавать год пока нечем. Нужно решение:
   отдельный тариф `solar` в `plans` или год входит в подписку. До этого
   работает только право «всё включено» / `single_report`.
2. **`LLM_REPORT_CAP_RUB` для длинного текста.** Год короче разбора (5 глав ×
   0,7–1,4 тыс. знаков = 3,6–5,6 тыс. против 6,95–8,8 тыс.), поэтому в
   `LLM_REPORT_CAP_RUB` (80 ₽) укладывается с запасом; свой потолок
   (`LLM_SOLAR_CAP_RUB`) не вводил — это вопрос владельцу, а не правка.
   Если год решат сделать полнее разбора, потолок придётся пересмотреть.
3. **Отдельный `GET /solar/{id}` против общего `GET /reports/{id}`.** Сделал
   отдельный: у года своя форма ответа (границы солярного года,
   `houses_reliable`, `caveats`, ярлык места), и класть её в `Report` значило бы
   расширить контракт разбора полями, которых у разбора нет. Если владелец
   хочет один маршрут — это правка контракта `Report` (плюс `kind`), а не
   кода-обёртки.
4. **Повтор в том же солярном году.** Сейчас: тот же `Idempotency-Key` → тот же
   заказ, другой ключ → `422 solar_already_exists` с `details.report_id`.
   Альтернатива — отдавать существующий год `200`-м (как `POST /reports` с
   `latestForChart`). Выбрал `422`, потому что `202` на существующий текст
   читался бы как «собираю заново».

## Не проверено

- **Живого вызова модели нет.** Все тексты в тестах — подставные
  (`test/fixtures/solar-sections.ts`); реальное качество годового промпта,
  длина и то, не просочились ли обещания, проверит только живой прогон на
  провайдере.
- **Сверки с соляром астролога-мастера нет.** Числа проверены по определению
  (Δ ≤ 0,0001° к натальной долготе, одна и та же функция движка), но не
  сравнением с эталонной картой специалиста.
- Стоимость годового текста в рублях не измерена: оценка по объёму, а не по
  факту прогона.
- Рендер года в PDF и карточку не проверялся: маршруты PDF/карточек про соляр
  пока не знают (вне объёма итерации).

Для сверки с мастером предлагаю три карты:

1. **Своя карта владельца** — текущий солярный год: Солнце по домам соляра и
   аспекты к натальным.
2. **Публичная карта с известным временем рождения** (широко публикуемая карта
   известного человека) — проверяется, что дома соляра и Асцендент совпадают с
   расчётом мастера.
3. **`2000-02-29` с известным временем** — крайний случай: в невисокосный год
   якорь уезжает на 28-е; мастер подтверждает, что выбранный момент возврата —
   тот, которого он ждёт.
