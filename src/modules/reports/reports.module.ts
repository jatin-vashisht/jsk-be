import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { DayBookModule } from '../daybook/daybook.module';
import { FilesModule } from '../files/files.module';
import { LoansModule } from '../loans/loans.module';
import { ExportAuditInterceptor } from './export-audit.interceptor';
import { AccessModule } from '../access/access.module';
import { AuthModule } from '../auth/auth.module';
import { ReportSchedulesController } from './report-schedules.controller';
import { ReportSchedulesService } from './report-schedules.service';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

/** Reports & exports (backend plan M15, module 14). Also audits every CSV export in the app (ExportAuditInterceptor). */
@Module({
  imports: [DayBookModule, FilesModule, LoansModule, AuthModule, AccessModule],
  controllers: [ReportSchedulesController, ReportsController],
  providers: [ReportsService, ReportSchedulesService, { provide: APP_INTERCEPTOR, useClass: ExportAuditInterceptor }],
  exports: [ReportsService],
})
export class ReportsModule {}
