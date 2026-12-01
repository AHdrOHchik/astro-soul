import type { AstroChartData, AstroSolar } from '../astro/astro.client';

/**
 * Факты соляра для промпта — `solar_facts` v1.0.
 *
 * Один блок на весь разбор года: он же идёт в план, и в каждую главу. Правила
 * те же, что у натального разбора (`top-factors.ts`):
 *
 *   1. В промпт попадают только числа движка и подписи планет. Дат рождения,
 *      места, имени и телеграм-идентификатора в блоке быть не может — по нему
 *      же считаются логи.
 *   2. Порядок строк фиксированный: одинаковая карта даёт одинаковый вход,
 *      поэтому промпт кэшируется и прогоны сравнимы по стоимости.
 *   3. Дома идут с оговоркой, когда время рождения неизвестно: `houses_reliable`
 *      остаётся в блоке, чтобы модель не строила на домах уверенных выводов.
 */

/** Версия блока. Пишется в промпт и в `reports.chart_facts_version`. */
export const SOLAR_FACTS_VERSION = 'solar_facts_v1.0';

/** Сколько аспектов к натальным планетам берём: по силе, сверху вниз. */
export const SOLAR_TOP_ASPECTS = 8;

/** Планеты, которые нужны тексту года: без Хирона и узлов. */
const TEXT_PLANETS = new Set([
  'sun',
  'moon',
  'mercury',
  'venus',
  'mars',
  'jupiter',
  'saturn',
  'uranus',
  'neptune',
  'pluto',
]);

function point(sign: string | undefined, degree: number, minute: number): string {
  const base = sign === undefined ? '—' : sign;
  return `${base} ${degree}°${String(minute).padStart(2, '0')}′`;
}

/** Строка окна года — по UTC-датам: это границы, а не «сезон настроения». */
function windowLine(solar: AstroSolar): string {
  const from = solar.solar_year_start.slice(0, 10);
  const to = solar.solar_year_end.slice(0, 10);
  return `year_window: ${from} — ${to}`;
}

/** Подтверждение расчёта: по этим числам видно, что соляр сошёлся. */
function checkLine(solar: AstroSolar): string {
  return [
    'sun_return_check:',
    `natal ${solar.natal_sun_longitude}`,
    `return ${solar.return_sun_longitude}`,
    `delta ${solar.delta_deg}`,
    `tolerance ${solar.tolerance_deg}`,
  ].join(' | ');
}

/**
 * Планеты натальной карты, которые чаще всего нужны для «что задевает» —
 * только для подписи в аспектах. Дома натальные даём лишь при известном
 * времени: иначе их просто нет.
 */
function natalLine(natalChart: AstroChartData['chart']): string {
  const planets = natalChart.planets
    .filter((planet) => TEXT_PLANETS.has(planet.key))
    .slice(0, 6)
    .map((planet) => {
      const house = planet.house === null ? '' : ` h${planet.house}`;
      return `${planet.name} ${point(planet.sign, planet.degree, planet.minute)}${house}`;
    });

  return `natal_anchors: ${planets.join(' | ')}`;
}

/** Аспекты соляра к натальным планетам. Орб — в градусах, как его считает движок. */
function aspectLines(solar: AstroSolar): string {
  if (solar.aspects_to_natal.length === 0) {
    return 'aspects_to_natal: нет мажорных аспектов соляра к натальным планетам';
  }

  const names = new Map<string, string>(
    solar.chart.chart.planets.map((planet) => [String(planet.key), planet.name]),
  );
  const top = solar.aspects_to_natal.slice(0, SOLAR_TOP_ASPECTS).map((aspect) => {
    const solarName = names.get(aspect.solar) ?? aspect.solar;
    const natalName = names.get(aspect.natal) ?? aspect.natal;
    return `${solarName} соляра — ${aspect.type_ru} — ${natalName} натальная, орб ${aspect.orb}`;
  });

  return `aspects_to_natal: ${top.join(' | ')}`;
}

/**
 * Полный блок фактов. `housesReliable === false` — это не «домов нет»: дома
 * посчитаны, неизвестно время рождения, и текст обязан это оговорить.
 */
export function solarFacts(solar: AstroSolar, natalChart: AstroChartData['chart']): string {
  const lines: string[] = [`solar_facts: ${SOLAR_FACTS_VERSION}`, windowLine(solar), checkLine(solar)];

  const sun = solar.chart.chart.planets.find((planet) => planet.key === 'sun');
  if (sun !== undefined) {
    const house = sun.house === null ? 'дом не рассчитан' : `дом соляра ${sun.house}`;
    lines.push(`solar_sun: ${point(sun.sign, sun.degree, sun.minute)} | ${house}`);
  }

  const asc = solar.chart.chart.asc;
  if (asc !== null) {
    lines.push(`solar_asc: ${point(asc.sign, asc.degree ?? 0, asc.minute ?? 0)}`);
  }

  const planets = solar.chart.chart.planets
    .filter((planet) => TEXT_PLANETS.has(planet.key) && planet.key !== 'sun')
    .map((planet) => {
      const house = planet.house === null ? '' : ` h${planet.house}`;
      const retro = planet.retrograde ? ' R' : '';
      return `${planet.name} ${point(planet.sign, planet.degree, planet.minute)}${house}${retro}`;
    });
  if (planets.length > 0) {
    lines.push(`solar_planets: ${planets.join(' | ')}`);
  }

  lines.push(aspectLines(solar));
  lines.push(natalLine(natalChart));
  lines.push(
    `houses_reliable: ${solar.houses_reliable ? 'true' : 'false'} | time_known: ${
      solar.natal_time_known ? 'true' : 'false'
    } | engine_mode: ${solar.engine_mode}`,
  );

  return lines.join('\n');
}

/**
 * Оговорка для текста при неизвестном времени рождения.
 *
 * Не «страховка на всякий случай»: с неизвестным временем натальная долгота
 * Солнца взята на полдень, поэтому и момент возврата может уехать на часы, и
 * натальные дома отсутствуют. Обещать по такой карте «работа в 10-м доме» —
 * значит выдать догадку за расчёт.
 */
export const SOLAR_UNKNOWN_TIME_CAVEAT =
  'Время рождения указано как неизвестное: дома посчитаны приблизительно, поэтому выводы по сферам жизни ограничены — надёжнее читать темы года, а не точные области.';

/** Сколько знаков фактов уходит в модель: нужно для оценки стоимости в логах. */
export function factsLength(facts: string): number {
  return facts.length;
}
