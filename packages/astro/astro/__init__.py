"""Астро-движок «Разбор личности».

Публичный API — имена из SPEC: `calcChart`, `transitsFor`, `llmContext`,
`renderWheel`, `hashInput`. Соляр (итерация 48) — `solarReturn`, `solarWindow`,
`solarChart`, `aspectsToNatal`; натальный расчёт они не меняют.
"""

from __future__ import annotations

from .engine import EngineConfigError, calcChart, hashInput, llmContext, transitsFor
from .solar import (
    SolarChart,
    SolarError,
    SolarReturn,
    aspectsToNatal,
    solarChart,
    solarReturn,
    solarWindow,
)
from .types import (
    Aspect,
    Balances,
    BirthInput,
    Chart,
    EngineMode,
    GeoPlace,
    PlanetPosition,
    TransitAspect,
    TransitReport,
)
from .wheel import renderWheel

__all__ = [
    "Aspect",
    "Balances",
    "BirthInput",
    "Chart",
    "EngineConfigError",
    "EngineMode",
    "GeoPlace",
    "PlanetPosition",
    "SolarChart",
    "SolarError",
    "SolarReturn",
    "TransitAspect",
    "TransitReport",
    "aspectsToNatal",
    "calcChart",
    "hashInput",
    "llmContext",
    "renderWheel",
    "solarChart",
    "solarReturn",
    "solarWindow",
    "transitsFor",
]

__version__ = "0.1.0"
