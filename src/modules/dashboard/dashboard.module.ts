import { Module } from '@nestjs/common';
import { LimitsModule } from '../limits/limits.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';

@Module({ imports: [LimitsModule], controllers: [DashboardController], providers: [DashboardService] })
export class DashboardModule {}
