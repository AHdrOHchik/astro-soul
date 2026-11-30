"""Сайдкар: `POST /solar` — контракт ответа, честность флагов и детерминизм.

Числа здесь не пересчитываются: их проверяет `test_solar.py` на движке. Этот
файл отвечает за другое — что маршрут отдаёт ровно то, на что опирается API,
и что «время рождения неизвестно» видно в ответе, а не прячется.
"""

from __future__ import annotations

from fastapi.testclient import TestClient

from astro.service import app

client = TestClient(app)

BIRTH = {
    "birth_date": "1994-05-17",
    "birth_time": "14:20",
    "birth_place": {
        "name": "Тестоград",
        "region": None,
        "country": "RU",
        "lat": 55.7558,
        "lon": 37.6173,
        "tz": "Europe/Moscow",
    },
}

BIRTH_UNKNOWN_TIME = {**BIRTH, "birth_time": None, "time_precision": "unknown"}


def _chart(payload: dict[str, object]) -> dict[str, object]:
    response = client.post("/chart", json=payload)
    assert response.status_code == 200
    return response.json()


def test_solar_returns_year_bounds_longitudes_and_chart() -> None:
    response = client.post("/solar", json={"data": _chart(BIRTH), "year": 2026})

    assert response.status_code == 200
    body = response.json()

    assert set(body) >= {
        "deterministic",
        "solar_year_start",
        "solar_year_end",
        "return_utc",
        "return_local",
        "natal_sun_longitude",
        "return_sun_longitude",
        "delta_deg",
        "tolerance_deg",
        "houses_reliable",
        "natal_time_known",
        "place",
        "chart",
        "aspects_to_natal",
    }
    assert abs(body["delta_deg"]) <= body["tolerance_deg"]
    assert body["return_utc"] <= body["solar_year_end"]
    assert body["solar_year_start"] == body["return_utc"]
    assert body["return_utc"].endswith("Z")
    # Место соляра — место рождения, и подпись это подтверждает.
    assert body["place"]["label"] == "Тестоград, RU"
    assert body["place"]["tz"] == "Europe/Moscow"
    assert body["chart"]["chart"]["planets"]


def test_solar_response_is_byte_identical_on_repeat() -> None:
    data = _chart(BIRTH)
    first = client.post("/solar", json={"data": data, "year": 2026})
    second = client.post("/solar", json={"data": data, "year": 2026})

    assert first.status_code == 200
    assert first.content == second.content


def test_solar_without_year_is_refused() -> None:
    response = client.post("/solar", json={"data": _chart(BIRTH)})

    assert response.status_code == 422


def test_solar_in_year_of_birth_is_refused() -> None:
    response = client.post("/solar", json={"data": _chart(BIRTH), "year": 1994})

    assert response.status_code == 422
    assert "solar_failed" in response.json()["detail"]


def test_solar_without_birth_time_keeps_houses_but_marks_them_unreliable() -> None:
    response = client.post("/solar", json={"data": _chart(BIRTH_UNKNOWN_TIME), "year": 2026})

    assert response.status_code == 200
    body = response.json()

    assert body["natal_time_known"] is False
    assert body["houses_reliable"] is False
    # Дома построены — иначе флаг «ненадёжны» было бы не к чему привязать.
    assert body["chart"]["chart"]["asc"] is not None
    assert body["chart"]["chart"]["planets"][0]["house"] is not None


def test_solar_with_broken_chart_is_422_not_500() -> None:
    response = client.post("/solar", json={"data": {"chart": {}, "internal": {}}, "year": 2026})

    assert response.status_code == 422


def test_solar_keeps_engine_mode_of_natal() -> None:
    data = _chart(BIRTH)
    body = client.post("/solar", json={"data": data, "year": 2026}).json()

    assert body["engine_mode"] == data["internal"]["engine_mode"]
    assert body["engine_version"] == data["chart"]["engine_version"]
    # Соляр — та же система домов, что у натальной карты: смешивать нельзя.
    assert body["chart"]["internal"]["house_system"] == data["internal"]["house_system"]
