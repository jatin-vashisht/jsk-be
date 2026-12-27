import { Controller, Get, Inject } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { createZodDto } from 'nestjs-zod';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ENV, type Env } from '../../config/env';
import { DB, type Db } from '../../db/db.module';
import { REDIS } from '../../infra/redis/redis.module';
import { SmsSender } from '../../infra/sms/sms';
import { societySettings } from '../settings/settings.schema';

const helpInfoSchema = z.object({
  office: z.object({ name: z.string().nullable(), phone: z.string().nullable(), email: z.string().nullable(), address: z.string().nullable() }).describe('From Settings → Society'),
  status: z.object({ database: z.boolean(), jobs: z.boolean().describe('Redis: background jobs, emails, alerts'), sms: z.boolean().describe('Codes also go by SMS'), version: z.string() }),
});
class HelpInfoDto extends createZodDto(helpInfoSchema) {}

/** The app's version from package.json, read once (the API runs from the project folder). */
const VERSION = (() => {
  try {
    return (JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string }).version;
  } catch {
    return '0.0.0';
  }
})();

const blank = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);

/** Help page data for every signed-in staff member: who to contact at the office, and whether the system is working. */
@ApiTags('Help desk')
@ApiCookieAuth()
@Controller('help')
export class HelpInfoController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(SmsSender) private readonly sms: SmsSender,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get('info')
  @ApiOperation({ summary: 'Office contact (Settings → Society) and live system status for the Help page' })
  @ApiOkResponse({ type: HelpInfoDto })
  async info() {
    const [row, database, jobs] = await Promise.all([
      this.db.select({ name: societySettings.registeredName, phone: societySettings.officePhone, email: societySettings.officeEmail, address: societySettings.address }).from(societySettings).limit(1).then((r) => r[0]),
      this.db.execute(sql`select 1`).then(() => true, () => false),
      this.redis.ping().then((r) => r === 'PONG', () => false),
    ]);
    return {
      office: { name: blank(row?.name), phone: blank(row?.phone), email: blank(row?.email), address: blank(row?.address) },
      status: { database, jobs, sms: this.sms.enabled && this.env.SMS_ONLY_TO.trim().toLowerCase() !== 'none', version: VERSION },
    };
  }
}
