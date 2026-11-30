# Итерация 47 — бэкенд: `report_access` и погашение грантов

Ветка: `arena/39b8f436-astro-soul`, база — `main` = `1d381a4` (PR #93).
Владелец мержит сам; новых веток `be/*` не создаётся.

## Что и почему

`report_access` отвечал «доступа нет» при активном гранте, а биллинг отвечал
`already_owned`; две реализации одного решения.

Но проверка на текущем `main` показала, что **три дефекта из диагностики round44
уже закрыты** (1.6.18/1.6.19), а расхождение из лога владельца имеет другую
причину: `/me.report_access` считался про **последнюю** карту человека, а касса и
заказ — про ту карту, что в теле запроса. Пока карта одна, это одно и то же; с
двумя — ровно то, что в проде: разбор куплен на карту A, построена карта B, `/me`
смотрит на B («нет доступа»), касса для A отвечает `422 report_already_owned`.

Вторая настоящая дыра нашлась рядом: одноразовое право **не занималось** на
заказе, поэтому два одновременных `POST /reports` по одному подарку давали два
бесплатных разбора.

## Что сделано

### 1. Проверка исходной диагностики (не подтвердилась)

| Дефект из round44                    | Состояние на `main`                                                                    | Чем проверено                 |
| ------------------------------------ | -------------------------------------------------------------------------------------- | ----------------------------- |
| в ветке `all_access` 4 флага из 5    | закрыт в 1.6.19: `full_report` намеренно не поднимается, доступ считает `reportAccess` | `report-access-codes.spec.ts` |
| `settleGrantFor` читает `fullReport` | закрыт в 1.6.18: расход не смотрит на флаг                                             | `report-single-grant.spec.ts` |
| второй гейт `hasActiveReportGrant`   | удалён в 1.6.18, биллинг спрашивает дверь                                              | `grants-access-guard.spec.ts` |

`grep -rn "hasActiveReportGrant\|settleGrantFor\|already_owned" apps/api/src`:
`hasActiveReportGrant` встречается **только в комментарии** биллинга и в страже;
`already_owned` — в одном месте (`billing.service.ts`, касса); `settleGrantFor` —
один метод в `reports.service.ts`. Других реализаций решения нет.

### 2. Заявка на право: одно право — один разбор

`migrations/0041_grant_claim.sql`:

- `grants.report_id uuid REFERENCES reports (id) ON DELETE SET NULL` — «право
  занято этим разбором»;
- уникальный индекс `grants (report_id) WHERE report_id IS NOT NULL` — один
  разбор не может держать два права;
- индекс `reports (chart_id, kind)` — горячий путь `/me?chart_id=…`.

Три состояния права: свободно → занято (`report_id`, `consumed_at IS NULL`) →
израсходовано (`consumed_at`). Заказ создаёт строку разбора и занимает право в
**одной транзакции** (`UPDATE … FOR UPDATE SKIP LOCKED`); проигравший гонку
откатывается целиком и получает `402 report_grant_settled`, а не второй текст.
Погашение (`consumed_at` + строка `entitlements`) — на `ready`, как и было с
1.6.17; провал генерации возвращает право (обещание «право на разбор, а не на
попытку» в силе).

Двойной тап по одной карте отказом не наказывается: если провалилась заявка, а
разбор по этой карте уже создан, ответ — этот разбор.

### 3. Одна карта в вопросе: `GET /me?chart_id=<uuid>`

`report_access` считается про запрошенную карту; `Me.chart_id` не меняется (по
контракту это «моя карта»). Чужая/несуществующая карта → `422 chart_not_found`
(как в биллинге: по ответу нельзя отличить «нет такой» от «не твоя»), битый uuid
→ `422` с `field_errors[0].field = chart_id`, пустой `?chart_id=` = параметра нет.

Отдельный `GET /charts/<id>/access` не добавлялся: та же структура уже приходит в
`/me`, и второй маршрут означал бы две формы одного ответа. Если клиенту удобнее
отдельный — это отдельная задача, форма `ReportAccess` для него готова.

### 4. `402 report_grant_settled`

Новый `details.reason` для состояния «право потрачено» (и «право занято прямо
сейчас»). `report_not_paid` остался без `details` — как обещает 1.6.18. Таблица
«состояние → HTTP → `details.reason`» лежит в `docs/REPORT-ACCESS.md` и ниже.

| Состояние                     | Маршрут                                 | HTTP | `details.reason`                  |
| ----------------------------- | --------------------------------------- | ---- | --------------------------------- |
| доступа нет, отчёта нет       | `POST /reports`                         | 402  | `report_not_paid` (без `details`) |
| доступ есть, отчёт уже создан | `POST /billing/invoice`                 | 422  | `report_already_owned`            |
| грант погашен                 | `POST /reports`                         | 402  | `report_grant_settled`            |
| право занято другим заказом   | `POST /reports`                         | 402  | `report_grant_settled`            |
| доступа нет                   | `POST /billing/invoice`                 | 201  | — (счёт создан)                   |
| забанен                       | `POST /billing/invoice`                 | 403  | `banned`                          |
| разбор без `chart_id`         | `POST /billing/invoice`                 | 422  | `chart_required_for_report`       |
| карта чужая/нет такой         | `/billing/invoice`, `GET /me?chart_id=` | 422  | `chart_not_found`                 |

### 5. Документация

- `docs/REPORT-ACCESS.md` — одна дверь, порядок источников, три состояния права,
  таблица ответов, миграция 0041;
- `docs/qa/reports/round47-grant-settlement.md` — отчёт по итерации;
- `CHANGELOG.md` — запись итерации 47.

## Как проверял

Всё — на **реальном Postgres** (`TEST_DATABASE_URL`), потому что спеки грантов в
PGlite зависают (`grants.spec.ts`, `report-single-grant.spec.ts`,
`admin-grants.spec.ts`, `compat.spec.ts`).

Базовая линия «до правки» (пробный тест, затем удалён):

```
parallel statuses: 202 202 "8a6e46ae…" "c4d93c54…"
reports: [{"status":"ready","chart_id":"5a5dd2aa…"},{"status":"ready","chart_id":"0f9e1469…"}]
consumed: 2026-11-30T17:48:16.076Z
```

Два `202`, два `ready`, одно списание — то есть два бесплатных разбора за одно
право. Прод-сценарий на той же базе до правки:

```
prod: me.chart_id 1c6994b5… report_access {"available":false,…}
prod: invoice for paid chart A -> 422 "report_already_owned"
prod: me?chart_id=A report_access {"available":false,…}   ← параметр игнорировался
```

После правки:

```
parallel statuses: 202 402 "45bf6332…" undefined
reports: [{"status":"ready","chart_id":"c797fae5…"}] consumed: 2026-11-30T17:50:14.013Z
prod: me?chart_id=A report_access {"available":true,"source":"purchased","chart_id":"9b9b74be…"}
```

Спеки (команда — в `## Не проверено`):

```
test/report-access-codes.spec.ts    (4 tests)  ✓
test/report-grant-atomic.spec.ts    (5 tests)  ✓
test/me-chart-access.spec.ts        (6 tests)  ✓
test/report-single-grant.spec.ts    (4 tests)  ✓
test/grants.spec.ts                 (24 tests) ✓
test/report-access-grants.spec.ts   (39 tests) ✓
test/me-report-access.spec.ts       (18 tests) ✓
test/grants-access-guard.spec.ts    (8 tests)  ✓
test/billing.spec.ts                (11 tests) ✓
test/me.spec.ts                     (19 tests) ✓
```

Полный прогон API и остальных пакетов — в отчёте
`docs/qa/reports/round47-grant-settlement.md` (там же точные числа).

## Что проверять QA

1. **Код «всё включено», карта есть.** Активировать код → `/me` →
   `report_access.available = true`, `source = all_access`, `expires_at` заполнен,
   `chart_id = null`. Открыть разбор — текст приходит без оплаты.
2. **Код «один разбор».** Активировать → `/me` **сразу** `source = single_report`
   (не после первого разбора) → заказать разбор любой карты → второй разбор по
   другой карте: `402` с `details.reason = report_grant_settled`.
3. **Двойной тап.** Нажать «Получить разбор» дважды подряд: разбор один, второй
   ответ — тот же разбор (не `402`, не второй текст).
4. **Две карты (прод-сценарий).** Купить разбор на карту A, построить карту B:
   `/me` (без параметра) — про B, «нет доступа»; `/me?chart_id=A` — «доступ есть»,
   `chart_id: A`; касса для A — `422 report_already_owned`, для B — `201`.
5. **Провал генерации.** Поднять с недоступным провайдером: разбор `failed`,
   право не израсходовано (`consumed_at` пуст), повторный заказ проходит.
6. **Чужая карта в параметре.** `/me?chart_id=<чужая>` → `422 chart_not_found`;
   `?chart_id=мусор` → `422`, `field_errors[0].field = chart_id`;
   `?chart_id=` (пустой) → `200`, как без параметра.

## Контракт

`api.openapi.yaml` **не правился** (это делает владелец). Изменения аддитивные,
`Problem.code` новых нет, схема `ReportAccess` не менялась.

## Вопросы к контракту

1. **Версия.** Изменения аддитивные — предлагаю 1.6.20: `?chart_id` у `GET /me`,
   `details.reason = report_grant_settled` у `402` на `POST /reports`.
2. **`GET /me`**: добавить необязательный query-параметр `chart_id` (uuid,
   format: uuid) с описанием «про какую карту считать `report_access`» и
   ответом `422 chart_not_found` (уже используется в `/billing/invoice`).
3. **`POST /reports`, 402**: добавить второй случай — `report_grant_settled`.
   Сейчас в описании 402 назван только `report_not_paid` и оговорено, что
   `details` нет; для нового случая `details.reason` **есть**. Если хотите
   единообразия — стоит добавить `details.reason` и к `report_not_paid`
   (обратная совместимость не страдает, но это уже правка обещания 1.6.18, и
   страж `report-access-grants.spec.ts` проверяет обратное — его пришлось бы
   менять вместе с контрактом).
4. **`ReportAccess`**: в описании схемы указан `POST /billing/checkout`, а
   фактический путь — `POST /api/v1/billing/invoice`. Расхождение в тексте
   описания, не в схеме; правится одной строкой.
5. **`deleted`-состояние гранта.** Контракт описывает `grants` в админке
   (`kind`, `source`, `expires_at`), но не новое поле `report_id`. Предлагаю не
   выводить его в админские DTO: это внутреннее состояние, для панели достаточно
   `consumed_at`.

## Не проверено

- **Живой платёж не проводился** — платёжный путь (Telegram Stars) в песочнице
  недоступен; проверено только то, что касса не выставляет счёт при праве
  (`422 report_already_owned`) и выставляет при его отсутствии (`201`).
- **Тест на параллельность воспроизведён не «честно-параллельно»**, а двумя
  запросами через `Promise.all` к одному инстансу приложения на одном процессе
  Node. Это ловит гонку транзакций (`FOR UPDATE SKIP LOCKED`), но не
  распределённую гонку между двумя инстансами API. Механика в БД одинаковая
  (блокировки строчные), поэтому верю в неё, но это вера, а не проверка.
- **Поведение на проде** проверено только на локальном Postgres 19 (в CI —
  сервис-контейнер Postgres 16). Разницы в `SKIP LOCKED` между версиями нет.
- **Docker-образ не собирался** — в песочнице нет демона; API-образ собирает CI.
- **Клиент (`apps/web`) не менялся** и `?chart_id` пока не передаёт: до
  следующей итерации `/me` по-прежнему отвечает про последнюю карту, а экран
  второй карты увидит «нет доступа» — как и до этой правки. Это задача FE-раунда,
  бэкенд к ней готов.
- **Права, израсходованные до миграции** (`consumed_at` без `report_id`), при
  погашении ничего не занимают — в лог идёт `report_grant_not_claimed`. Проверено
  тестом на старом состоянии, но на реальных прод-данных не сверялось.
