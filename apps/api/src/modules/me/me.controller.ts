import { Body, Controller, Delete, Get, HttpCode, Inject, Post, Query } from '@nestjs/common';
import type { Me, Notifications } from '@astro-soul/shared';
import { CurrentUser } from '../auth/current-user.decorator';
import type { VerifiedInitData } from '../auth/init-data';
import { MeService } from './me.service';

@Controller('me')
export class MeController {
  constructor(@Inject(MeService) private readonly meService: MeService) {}

  /**
   * `GET /me` (контракт 1.6.14) — параметр `start` несёт `pt_<code>` или
   * `ref_<short>`: Telegram отдаёт его мини-аппу, а бот — текстом. Всё
   * остальное игнорируется, поэтому незнакомый `start` не роняет `/me`.
   *
   * `?chart_id=<uuid>` (1.6.20, итерация 47) — про какую карту считать
   * `report_access`. Без параметра считается последняя карта; с параметром —
   * запрошенная, что и делает ответ сравнимым с `POST /billing/invoice` и
   * заказом разбора, которые всегда спрашивают про конкретную карту. Чужая или
   * несуществующая карта — `422 chart_not_found`, как в биллинге.
   */
  @Get()
  async getMe(
    @CurrentUser() auth: VerifiedInitData,
    @Query('start') start?: string,
    // Повторяющийся параметр (`?chart_id=a&chart_id=b`) Express отдаёт
    // массивом. Тип поэтому `string | string[]`, а не `string`: до итерации 50
    // здесь стоял `string`, и `.trim()` на массиве падал `TypeError` → `500
    // INTERNAL` — то есть `/me` ронялся запросом, а не отвечал ошибкой.
    @Query('chart_id') chartId?: string | string[],
  ): Promise<Me> {
    const options: { start?: string; chartId?: string } = {};

    if (typeof start === 'string') {
      options.start = start;
    }

    // Пустой `?chart_id=` — то же, что его отсутствие: `?chart_id=` приходит
    // от старых сборок клиента, и 422 на пустое значение сломало бы `/me`.
    //
    // Несколько `chart_id` — берём **первый непустой**. Выбрано так, а не
    // `422`: контракт описывает параметр в единственном числе, массив приходит
    // от склейки ссылок (рекламные редиректы, старые сборки), и отказывать в
    // `/me` целиком из-за лишнего параметра хуже, чем ответить про одну карту.
    // Первый — потому что он стоит раньше в ссылке, то есть его и подразумевал
    // тот, кто её собирал; «непустой» — потому что `?chart_id=&chart_id=X` уже
    // встречается в живых ссылках, и пустая половина не должна затирать карту.
    const candidates = Array.isArray(chartId) ? chartId : [chartId];
    const rawChartId = candidates.find((value) => value !== undefined && value.trim() !== '');

    if (rawChartId !== undefined) {
      options.chartId = rawChartId;
    }

    return this.meService.getMe(auth, options);
  }

  /**
   * `POST /me/notifications` (контракт 1.6.11) — согласия на уведомления.
   * Тело заменяет состояние целиком; ответ — та же форма, что `Me.notifications`.
   */
  @Post('notifications')
  @HttpCode(200)
  async setNotifications(
    @CurrentUser() auth: VerifiedInitData,
    @Body() body: unknown,
  ): Promise<Notifications> {
    return this.meService.setNotifications(auth, body);
  }

  /** Полное удаление ПДн. 409 — если есть незавершённая оплата. */
  @Delete()
  @HttpCode(204)
  async deleteMe(@CurrentUser() auth: VerifiedInitData): Promise<void> {
    await this.meService.deleteMe(auth);
  }
}
