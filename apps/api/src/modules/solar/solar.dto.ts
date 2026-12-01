import { z } from 'zod';
import { invalidFields, validationFailed } from '../../common/api-error';

/**
 * Вход `POST /solar` (итерация 48).
 *
 * Года в теле нет: человек покупает «карту года», а не «карту 2026». Какой
 * солярный год идёт сейчас, решает сервер по своим часам — иначе клиент с
 * неправильной датой мог бы заказать год, которого нет.
 *
 * `chart_id` обязателен: соляр без натальной карты не существует (натальная
 * долгота Солнца — его единственный вход).
 */
export const solarRequestSchema = z.object({
  chart_id: z.string().uuid(),
});

export type SolarRequestBody = z.infer<typeof solarRequestSchema>;

const FIELD_MESSAGE: Readonly<Record<string, string>> = {
  chart_id: 'Выбери карту, по которой нужен год',
};

/**
 * `422 chart_required` — нет карты. Отдельный код, а не общий
 * `solar_request_invalid`: «забыл выбрать карту» и «прислал мусор» — разные
 * ошибки, и фронт лечит их по-разному (открыть выбор карты / показать ошибку).
 */
export function chartRequired(): never {
  throw validationFailed({
    message: 'Сначала построй карту — год считается по ней',
    reason: 'chart_required',
    details: {
      reason: 'chart_required',
      field_errors: [{ field: 'chart_id', message: FIELD_MESSAGE['chart_id'] ?? 'Нужна карта' }],
    },
  });
}

export function parseSolarRequest(body: unknown): SolarRequestBody {
  const raw = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const chartId = raw['chart_id'];

  if (chartId === undefined || chartId === null || chartId === '') {
    chartRequired();
  }

  const parsed = solarRequestSchema.safeParse({ chart_id: chartId });

  if (!parsed.success) {
    throw invalidFields(
      [{ field: 'chart_id', message: FIELD_MESSAGE['chart_id'] ?? 'Нужна карта' }],
      { reason: 'solar_request_invalid' },
    );
  }

  return parsed.data;
}
