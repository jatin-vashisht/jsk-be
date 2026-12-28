import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth, RequirePermissions } from '../../common/auth/decorators';
import { ReportSchedulesService } from './report-schedules.service';

// Loose on purpose: the service checks everything together (including recipients) and returns all problems at once.
const input = z.object({
  reportCode: z.string().optional(),
  frequency: z.string().optional(),
  at: z.string().optional(),
  dayOfWeek: z.number().int().nullable().optional(),
  dayOfMonth: z.number().int().nullable().optional(),
  recipients: z.array(z.string()).optional().describe('Staff numbers (STF-…) of people who can see reports'),
  days: z.number().int().nullable().optional().describe('FD maturity window (30, 60 or 90)'),
});
class CreateScheduleDto extends createZodDto(input) {}
class UpdateScheduleDto extends createZodDto(input.extend({ active: z.boolean().optional() })) {}

const person = z.object({ staffNo: z.string(), fullName: z.string() });
const view = z.object({
  id: z.uuid(),
  reportCode: z.string(),
  reportTitle: z.string(),
  frequency: z.enum(['daily', 'weekly', 'monthly']),
  at: z.string(),
  dayOfWeek: z.number().int().nullable(),
  dayOfMonth: z.number().int().nullable(),
  label: z.string(),
  recipients: z.array(person),
  active: z.boolean(),
  nextRunAt: z.string(),
  lastRunAt: z.string().nullable(),
  lastRunId: z.string().nullable(),
  lastError: z.string().nullable(),
  createdBy: person.nullable(),
});
class ScheduleDto extends createZodDto(view) {}
class ScheduleListDto extends createZodDto(z.array(view)) {}
class RecipientsDto extends createZodDto(z.array(person)) {}

@ApiTags('Reports')
@ApiCookieAuth()
@Controller('reports/schedules')
export class ReportSchedulesController {
  constructor(@Inject(ReportSchedulesService) private readonly schedules: ReportSchedulesService) {}

  @Get()
  @RequirePermissions('reports.view')
  @ApiOperation({ summary: 'Scheduled reports, with the next and last run' })
  @ApiOkResponse({ type: ScheduleListDto })
  list() {
    return this.schedules.list();
  }

  @Get('recipients')
  @RequirePermissions('reports.view')
  @ApiOperation({ summary: 'Staff a schedule can go to (active, with reports access)' })
  @ApiOkResponse({ type: RecipientsDto })
  async recipients() {
    return (await this.schedules.recipients()).map(({ staffNo, fullName }) => ({ staffNo, fullName }));
  }

  @Post()
  @RequirePermissions('reports.view')
  @ApiOperation({ summary: 'Schedule a report: daily, weekly or monthly at an India time, to chosen staff (in-app + email link)' })
  @ApiCreatedResponse({ type: ScheduleDto })
  create(@Body() body: CreateScheduleDto, @CurrentAuth() auth: AuthContext) {
    return this.schedules.create(body, auth);
  }

  @Patch(':id')
  @RequirePermissions('reports.view')
  @ApiOperation({ summary: 'Change, pause or resume a schedule (its owner or the super admin)' })
  @ApiOkResponse({ type: ScheduleDto })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateScheduleDto, @CurrentAuth() auth: AuthContext) {
    return this.schedules.update(id, body, auth);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('reports.view')
  @ApiOperation({ summary: 'Delete a schedule (its owner or the super admin)' })
  @ApiNoContentResponse()
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() auth: AuthContext) {
    return this.schedules.remove(id, auth);
  }
}
