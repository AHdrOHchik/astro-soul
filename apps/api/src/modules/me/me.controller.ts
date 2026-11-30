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
    @Query('chart_id') chartId?: string,
  ): Promise<Me> {
    const options: { start?: string; chartId?: string } = {};

    if (start !== undefined) {
      options.start = start;
    }

    // Пустой `?chart_id=` — то же, что его отсутствие: `?chart_id=` приходит
    // от старых сборок клиента, и 422 на пустое значение сломало бы `/me`.
    if (chartId !== undefined && chartId.trim() !== '') {
      options.chartId = chartId;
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
