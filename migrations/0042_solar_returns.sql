-- Соляр (итерация 48): сохранённый момент возврата Солнца и границы года.
--
-- Зачем отдельная таблица, а не колонки в `charts`. Момент возврата — это не
-- свойство натальной карты: он зависит от года, и у одного человека их будет
-- ровно столько, сколько он проживёт. Хранить его в `charts.data` значило бы
-- переписывать карту каждый год — а карта, по которой человек заплатил, не
-- должна меняться.
--
-- Зачем `UNIQUE (chart_id, solar_year_start)`. Это тот же расчёт, сделанный
-- дважды: два параллельных `POST /solar` считают возврат независимо и обязаны
-- упереться в один и тот же момент. Индекс превращает это в одну строку и в
-- ответ «соляр на этот год уже есть», а не в два разбора за одно право.
--
-- Только добавления: ничего не удаляем, `NOT NULL` на существующие таблицы не
-- ставим. Единственная правка существующей таблицы — новая nullable-колонка
-- `reports.solar_return_id` (см. хвост файла).
CREATE TABLE IF NOT EXISTS solar_returns (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  chart_id             uuid NOT NULL REFERENCES charts (id) ON DELETE CASCADE,
  -- Начало года = момент возврата. Конец = момент **следующего** возврата
  -- минус микросекунда, а не «через 365 дней»: год между возвратами длиннее.
  solar_year_start     timestamptz NOT NULL,
  solar_year_end       timestamptz NOT NULL,
  -- Долготы без округления при чтении: `numeric` — потому что это градусы с
  -- допуском 0,0001, и `float8` тут дал бы «почти равно» вместо «равно».
  natal_sun_longitude  numeric NOT NULL,
  return_sun_longitude numeric NOT NULL,
  place_label          text,
  lat                  numeric,
  lon                  numeric,
  -- Признак «дома надёжны»: false — время рождения неизвестно, натальная
  -- долгота Солнца взята на полдень. Не ошибка расчёта, а честная оговорка.
  houses_reliable      boolean NOT NULL DEFAULT true,
  tz                   text,
  engine_version       text,
  -- Карта соляра целиком (в форме `charts.data`): по ней строятся колесо,
  -- PDF и карточка, и она же — то, что читал текст. Пересчитывать при выдаче
  -- нельзя: движок обновится, и проданный соляр разойдётся с картой.
  chart_data           jsonb,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solar_returns_year_order CHECK (solar_year_end > solar_year_start)
);

-- Один соляр на карту и год — и это же защита от двойного расчёта.
CREATE UNIQUE INDEX IF NOT EXISTS solar_returns_chart_year_uniq
  ON solar_returns (chart_id, solar_year_start);

-- «Мои соляры» и проверка владельца при чтении.
CREATE INDEX IF NOT EXISTS solar_returns_user_idx
  ON solar_returns (user_id, solar_year_start DESC);

-- Разбор года ссылается на свой соляр: текст обязан быть привязан к тем
-- числам, по которым он написан. `ON DELETE SET NULL` — чтобы удаление
-- соляра (например, каскад от карты) не уносило историю заказов.
ALTER TABLE reports
  ADD COLUMN IF NOT EXISTS solar_return_id uuid REFERENCES solar_returns (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS reports_solar_return_idx
  ON reports (solar_return_id)
  WHERE solar_return_id IS NOT NULL;

-- Один солярный год — не больше одного живого заказа. `reportForSolar` в
-- сервисе закрывает обычный повтор, но два одновременных запроса с **разными**
-- `Idempotency-Key` успевают оба увидеть «года нет» и оба создать строку: это
-- двойной текст и двойной расход у человека с правом «всё включено».
-- Частичный индекс делает гонку невозможной на уровне БД; провалившиеся и
-- возвращённые (`failed`, `refunded`) в индекс не входят — их пересборка
-- разрешена и бесплатна.
CREATE UNIQUE INDEX IF NOT EXISTS reports_solar_year_uniq
  ON reports (solar_return_id)
  WHERE solar_return_id IS NOT NULL
    AND status IN ('queued', 'planning', 'writing', 'ready');

COMMENT ON TABLE solar_returns IS
  'Момент возврата Солнца к натальной долготе и границы солярного года (итерация 48)';
COMMENT ON COLUMN solar_returns.houses_reliable IS
  'false — время рождения неизвестно: дома соляра посчитаны, но опираться на них нельзя';
COMMENT ON COLUMN reports.solar_return_id IS
  'Соляр, по которому написан разбор года (kind = solar); NULL у обычного разбора';
