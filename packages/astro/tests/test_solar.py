"""Соляр: момент возврата Солнца, границы года и солярная карта.

Проверки — по приёмке round 48:

* три известные даты дают возврат внутри окна ±3 суток от дня рождения, а
  подтверждающая долгота совпадает с натальной в пределах 0,0001°;
* повторный вызов на тех же входах даёт **тот же** инстант (функция чистая);
* 29 февраля и 31 декабря не «перепрыгивают» год;
* `NaN`, `inf` и долгота вне `0..360` — ошибка, а не молчаливый ноль;
* солярная карта строится тем же движком, дома считаются по месту рождения,
  а `houses_reliable` честно отражает неизвестное время рождения.
"""

from __future__ import annotations

import math
from datetime import UTC, date, datetime, time, timedelta

import pytest

from astro import BirthInput, GeoPlace, calcChart
from astro.solar import (
    SEARCH_WINDOW_DAYS,
    SOLAR_TOLERANCE_DEG,
    SolarError,
    aspectsToNatal,
    solarChart,
    solarReturn,
    solarWindow,
)

MOSCOW = GeoPlace(name="Тестоград", country="RU", lat=55.7558, lon=37.6173, tz="Europe/Moscow")

#: Три даты из разных десятилетий и сезонов: бисекция не должна зависеть от
#: того, в какой четверти орбиты Солнце.
KNOWN_DATES = (date(1990, 6, 15), date(2003, 1, 8), date(2019, 11, 30))


def _natal(day: date, *, birth_time: time | None = None):
    return calcChart(BirthInput(date=day, time=birth_time, place=MOSCOW))


SOLAR_YEARS = (1991, 2004, 2020)


def test_returns_happen_near_birthday_and_confirm_longitude() -> None:
    for day, year in zip(KNOWN_DATES, SOLAR_YEARS, strict=True):
        natal = _natal(day)
        result = solarReturn(natal.planet("sun").longitude, day, MOSCOW, year=year)

        assert abs(result.delta_deg) <= SOLAR_TOLERANCE_DEG, (day, year)
        assert abs(result.instant_utc - datetime(year, day.month, day.day, tzinfo=UTC)) <= (
            timedelta(days=SEARCH_WINDOW_DAYS)
        ), (day, year)
        # Момент в UTC, а не «наивный» и не в поясе сервера.
        assert result.instant_utc.tzinfo is not None
        assert result.instant_utc.utcoffset() == timedelta(0)


def test_repeat_call_is_identical_to_the_microsecond() -> None:
    day = date(1990, 6, 15)
    natal = _natal(day)
    first = solarReturn(natal.planet("sun").longitude, day, MOSCOW, year=2026)
    second = solarReturn(natal.planet("sun").longitude, day, MOSCOW, year=2026)

    assert first.instant_utc == second.instant_utc
    assert first.sun_longitude == second.sun_longitude
    assert first.delta_deg == second.delta_deg


def test_leap_day_does_not_jump_a_year() -> None:
    day = date(2000, 2, 29)
    natal = _natal(day)
    result = solarReturn(natal.planet("sun").longitude, day, MOSCOW, year=2004)

    assert result.instant_utc.year == 2004
    assert abs((result.instant_utc - datetime(2004, 2, 29, tzinfo=UTC)).days) <= SEARCH_WINDOW_DAYS
    assert abs(result.delta_deg) <= SOLAR_TOLERANCE_DEG


def test_birthday_before_utc_new_year_midnight_stays_in_its_year() -> None:
    day = date(1999, 12, 31)
    natal = _natal(day)
    result = solarReturn(natal.planet("sun").longitude, day, MOSCOW, year=2025)

    assert result.instant_utc.year == 2025
    assert abs(result.delta_deg) <= SOLAR_TOLERANCE_DEG


def test_window_ends_at_the_next_return() -> None:
    day = date(1990, 6, 15)
    natal = _natal(day)
    start, end = solarWindow(natal.planet("sun").longitude, day, MOSCOW, year=2026)

    assert end > start.instant_utc
    # Год между двумя возвратами — тропический, а не календарный.
    assert abs((end - start.instant_utc) - timedelta(days=365.2422)) <= timedelta(days=1)


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf"), -1.0, 360.0, 400.0])
def test_broken_natal_longitude_is_an_error_not_a_zero(value: float) -> None:
    with pytest.raises(SolarError):
        solarReturn(value, date(1990, 6, 15), MOSCOW, year=2026)


def test_non_numeric_longitude_is_an_error() -> None:
    with pytest.raises(SolarError):
        solarReturn("83.97", date(1990, 6, 15), MOSCOW, year=2026)  # type: ignore[arg-type]


def test_unknown_timezone_is_an_error() -> None:
    broken = GeoPlace(name="Нигде", country="ZZ", lat=0.0, lon=0.0, tz="Mars/Olympus")
    with pytest.raises(SolarError):
        solarReturn(83.97, date(1990, 6, 15), broken, year=2026)


def test_solar_chart_keeps_engine_and_settings_of_natal() -> None:
    natal = _natal(date(1990, 6, 15), birth_time=time(14, 20))
    solar = solarChart(natal, year=2026)
    solar_chart = solar.chart

    assert solar_chart.engine_mode == natal.engine_mode
    assert solar_chart.house_system == natal.house_system
    assert solar_chart.omitted_planets == natal.omitted_planets
    assert solar_chart.houses is not None
    # Место соляра — место рождения, а не «текущий город».
    assert solar_chart.birth.place == natal.birth.place
    assert solar.houses_reliable is True


def test_solar_chart_is_built_even_when_birth_time_is_unknown() -> None:
    natal = _natal(date(1990, 6, 15))
    assert natal.birth.time_known is False

    solar = solarChart(natal, year=2026)

    assert solar.houses_reliable is False
    assert solar.natal_time_known is False
    assert solar.chart.houses is not None
    assert solar.chart.asc is not None
    assert solar.chart.planet("sun").house is not None


def test_solar_sun_sits_in_a_house_of_the_solar_chart() -> None:
    natal = _natal(date(1990, 6, 15), birth_time=time(14, 20))
    solar = solarChart(natal, year=2026)

    house = solar.chart.planet("sun").house
    assert house is not None and 1 <= house <= 12
    assert solar.return_sun_longitude == pytest.approx(solar.natal_sun_longitude, abs=SOLAR_TOLERANCE_DEG)


def test_aspects_to_natal_skip_the_trivial_sun_conjunction() -> None:
    natal = _natal(date(1990, 6, 15), birth_time=time(14, 20))
    solar = solarChart(natal, year=2026)
    aspects = aspectsToNatal(solar.chart, natal)

    assert all(not (item["solar"] == "sun" and item["natal"] == "sun") for item in aspects)
    strengths = [float(item["strength"]) for item in aspects]
    assert strengths == sorted(strengths, reverse=True)


def test_aspects_to_natal_respect_the_limit() -> None:
    natal = _natal(date(1990, 6, 15), birth_time=time(14, 20))
    solar = solarChart(natal, year=2026)

    assert len(aspectsToNatal(solar.chart, natal, limit=3)) <= 3
    assert aspectsToNatal(solar.chart, natal, limit=0) == ()


def test_delta_is_small_for_many_dates() -> None:
    """Свойство, а не пример: допуск держится на всём диапазоне дат."""
    for birth_year in (1970, 1985, 2000, 2015, 2026):
        for month, day in ((1, 1), (3, 21), (7, 4), (10, 12), (12, 31)):
            birthday = date(birth_year, month, day)
            natal = _natal(birthday)
            result = solarReturn(
                natal.planet("sun").longitude, birthday, MOSCOW, year=birth_year + 1
            )
            assert abs(result.delta_deg) <= SOLAR_TOLERANCE_DEG, birthday
            assert not math.isnan(result.delta_deg)


def test_leap_day_birthday_in_a_common_year_anchors_on_feb_28() -> None:
    """29 февраля есть не в каждом году: якорь — 28-е, корень рядом."""

    leap = _natal(date(2000, 2, 29))
    result = solarReturn(leap.planet("sun").longitude, date(2000, 2, 29), MOSCOW, year=2027)

    assert abs(result.delta_deg) <= SOLAR_TOLERANCE_DEG
    assert abs(result.instant_utc - datetime(2027, 2, 28, tzinfo=UTC)) <= timedelta(days=3)


def test_year_of_birth_is_refused() -> None:
    """Соляр «в год рождения» — это натальная карта, а не год."""

    with pytest.raises(SolarError):
        solarReturn(83.97, date(1990, 6, 15), MOSCOW, year=1990)
