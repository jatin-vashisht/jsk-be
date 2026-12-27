import { Body, Controller, Get, Header, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth, RequirePermissions } from '../../common/auth/decorators';
import { requestMeta } from '../../common/request-meta';
import { MembersImportService } from './members-import.service';

class ImportMembersDto extends createZodDto(
  z.object({
    commit: z.boolean().default(false).describe('false = check only; true = import (only when every row is right)'),
    rows: z
      .array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]).transform((v) => (v === null ? '' : String(v)))))
      .min(1, 'The file has no rows')
      .max(500, 'Import at most 500 members at a time')
      .describe('The CSV rows as objects keyed by the header (any common spelling: "Name", "Mobile", "Admission date"…)'),
  }),
) {}

const result = z.object({
  total: z.number().int(),
  valid: z.number().int(),
  errors: z.array(z.object({ row: z.number().int().describe('2 = the first data line'), field: z.string(), message: z.string() })),
  created: z.array(z.object({ row: z.number().int(), memberNo: z.string(), fullName: z.string() })),
});
class ImportResultDto extends createZodDto(result) {}

@ApiTags('Members')
@ApiCookieAuth()
@Controller('members/import')
export class MembersImportController {
  constructor(@Inject(MembersImportService) private readonly imports: MembersImportService) {}

  @Get('template.csv')
  @RequirePermissions('members.create')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="members-import-template.csv"')
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'CSV template: every column the import reads, with an example row' })
  @ApiOkResponse({ schema: { type: 'string' }, description: 'CSV file' })
  template() {
    return this.imports.template();
  }

  @Post()
  @HttpCode(200)
  @RequirePermissions('members.create')
  @ApiOperation({ summary: 'Check (commit=false) or import (commit=true) members from CSV rows; all or nothing' })
  @ApiOkResponse({ type: ImportResultDto })
  run(@Body() body: ImportMembersDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.imports.importRows(body.rows, body.commit, auth, requestMeta(req, auth.sessionId));
  }
}
