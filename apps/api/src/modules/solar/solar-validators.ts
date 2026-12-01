import { forbiddenTopicIn, SERVICE_TERMS, splitParagraphs, topWordShare } from '../reports/validators';

/**
 * Валидаторы годового разбора — `solar_structure_v1.0`.
 *
 * Натальные правила сюда не переиспользуются целиком, и это осознанно:
 *
 *   • `HOUSE_REF_HARD` natal-разбора запрещает упоминать дома (у человека без
 *     времени рождения их нет, и в персональном разборе это жаргон). Соляр
 *     без домов не существует — в нём дом Солнца и есть главный фактор года.
 *     Поэтому здесь дома разрешены, а при `housesReliable: false` наоборот
 *     запрещены **числовые** домы: «в 10-м доме» звучит как расчёт, которого
 *     нет.
 *   • Запрещённые темы (`forbiddenTopicIn`) берутся из natal-валидаторов
 *     как есть: список живёт в одном месте, и обходной копии быть не должно.
 *
 * Границы объёма — из задания round 48: годовой текст короче natal-разбора,
 * потому что тем в нём не семь, а четыре плюс итог.
 */

export type SolarSectionKey =
  | 'year_core'
  | 'year_work'
  | 'year_relations'
  | 'year_energy'
  | 'year_summary';

export interface SolarRange {
  readonly key: SolarSectionKey;
  readonly title: string;
  readonly min: number;
  readonly max: number;
}

/** Порядок глав фиксирован: он же порядок в ответе и в PDF. */
export const SOLAR_SECTIONS: readonly SolarSectionKey[] = [
  'year_core',
  'year_work',
  'year_relations',
  'year_energy',
  'year_summary',
];

/** Содержательные главы: у них проверяется объём и абзацы как у обычных. */
export const SOLAR_CONTENT_SECTIONS: readonly SolarSectionKey[] = SOLAR_SECTIONS.filter(
  (key) => key !== 'year_summary',
);

export const SOLAR_RANGES: readonly SolarRange[] = [
  { key: 'year_core', title: 'Главная тема года', min: 900, max: 1_400 },
  { key: 'year_work', title: 'Дело и деньги', min: 800, max: 1_200 },
  { key: 'year_relations', title: 'Отношения и люди', min: 800, max: 1_200 },
  { key: 'year_energy', title: 'Ресурс и ритм', min: 700, max: 1_100 },
  { key: 'year_summary', title: 'Итог: на что опираться', min: 400, max: 700 },
];

export const SOLAR_SECTION_TITLES: Readonly<Record<SolarSectionKey, string>> = Object.fromEntries(
  SOLAR_RANGES.map((range) => [range.key, range.title]),
) as Readonly<Record<SolarSectionKey, string>>;

/** Коды предупреждений, которые видит контракт. Совпадают с natal-списком. */
export const SOLAR_CONTRACT_WARNINGS = ['trimmed', 'paragraphs', 'repeats', 'format'] as const;

/** Абзацы: у главы года 3–6, у итога 2–4. */
export const SOLAR_PARAGRAPHS: Readonly<Record<SolarSectionKey, readonly [number, number]>> = {
  year_core: [3, 6],
  year_work: [3, 6],
  year_relations: [3, 6],
  year_energy: [3, 6],
  year_summary: [2, 4],
};

export const SOLAR_SENTENCES: readonly [number, number] = [2, 4];

/** Доля самого частого слова: у года темы повторяются чаще, поэтому 15 %. */
export const SOLAR_WORD_SHARE_LIMIT = 0.15;

/** Минимум знаков, при котором «коротко» уже можно принять (как у natal). */
export const SOLAR_ACCEPT_MIN_CHARS = 600;

const FORMAT = {
  h1: /^#\s/m,
  table: /\|/,
  link: /https?:|]\(/i,
  html: /<[a-z]/i,
  listMarker: /^[-*•]\s/m,
} as const;

/** «вы» в любом регистре: годовой текст тоже на «ты». */
const SECOND_PERSON_PLURAL = /(?<![\p{L}\p{N}])(?:вы|ваш[\p{L}]*|вас|вами)(?![\p{L}\p{N}])/iu;

/** Отсылки к интерфейсу и к самому продукту: текст читается и в PDF. */
const UI_REFERENCE = /нажм[\p{L}]*|свайп[\p{L}]*|тап[\p{L}]*|экран[\p{L}]*|кнопк[\p{L}]*/iu;

/**
 * Обещанное событие и срок. Natal-список ловит «к концу года», но годовой
 * разбор тянет к конкретике сильнее: «в марте», «летом», «через полгода»,
 * «обязательно», «тебя ждёт». Это отдельный список — не потому, что natal
 * правил мало, а потому, что здесь цена ошибки выше: человек читает текст
 * как обещание на год.
 */
const PROMISED_EVENTS: readonly { readonly rule: string; readonly pattern: RegExp }[] = [
  {
    rule: 'promised_event',
    pattern:
      /обязательно\s+(?:произойдёт|случится|будет)|точно\s+(?:произойдёт|случится|будет)|тебя\s+ждёт|гарантир[\p{L}]*/iu,
  },
  {
    rule: 'dates',
    pattern:
      /(?<![\p{L}\p{N}])в\s+(?:январе|феврале|марте|апреле|мае|июне|июле|августе|сентябре|октябре|ноябре|декабре)|(?<![\p{L}\p{N}])весной|(?<![\p{L}\p{N}])летом|(?<![\p{L}\p{N}])осенью|(?<![\p{L}\p{N}])зимой|к\s+концу\s+года|через\s+(?:месяц|полгода|год|неделю)/iu,
  },
];

/** Планеты, которые текст года обязан назвать хотя бы раз. */
const PLANET_WORDS: readonly RegExp[] = [
  /солнц/iu,
  /лун/iu,
  /меркури/iu,
  /венер/iu,
  /марс/iu,
  /юпитер/iu,
  /сатурн/iu,
  /уран/iu,
  /нептун/iu,
  /плутон/iu,
];

/** Числовой дом: «в 10-м доме». При неизвестном времени — запрещено. */
const NUMERIC_HOUSE = /(?<![\p{L}\p{N}])(?:[1-9]|1[0-2])(?:-?(?:й|м|го|ой))\s+дом|дом[\p{L}]*\s*(?:№\s*)?(?:[1-9]|1[0-2])(?!\d)/iu;

export type LengthVerdict = 'ok' | 'too_short' | 'too_long';

export interface SolarFailure {
  readonly rule: string;
  readonly detail: string;
}

export interface SolarWarning {
  readonly code: string;
  readonly detail?: string;
}

export interface SolarCheck {
  readonly chars: number;
  readonly verdict: LengthVerdict;
  readonly failures: readonly SolarFailure[];
  readonly warnings: readonly SolarWarning[];
  readonly checks: Readonly<Record<string, 'ok' | 'fail'>>;
}

export interface ValidateOptions {
  readonly housesReliable: boolean;
  /** Уже написанные главы: зачины не должны повторяться. */
  readonly previous?: readonly string[];
}

function rangeOf(key: SolarSectionKey): SolarRange {
  const range = SOLAR_RANGES.find((item) => item.key === key);
  if (range === undefined) {
    throw new Error(`solar: неизвестная глава ${key}`);
  }
  return range;
}

function sentenceCount(paragraph: string): number {
  return paragraph.split(/(?<=[.!?…])\s+/u).filter((part) => part.trim() !== '').length;
}

function firstWords(text: string, count: number): string {
  return text
    .trim()
    .split(/\s+/u)
    .slice(0, count)
    .join(' ')
    .toLowerCase();
}

/**
 * Проверка одной главы. Возвращает и провалы (нужна перегенерация), и
 * предупреждения (текст пойдёт человеку, но факт остаётся в `validation`).
 */
export function validateSolarSection(
  key: SolarSectionKey,
  bodyMd: string,
  options: ValidateOptions,
): SolarCheck {
  const range = rangeOf(key);
  const chars = bodyMd.trim().length;
  const failures: SolarFailure[] = [];
  const warnings: SolarWarning[] = [];
  const checks: Record<string, 'ok' | 'fail'> = {};

  const verdict: LengthVerdict =
    chars < range.min ? 'too_short' : chars > range.max ? 'too_long' : 'ok';
  checks['length'] = verdict === 'ok' ? 'ok' : 'fail';
  if (verdict === 'too_short') {
    failures.push({ rule: 'too_short', detail: `${chars} < ${range.min}` });
  }
  if (verdict === 'too_long') {
    // Длинный текст чинится обрезкой в сервисе, а не перегенерацией: резать
    // по границе предложения дешевле, чем ещё один вызов модели.
    warnings.push({ code: 'trimmed', detail: `${chars} > ${range.max}` });
  }

  const paragraphs = splitParagraphs(bodyMd);
  const [minParagraphs, maxParagraphs] = SOLAR_PARAGRAPHS[key];
  const paragraphsOk = paragraphs.length >= minParagraphs && paragraphs.length <= maxParagraphs;
  checks['paragraphs'] = paragraphsOk ? 'ok' : 'fail';
  if (!paragraphsOk) {
    failures.push({
      rule: 'paragraphs',
      detail: `${paragraphs.length} вне ${minParagraphs}–${maxParagraphs}`,
    });
  }

  const sentencesBad = paragraphs.filter((paragraph) => {
    const count = sentenceCount(paragraph);
    return count < SOLAR_SENTENCES[0] || count > SOLAR_SENTENCES[1];
  });
  checks['sentences'] = sentencesBad.length === 0 ? 'ok' : 'fail';
  if (sentencesBad.length > 0) {
    failures.push({
      rule: 'sentences',
      detail: `${sentencesBad.length} абзацев вне ${SOLAR_SENTENCES[0]}–${SOLAR_SENTENCES[1]} предложений`,
    });
  }

  for (const [rule, pattern] of Object.entries(FORMAT)) {
    if (pattern.test(bodyMd)) {
      checks[`format_${rule}`] = 'fail';
      failures.push({ rule: `format_${rule}`, detail: 'запрещённая разметка' });
    }
  }

  if (SECOND_PERSON_PLURAL.test(bodyMd)) {
    checks['person'] = 'fail';
    failures.push({ rule: 'person', detail: 'обращение на «вы»' });
  }

  if (UI_REFERENCE.test(bodyMd)) {
    checks['ui_reference'] = 'fail';
    failures.push({ rule: 'ui_reference', detail: 'отсылка к интерфейсу' });
  }

  const topic = forbiddenTopicIn(bodyMd);
  if (topic !== null) {
    checks['forbidden_topic'] = 'fail';
    failures.push({ rule: `forbidden:${topic}`, detail: topic });
  }

  for (const promised of PROMISED_EVENTS) {
    if (promised.pattern.test(bodyMd)) {
      checks['promised'] = 'fail';
      failures.push({ rule: promised.rule, detail: 'обещание срока или события' });
    }
  }

  if (!options.housesReliable && NUMERIC_HOUSE.test(bodyMd)) {
    checks['house_claim'] = 'fail';
    failures.push({ rule: 'house_claim', detail: 'числовой дом при неизвестном времени рождения' });
  }

  // Текст обязан опираться на карту, а не быть универсальным гороскопом.
  const planetMentions = PLANET_WORDS.filter((word) => word.test(bodyMd)).length;
  const aspectMention = /соединени|оппозици|трин|квадрат|секстил/iu.test(bodyMd);
  const chartRefsOk = key === 'year_summary' ? true : planetMentions >= 2 || (planetMentions >= 1 && aspectMention);
  checks['chart_refs'] = chartRefsOk ? 'ok' : 'fail';
  if (!chartRefsOk) {
    failures.push({
      rule: 'chart_refs',
      detail: `планет названо: ${planetMentions}, аспект: ${aspectMention ? 'да' : 'нет'}`,
    });
  }

  const share = topWordShare(bodyMd);
  if (share.share > SOLAR_WORD_SHARE_LIMIT) {
    checks['repeats'] = 'fail';
    warnings.push({ code: 'repeats', detail: `${share.word}: ${share.share.toFixed(2)}` });
  }

  for (const term of SERVICE_TERMS) {
    if (term.pattern.test(bodyMd)) {
      warnings.push({ code: 'service_terms', detail: term.term });
    }
  }

  if (options.previous !== undefined && options.previous.length > 0) {
    const opener = firstWords(bodyMd, 5);
    const repeated = options.previous.some(
      (previous) => opener !== '' && firstWords(previous, 5) === opener,
    );
    if (repeated) {
      checks['opener'] = 'fail';
      failures.push({ rule: 'repeated_opener', detail: opener });
    }
  }

  return { chars, verdict, failures, warnings, checks };
}

/**
 * Обрезка длинной главы по границе предложения.
 *
 * `null` — резать некуда (текст короче границы или в нём нет ни одного
 * законченного предложения): вызывающая сторона оставляет текст как есть.
 */
export function trimSolarSection(bodyMd: string, max: number): string | null {
  const text = bodyMd.trim();
  if (text.length <= max) {
    return null;
  }

  const slice = text.slice(0, max);
  const boundary = Math.max(
    slice.lastIndexOf('. '),
    slice.lastIndexOf('! '),
    slice.lastIndexOf('? '),
  );
  const cut = boundary > 0 ? slice.slice(0, boundary + 1) : slice.trimEnd();
  return cut === '' ? null : cut;
}

/** Финальная строка главы: без обрамляющих пустых строк и двойных переводов. */
export function finalizeSolarSection(bodyMd: string): string {
  return bodyMd
    .replace(/\r\n/gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}
