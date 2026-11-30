/**
 * Эталонный соляр из настоящего движка (`packages/astro`, `POST /solar`),
 * а не выдуманные углы: дата возврата, долготы и аспекты — те же числа, что
 * отдаёт Python. Пересобрать: `POST /chart` → `POST /solar` к сайдкару.
 *
 * Отличие от живого ответа одно и названо явно: **календарные границы года**
 * подставляет подмена (`fake-astro.ts`), сдвигая их на запрошенный год.
 * Иначе тест «текущий солярный год» зависел бы от даты прогона: после
 * 17.05.2027 фикстура перестала бы быть текущей.
 */
export const solarPayload = {
  "deterministic": true,
  "solar_year_start": "2026-05-17T04:12:38.947228Z",
  "solar_year_end": "2027-05-17T09:49:39.788021Z",
  "return_utc": "2026-05-17T04:12:38.947228Z",
  "return_local": "2026-05-17T07:12:38.947228+03:00",
  "natal_sun_longitude": 56.2907,
  "return_sun_longitude": 56.2907,
  "delta_deg": -4.1e-7,
  "tolerance_deg": 0.0001,
  "steps": 20,
  "houses_reliable": true,
  "natal_time_known": true,
  "engine_version": "1.1.0",
  "engine_mode": "fallback",
  "place": {
    "label": "Москва, RU",
    "name": "Москва",
    "region": null,
    "country": "RU",
    "lat": 55.7558,
    "lon": 37.6173,
    "tz": "Europe/Moscow"
  },
  "chart": {
    "chart": {
      "birth": {
        "date": "2026-05-17",
        "time": "07:12",
        "time_known": true,
        "time_precision": "exact",
        "place": {
          "name": "Москва",
          "region": null,
          "country": "RU",
          "lat": 55.7558,
          "lon": 37.6173,
          "tz": "Europe/Moscow"
        }
      },
      "asc": {
        "sign": "Рак",
        "degree": 12,
        "minute": 45
      },
      "mc": {
        "sign": "Рыбы",
        "degree": 3,
        "minute": 45
      },
      "planets": [
        {
          "key": "sun",
          "name": "Солнце",
          "sign": "Телец",
          "degree": 26,
          "minute": 17,
          "house": 11,
          "retrograde": false
        },
        {
          "key": "moon",
          "name": "Луна",
          "sign": "Близнецы",
          "degree": 1,
          "minute": 10,
          "house": 12,
          "retrograde": false
        },
        {
          "key": "mercury",
          "name": "Меркурий",
          "sign": "Телец",
          "degree": 29,
          "minute": 26,
          "house": 11,
          "retrograde": false
        },
        {
          "key": "venus",
          "name": "Венера",
          "sign": "Близнецы",
          "degree": 27,
          "minute": 46,
          "house": 12,
          "retrograde": false
        },
        {
          "key": "mars",
          "name": "Марс",
          "sign": "Овен",
          "degree": 28,
          "minute": 40,
          "house": 11,
          "retrograde": false
        },
        {
          "key": "jupiter",
          "name": "Юпитер",
          "sign": "Рак",
          "degree": 21,
          "minute": 25,
          "house": 1,
          "retrograde": false
        },
        {
          "key": "saturn",
          "name": "Сатурн",
          "sign": "Овен",
          "degree": 10,
          "minute": 52,
          "house": 11,
          "retrograde": false
        },
        {
          "key": "uranus",
          "name": "Уран",
          "sign": "Близнецы",
          "degree": 1,
          "minute": 12,
          "house": 12,
          "retrograde": false
        },
        {
          "key": "neptune",
          "name": "Нептун",
          "sign": "Овен",
          "degree": 3,
          "minute": 44,
          "house": 10,
          "retrograde": false
        },
        {
          "key": "pluto",
          "name": "Плутон",
          "sign": "Водолей",
          "degree": 5,
          "minute": 29,
          "house": 8,
          "retrograde": true
        },
        {
          "key": "node",
          "name": "Узел",
          "sign": "Рыбы",
          "degree": 5,
          "minute": 16,
          "house": 10,
          "retrograde": true
        }
      ],
      "houses": [
        {
          "house": 1,
          "sign": "Рак",
          "degree": 12
        },
        {
          "house": 2,
          "sign": "Рак",
          "degree": 26
        },
        {
          "house": 3,
          "sign": "Лев",
          "degree": 12
        },
        {
          "house": 4,
          "sign": "Дева",
          "degree": 3
        },
        {
          "house": 5,
          "sign": "Весы",
          "degree": 7
        },
        {
          "house": 6,
          "sign": "Скорпион",
          "degree": 29
        },
        {
          "house": 7,
          "sign": "Козерог",
          "degree": 12
        },
        {
          "house": 8,
          "sign": "Козерог",
          "degree": 26
        },
        {
          "house": 9,
          "sign": "Водолей",
          "degree": 12
        },
        {
          "house": 10,
          "sign": "Рыбы",
          "degree": 3
        },
        {
          "house": 11,
          "sign": "Овен",
          "degree": 7
        },
        {
          "house": 12,
          "sign": "Телец",
          "degree": 29
        }
      ],
      "aspects": [
        {
          "a": "moon",
          "b": "uranus",
          "type": "conjunction",
          "orb": 0.04,
          "strength": 0.995
        },
        {
          "a": "moon",
          "b": "mercury",
          "type": "conjunction",
          "orb": 1.73,
          "strength": 0.784
        },
        {
          "a": "mercury",
          "b": "uranus",
          "type": "conjunction",
          "orb": 1.77,
          "strength": 0.779
        },
        {
          "a": "sun",
          "b": "mercury",
          "type": "conjunction",
          "orb": 3.14,
          "strength": 0.607
        },
        {
          "a": "sun",
          "b": "moon",
          "type": "conjunction",
          "orb": 4.87,
          "strength": 0.391
        },
        {
          "a": "venus",
          "b": "mars",
          "type": "sextile",
          "orb": 0.91,
          "strength": 0.386
        },
        {
          "a": "sun",
          "b": "uranus",
          "type": "conjunction",
          "orb": 4.91,
          "strength": 0.386
        },
        {
          "a": "neptune",
          "b": "pluto",
          "type": "sextile",
          "orb": 1.76,
          "strength": 0.28
        },
        {
          "a": "uranus",
          "b": "pluto",
          "type": "trine",
          "orb": 4.28,
          "strength": 0.229
        },
        {
          "a": "moon",
          "b": "pluto",
          "type": "trine",
          "orb": 4.32,
          "strength": 0.224
        },
        {
          "a": "uranus",
          "b": "neptune",
          "type": "sextile",
          "orb": 2.53,
          "strength": 0.184
        },
        {
          "a": "moon",
          "b": "neptune",
          "type": "sextile",
          "orb": 2.57,
          "strength": 0.179
        },
        {
          "a": "saturn",
          "b": "neptune",
          "type": "conjunction",
          "orb": 7.15,
          "strength": 0.107
        },
        {
          "a": "venus",
          "b": "neptune",
          "type": "square",
          "orb": 5.96,
          "strength": 0.005
        }
      ],
      "balances": {
        "elements": {
          "fire": 25,
          "earth": 25,
          "air": 41.7,
          "water": 8.3
        },
        "modalities": {
          "cardinal": 33.3,
          "fixed": 33.3,
          "mutable": 33.3
        }
      },
      "engine_version": "1.1.0",
      "omitted_planets": [
        "chiron"
      ]
    },
    "internal": {
      "planets": [
        {
          "key": "sun",
          "longitude": 56.2907,
          "speed": 0.9642
        },
        {
          "key": "moon",
          "longitude": 61.1602,
          "speed": 15.2436
        },
        {
          "key": "mercury",
          "longitude": 59.4331,
          "speed": 2.1847
        },
        {
          "key": "venus",
          "longitude": 87.7631,
          "speed": 1.1971
        },
        {
          "key": "mars",
          "longitude": 28.6745,
          "speed": 0.7543
        },
        {
          "key": "jupiter",
          "longitude": 111.4129,
          "speed": 0.1685
        },
        {
          "key": "saturn",
          "longitude": 10.8733,
          "speed": 0.1
        },
        {
          "key": "uranus",
          "longitude": 61.1995,
          "speed": 0.0583
        },
        {
          "key": "neptune",
          "longitude": 3.7256,
          "speed": 0.0258
        },
        {
          "key": "pluto",
          "longitude": 305.4836,
          "speed": -0.0048
        },
        {
          "key": "node",
          "longitude": 335.2697,
          "speed": -0.1795
        }
      ],
      "houses": [
        102.7494,
        116.3643,
        132.1783,
        153.7538,
        187.8191,
        239.4527,
        282.7494,
        296.3643,
        312.1783,
        333.7538,
        7.8191,
        59.4527
      ],
      "asc": 102.7494,
      "mc": 333.7538,
      "engine_mode": "fallback",
      "house_system": "placidus"
    },
    "input_hash": "sha256:868ae5cbfdc89ee7e34249dff507f516d9dd8abad545b416c5c8659ef1060bdf",
    "omitted_planets": [
      "chiron"
    ]
  },
  "aspects_to_natal": [
    {
      "solar": "sun",
      "natal": "pluto",
      "type": "opposition",
      "type_ru": "оппозиция",
      "orb": 0.41,
      "strength": 0.847
    },
    {
      "solar": "sun",
      "natal": "uranus",
      "type": "trine",
      "type_ru": "трин",
      "orb": 0.06,
      "strength": 0.792
    },
    {
      "solar": "venus",
      "natal": "venus",
      "type": "conjunction",
      "type_ru": "соединение",
      "orb": 2.13,
      "strength": 0.734
    },
    {
      "solar": "jupiter",
      "natal": "neptune",
      "type": "opposition",
      "type_ru": "оппозиция",
      "orb": 1.81,
      "strength": 0.667
    },
    {
      "solar": "mercury",
      "natal": "sun",
      "type": "conjunction",
      "type_ru": "соединение",
      "orb": 3.14,
      "strength": 0.607
    },
    {
      "solar": "saturn",
      "natal": "moon",
      "type": "trine",
      "type_ru": "трин",
      "orb": 1.76,
      "strength": 0.565
    },
    {
      "solar": "mars",
      "natal": "mars",
      "type": "conjunction",
      "type_ru": "соединение",
      "orb": 3.58,
      "strength": 0.552
    },
    {
      "solar": "mercury",
      "natal": "pluto",
      "type": "opposition",
      "type_ru": "оппозиция",
      "orb": 2.73,
      "strength": 0.549
    },
    {
      "solar": "pluto",
      "natal": "jupiter",
      "type": "square",
      "type_ru": "квадрат",
      "orb": 2.19,
      "strength": 0.539
    },
    {
      "solar": "mars",
      "natal": "uranus",
      "type": "square",
      "type_ru": "квадрат",
      "orb": 2.44,
      "strength": 0.504
    },
    {
      "solar": "sun",
      "natal": "neptune",
      "type": "trine",
      "type_ru": "трин",
      "orb": 3.07,
      "strength": 0.391
    },
    {
      "solar": "moon",
      "natal": "sun",
      "type": "conjunction",
      "type_ru": "соединение",
      "orb": 4.87,
      "strength": 0.391
    }
  ]
} as const;
