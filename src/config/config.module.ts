import { Global, Module } from '@nestjs/common';
import { Clock } from '../common/clock';
import { ENV, parseEnv } from './env';

/** Parsed, validated environment + the clock, available everywhere. */
@Global()
@Module({
  providers: [{ provide: ENV, useFactory: () => parseEnv(process.env) }, Clock],
  exports: [ENV, Clock],
})
export class ConfigModule {}
