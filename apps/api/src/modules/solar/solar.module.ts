import { Module } from '@nestjs/common';
import { AstroModule } from '../astro/astro.module';
import { AccessService } from '../entitlements/access.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { GrantsDataModule } from '../grants/grants-data.module';
import { PlansModule } from '../billing/plans.module';
import { LlmModule } from '../llm/llm.module';
import { ReportsModule } from '../reports/reports.module';
import { UsersRepository } from '../users/users.repository';
import { SolarController } from './solar.controller';
import { SolarRepository } from './solar.repository';
import { SolarService } from './solar.service';

/**
 * Модуль карты года (итерация 48).
 *
 * `ReportsModule` здесь импортируется осознанно и только ради
 * `ReportsRepository`: заказ года — это строка той же таблицы `reports`, и
 * второй реализации «создать заказ / записать главы / посчитать стоимость»
 * быть не должно. Своего лимита, своего брейкера и своей таблицы заказов у
 * модуля нет.
 */
@Module({
  imports: [LlmModule, AstroModule, GrantsDataModule, PlansModule, ReportsModule],
  controllers: [SolarController],
  providers: [SolarService, SolarRepository, UsersRepository, EntitlementsService, AccessService],
  exports: [SolarService, SolarRepository],
})
export class SolarModule {}
