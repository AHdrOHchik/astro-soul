import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import type { VerifiedInitData } from '../auth/init-data';
import { SolarService, type SolarView } from './solar.service';

/**
 * Карта года: `POST /solar` — 202 и заказ, `GET /solar/{solar_id}` — прогресс и
 * главы (контракт 1.7.0, см. `## Контракт` в PR).
 *
 * Отдельные маршруты, а не `POST /reports` с `type: 'solar'`: у года своя
 * форма ответа (границы солярного года, оговорка про время рождения, ярлык
 * места), и класть её в `Report` значило бы добавить в контракт разбора поля,
 * которых у разбора нет. `POST /reports` с `type: 'solar'` по-прежнему отвечает
 * `report_type_not_implemented` — этот ответ меняется вместе с контрактом, а не
 * втихую.
 */
@Controller('solar')
export class SolarController {
  constructor(@Inject(SolarService) private readonly solar: SolarService) {}

  @Post()
  @HttpCode(202)
  async order(
    @CurrentUser() auth: VerifiedInitData,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<SolarView> {
    return this.solar.order(auth, idempotencyKey, body);
  }

  @Get(':solarId')
  async get(
    @CurrentUser() auth: VerifiedInitData,
    @Param('solarId', new ParseUUIDPipe()) solarId: string,
  ): Promise<SolarView> {
    return this.solar.get(auth, solarId);
  }
}
