"""Соляр: момент, когда транзитное Солнце возвращается к натальному.

Определение одно и оно же в коде, тестах и документации: **соляр — это момент,
когда видимая геоцентрическая долгота Солнца равна натальной долготе Солнца**.
Год от этого момента до следующего такого же — «солярный год».

Три правила, ради которых модуль написан именно так:

1. **Долгота не пересчитывается.** Натальная долгота приходит снаружи — из уже
   сохранённой карты. Второго источника правды нет: если считать её здесь
   заново, соляр однажды разойдётся с картой, по которой человек заплатил.
2. **Тот же движок и те же флаги.** Солнце берётся через `_raw_position` из
   `engine.py` — теми же `FLG_SPEED | FLG_SWIEPH|FLG_MOSEPH`, что и натальная
   карта. Смешать видимую долготу с истинной или tropical с sidereal здесь
   нельзя by construction: другой функции для Солнца в пакете нет.
3. **Окно поиска — ±3 суток от дня рождения.** Солнце проходит ~0,9856° в
   сутки, поэтому корень один и он рядом с датой рождения. Поиск по всему году
   был бы и медленнее, и опаснее: на ±180° у функции появляется второй корень.

Момент возврата — **UTC**; местное время считается только для показа
(`instant_local`) и всегда по часовому поясу места расчёта, а не сервера.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from datetime import date as date_type
from typing import Final
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import swisseph as swe

from .constants import ASPECT_PLANETS, ASPECTS, ENGINE_VERSION
from .engine import (
    EngineConfigError,
    _configure_ephemeris,
    _julian_day,
    _local_moment,
    _raw_position,
    _resolve_mode,
    calcChart,
)
from .types import BirthInput, Chart, GeoPlace

#: Допуск приёмки, градусы: |долгота Солнца − натальная| ≤ 0,0001°.
SOLAR_TOLERANCE_DEG: Final[float] = 1e-4

#: Внутренний допуск поиска, градусы. В 100 раз строже приёмки — запас на
#: округление момента до микросекунды: 1 мкс = 1,1e-11°, но `revjul`
#: возвращает часы как double, и решение не должно стоять на самой границе.
_SOLVE_TOLERANCE_DEG: Final[float] = 1e-6

#: Полуширина окна поиска, сутки. Корень рядом с днём рождения.
SEARCH_WINDOW_DAYS: Final[float] = 3.0

#: Сколько шагов бисекции максимум: 6 суток до 1e-9 суток — это ~33 шага.
MAX_SOLVE_STEPS: Final[int] = 64

#: Средняя скорость Солнца, градусов в сутки. Только для первой оценки корня.
_MEAN_SUN_SPEED: Final[float] = 0.98564736

#: Сутки в тропическом году — оценка следующего возврата, не календарь.
_TROPICAL_YEAR_DAYS: Final[float] = 365.2422


class SolarError(ValueError):
    """Соляр посчитать нельзя: вход вне диапазона или корень не найден.

    Это не «плохая карта» и не повод подставить нули: молчаливый ноль в
    долготе дал бы правдоподобный, но чужой соляр.
    """


@dataclass(frozen=True, slots=True)
class SolarReturn:
    """Момент возврата Солнца и подтверждающая долгота.

    `sun_longitude` — долгота Солнца **в этот момент**, посчитанная заново от
    округлённого до микросекунды `instant_utc`. Она и есть подтверждение: по
    ней проверяется, что Δ к натальной ≤ `SOLAR_TOLERANCE_DEG`.
    """

    instant_utc: datetime
    natal_sun_longitude: float
    sun_longitude: float
    delta_deg: float
    steps: int
    engine_mode: str

    def to_dict(self) -> dict[str, object]:
        return {
            "instant_utc": _iso(self.instant_utc),
            "natal_sun_longitude": self.natal_sun_longitude,
            "return_sun_longitude": self.sun_longitude,
            "delta_deg": self.delta_deg,
            "steps": self.steps,
            "engine_mode": self.engine_mode,
        }


@dataclass(frozen=True, slots=True)
class SolarChart:
    """Солярная карта на момент возврата + границы солярного года.

    `houses_reliable = False` означает ровно одно: время рождения неизвестно,
    поэтому сама натальная долгота Солнца взята на полдень и момент возврата
    может уехать на несколько часов. Дома при этом **посчитаны** — по месту
    рождения и известному моменту возврата; ненадёжна связка с натальной
    сеткой домов, и текст обязан это оговорить.
    """

    chart: Chart
    return_instant_utc: datetime
    solar_year_start: datetime
    solar_year_end: datetime
    natal_sun_longitude: float
    return_sun_longitude: float
    delta_deg: float
    houses_reliable: bool
    natal_time_known: bool
    engine_version: str
    steps: int


def _iso(moment: datetime) -> str:
    return moment.astimezone(UTC).isoformat().replace("+00:00", "Z")


def _check_longitude(natal_sun_longitude: float) -> float:
    """Натальная долгота — обязана быть числом в [0, 360).

    `NaN` и `-1` — не «почти ноль»: это признак битого входа, и продолжать с
    ними значит выдать человеку соляр по чужой долготе.
    """
    # Строка «83.97» — это не число из БД, а чей-то JSON-костыль: принимать её
    # значит разрешить вторую форму входа, которую никто не проверяет.
    if isinstance(natal_sun_longitude, bool) or not isinstance(
        natal_sun_longitude, (int, float)
    ):
        raise SolarError(f"натальная долгота не число: {natal_sun_longitude!r}")

    value = float(natal_sun_longitude)

    if value != value:  # NaN
        raise SolarError("натальная долгота NaN")
    if value in (float("inf"), float("-inf")):
        raise SolarError("натальная долгота бесконечна")
    if value < 0 or value >= 360:
        raise SolarError(f"натальная долгота вне 0..360: {value}")
    return value


def _signed_diff(a: float, b: float) -> float:
    """Кратчайшая разница долгот в градусах, (−180, 180]."""
    return ((a - b + 180.0) % 360.0) - 180.0


def sunLongitude(jd: float, mode: str) -> float:
    """Видимая геоцентрическая долгота Солнца на юлианский день `jd`."""
    longitude, _speed = _raw_position(jd, swe.SUN, mode)  # type: ignore[arg-type]
    return longitude % 360.0


def _jd_from_utc(moment: datetime) -> float:
    """UTC → юлианский день **с микросекундами**.

    `_julian_day` из движка считает время по часам-минутам-секундам и теряет
    доли секунды: для натальной карты это ничто, а для подтверждения соляра —
    до 1,1e-5°, то есть десятая часть допуска. Поэтому здесь своя конверсия,
    а натальный расчёт не трогается.
    """
    seconds = moment.second + moment.microsecond / 1_000_000
    hours = moment.hour + moment.minute / 60 + seconds / 3600
    return swe.julday(moment.year, moment.month, moment.day, hours)


def _jd_to_utc(jd: float) -> datetime:
    """Юлианский день → UTC с точностью до микросекунды."""
    year, month, day, hours = swe.revjul(jd, swe.GREG_CAL)
    micros = round(hours * 3600 * 1_000_000)
    return datetime(year, month, day, tzinfo=UTC) + timedelta(microseconds=micros)


def _solve(jd_guess: float, natal_sun_longitude: float, mode: str) -> tuple[float, int]:
    """Бисекция на f(t) = долгота Солнца − натальная в окне ±3 суток.

    f монотонно растёт на окне (Солнце не разворачивается), поэтому корень один
    и бисекция сходится гарантированно. Обратная связь по `swe.Error` не нужна:
    Солнце в Moshier есть всегда, в отличие от Хирона.
    """

    def f(jd: float) -> float:
        return _signed_diff(sunLongitude(jd, mode), natal_sun_longitude)

    lo = jd_guess - SEARCH_WINDOW_DAYS
    hi = jd_guess + SEARCH_WINDOW_DAYS
    f_lo = f(lo)
    f_hi = f(hi)

    if f_lo > 0 or f_hi < 0:
        # Такого не бывает при попадании оценки в окно: это сигнал о битом
        # входе (долгота не та), а не о «неточности расчёта».
        raise SolarError(
            f"корень вне окна ±{SEARCH_WINDOW_DAYS} сут: f({lo:.3f})={f_lo:.6f}, "
            f"f({hi:.3f})={f_hi:.6f}"
        )

    for step in range(1, MAX_SOLVE_STEPS + 1):
        mid = (lo + hi) / 2
        f_mid = f(mid)
        if abs(f_mid) <= _SOLVE_TOLERANCE_DEG:
            return mid, step
        if f_mid < 0:
            lo = mid
        else:
            hi = mid
        if hi - lo < 1e-9:
            return mid, step

    raise SolarError("бисекция не сошлась за отведённые шаги")


def _return_near(
    start_utc: datetime, natal_sun_longitude: float, mode: str
) -> SolarReturn:
    """Решение от стартовой точки: оценка по средней скорости, потом бисекция."""
    jd_start = _julian_day(start_utc)
    shift = _signed_diff(sunLongitude(jd_start, mode), natal_sun_longitude) / _MEAN_SUN_SPEED
    jd_guess = jd_start + shift

    jd, steps = _solve(jd_guess, natal_sun_longitude, mode)

    # Округление до микросекунды меняет долготу на ~6e-9° — проверяем ещё раз,
    # уже по тому моменту, который уйдёт в БД и в ответ.
    instant = _jd_to_utc(jd)
    confirmed = sunLongitude(_jd_from_utc(instant), mode)
    delta = _signed_diff(confirmed, natal_sun_longitude)

    if abs(delta) > SOLAR_TOLERANCE_DEG:
        raise SolarError(
            f"подтверждение разошлось: Δ={delta:.8f}° > {SOLAR_TOLERANCE_DEG}°"
        )

    return SolarReturn(
        instant_utc=instant,
        natal_sun_longitude=natal_sun_longitude,
        sun_longitude=round(confirmed, 6),
        delta_deg=round(delta, 8),
        steps=steps,
        engine_mode=mode,
    )


def _anchor_date(year: int, birth_date: date_type) -> date_type:
    """День рождения в нужном году; 29 февраля в невисокосный год — 28-е.

    Сдвиг на сутки безопасен: окно поиска ±3 суток, а год между возвратами
    отличается от календарного на четверть суток — до границы запаса далеко.
    """
    try:
        return date_type(year, birth_date.month, birth_date.day)
    except ValueError:
        return date_type(year, birth_date.month, 28)


def solarReturn(
    natal_sun_longitude: float,
    birth_date: date_type,
    place: GeoPlace,
    *,
    year: int,
    engine: str | None = None,
) -> SolarReturn:
    """Момент возврата Солнца к натальной долготе в году `year` — **UTC**.

    `year` обязателен, и это не придирка: без него поиск от дня рождения
    находит сам момент рождения (долгота там равна натальной по определению) —
    то есть «соляр», равный натальной карте. Год выбирает вызывающая сторона,
    потому что часы — её дело, а у движка часов нет.

    Чистая функция: ни сети, ни БД, ни `now()`. Повторный вызов на тех же
    входах даёт тот же момент до микросекунды, поэтому его можно сверять в
    тестах и логах.

    Стартовая точка — полдень дня рождения **в поясе места рождения**: это
    единственное «место» в расчёте, и оно всегда место рождения, а не текущий
    город (решение продукта: соляр считается там, где человек родился).
    """
    longitude = _check_longitude(natal_sun_longitude)
    mode = _resolve_mode(engine)
    _configure_ephemeris(mode)

    if not isinstance(birth_date, date_type):
        raise SolarError(f"дата рождения не date: {birth_date!r}")
    if not isinstance(year, int) or isinstance(year, bool):
        raise SolarError(f"год не целое число: {year!r}")
    if year <= birth_date.year:
        raise SolarError(
            f"год соляра {year} не позже года рождения {birth_date.year}: "
            "возврат в год рождения — это сама натальная карта"
        )

    noon = BirthInput(
        date=_anchor_date(year, birth_date), time=None, place=place, time_precision="unknown"
    )
    try:
        start_utc = _local_moment(noon).astimezone(UTC)
    except EngineConfigError as error:
        raise SolarError(str(error)) from error

    return _return_near(start_utc, longitude, mode)


def solarWindow(
    natal_sun_longitude: float,
    birth_date: date_type,
    place: GeoPlace,
    *,
    year: int,
    engine: str | None = None,
) -> tuple[SolarReturn, datetime]:
    """Возврат этого года и **начало следующего** солярного года.

    Следующий корень ищется от `instant + тропический год`, а не сложением
    календарного года: 29 февраля и 31 декабря тогда не «перепрыгивают» год,
    и границы окна остаются ровно между двумя возвратами Солнца.
    """
    current = solarReturn(natal_sun_longitude, birth_date, place, year=year, engine=engine)
    following = _return_near(
        current.instant_utc + timedelta(days=_TROPICAL_YEAR_DAYS),
        current.natal_sun_longitude,
        current.engine_mode,
    )

    if following.instant_utc <= current.instant_utc:  # pragma: no cover — защита от регрессии
        raise SolarError("следующий возврат раньше текущего")

    return current, following.instant_utc


def solarChart(natal: Chart, *, year: int, engine: str | None = None) -> SolarChart:
    """Солярная карта: карта на момент возврата, посчитанная тем же движком.

    Место расчёта — **место рождения из натальной карты**. Подставлять текущий
    город нельзя: дома соляра зависят от широты места, и «соляр по текущему
    городу» — это другой соляр.

    Время рождения неизвестно → карта всё равно строится (дома и Асцендент
    считаются на момент возврата в месте рождения), но `houses_reliable=False`:
    сама натальная долгота Солнца взята на полдень, и возврат может уехать на
    несколько часов. Это оговорка для текста, а не повод не считать.
    """
    try:
        natal_sun = natal.planet("sun").longitude
        birth_date = natal.birth.date
        place = natal.birth.place
    except (KeyError, AttributeError) as error:
        raise SolarError(f"в натальной карте нет Солнца: {error}") from error

    resolved = engine if engine is not None else natal.engine_mode
    current, next_instant = solarWindow(
        natal_sun, birth_date, place, year=year, engine=resolved
    )

    try:
        tzinfo = ZoneInfo(place.tz)
    except (ZoneInfoNotFoundError, ValueError) as error:
        raise SolarError(f"неизвестный часовой пояс: {place.tz!r}") from error

    # Момент возврата известен с точностью до микросекунды, поэтому вход движка
    # для соляра — «точное» время в месте рождения. Дату берём из самого
    # момента, а не из дня рождения: високосный сдвиг не должен теряться.
    local = current.instant_utc.astimezone(tzinfo)
    birth = BirthInput(
        date=local.date(),
        time=local.timetz().replace(tzinfo=None),
        place=place,
        time_precision="exact",
    )

    try:
        chart = calcChart(birth, engine=resolved)
    except EngineConfigError as error:
        raise SolarError(str(error)) from error

    return SolarChart(
        chart=chart,
        return_instant_utc=current.instant_utc,
        solar_year_start=current.instant_utc,
        solar_year_end=next_instant - timedelta(microseconds=1),
        natal_sun_longitude=current.natal_sun_longitude,
        return_sun_longitude=current.sun_longitude,
        delta_deg=current.delta_deg,
        houses_reliable=natal.birth.time_known,
        natal_time_known=natal.birth.time_known,
        engine_version=ENGINE_VERSION,
        steps=current.steps,
    )


def aspectsToNatal(
    solar: Chart, natal: Chart, *, limit: int = 12
) -> tuple[dict[str, object], ...]:
    """Аспекты планет соляра к натальным планетам (соединение Солнце-Солнце — нет).

    Орб — натальный (`ASPECTS`), а не транзитный: солярная карта читается как
    карта года, а не как «сегодня». Правило «планета в доме» и сетка домов
    тоже натальные — их считает `house_of` в API и в отчёте.
    """
    if limit <= 0:
        return ()

    natal_by_key = {planet.key: planet for planet in natal.planets}
    solar_by_key = {planet.key: planet for planet in solar.planets}
    orbs = {type_en: orb for type_en, _ru, _angle, orb, _weight in ASPECTS}

    result: list[dict[str, object]] = []
    for solar_key in ASPECT_PLANETS:
        solar_planet = solar_by_key.get(solar_key)
        if solar_planet is None:
            continue
        for natal_key in ASPECT_PLANETS:
            natal_planet = natal_by_key.get(natal_key)
            if natal_planet is None:
                continue
            # Солнце соляра всегда в соединении с Солнцем натальным: это
            # определение соляра, а не аспект года.
            if solar_key == "sun" and natal_key == "sun":
                continue
            diff = abs(solar_planet.longitude - natal_planet.longitude) % 360
            diff = min(diff, 360 - diff)
            for type_en, type_ru, angle, default_orb, weight in ASPECTS:
                orb = orbs.get(type_en, default_orb)
                delta = abs(diff - angle)
                if delta > orb:
                    continue
                result.append(
                    {
                        "solar": solar_key,
                        "natal": natal_key,
                        "type": type_en,
                        "type_ru": type_ru,
                        "orb": round(delta, 2),
                        "strength": round(weight * (1 - delta / orb), 3),
                    }
                )
                break

    result.sort(
        key=lambda item: (
            -float(item["strength"]),
            float(item["orb"]),
            str(item["solar"]),
            str(item["natal"]),
        )
    )
    return tuple(result[:limit])
