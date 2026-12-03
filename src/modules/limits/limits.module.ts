import { Module } from '@nestjs/common';
import { ApprovalsModule } from '../approvals/approvals.module';
import { LimitUsage } from './limit-usage';
import { LimitsController } from './limits.controller';
import { LimitsService } from './limits.service';

/**
 * Daily work limits & top-ups (backend plan M11). LimitUsage is used by the PostingService (Cash
 * module) inside each posting; LimitsService serves the screens and the dashboard card.
 */
@Module({ imports: [ApprovalsModule], controllers: [LimitsController], providers: [LimitsService, LimitUsage], exports: [LimitsService, LimitUsage] })
export class LimitsModule {}
