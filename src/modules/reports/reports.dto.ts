import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { isRealDate } from '../../common/dates';
import { REPORT_CATEGORIES, REPORT_CODES } from './report-catalogue';

/** Reports & exports (PRD §5.26). */
const date = z.string().refine(isRealDate, 'Pick a date').optional();

export class CodeParamDto extends createZodDto(z.object({ code: z.enum(REPORT_CODES, { error: 'Unknown report' }) })) {}

export class RunReportDto extends createZodDto(
  z.object({
    date: date.describe('YYYY-MM-DD; default today (day book, cash book, staff collections, trial balance, balance sheet)'),
    from: date.describe('Range start; default 1 April of the financial year'),
    to: date.describe('Range end; default today'),
    memberNo: z.string().trim().toUpperCase().optional().describe('Member statement'),
    loanNo: z.string().trim().toUpperCase().optional().describe('Loan ledger of one loan (empty = every loan)'),
    days: z.union([z.literal(30), z.literal(60), z.literal(90)], { error: 'Pick 30, 60 or 90 days' }).optional().describe('FD maturity window'),
  }),
) {}

export class HistoryQueryDto extends createZodDto(
  z.object({
    code: z.enum(REPORT_CODES).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(20),
  }),
) {}

const param = z.object({ name: z.string(), type: z.enum(['date', 'month_range', 'member', 'loan', 'days']), label: z.string(), required: z.boolean(), options: z.array(z.number()).optional() });
export class CatalogueDto extends createZodDto(
  z.object({
    categories: z.array(z.enum(REPORT_CATEGORIES)),
    reports: z.array(
      z.object({
        code: z.string(),
        title: z.string(),
        description: z.string(),
        category: z.enum(REPORT_CATEGORIES),
        screen: z.string().nullable().describe('Frontend route (Open)'),
        params: z.array(param).nullable().describe('What the download asks for; null = exported from its screen'),
        downloadable: z.boolean(),
        lastRun: z.object({ at: z.string(), by: z.string().nullable(), rows: z.number().int(), url: z.string().nullable() }).nullable(),
      }),
    ),
  }),
) {}

export const runSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  title: z.string(),
  params: z.record(z.string(), z.unknown()),
  status: z.enum(['done', 'failed']),
  rows: z.number().int(),
  fileName: z.string().nullable(),
  url: z.string().nullable().describe('GET it to download the CSV (logged)'),
  error: z.string().nullable(),
  createdAt: z.string(),
  at: z.string(),
  by: z.string().nullable(),
});
export class RunDto extends createZodDto(runSchema) {}
export class HistoryDto extends createZodDto(z.object({ items: z.array(runSchema), total: z.number().int(), page: z.number().int(), pageSize: z.number().int() })) {}
