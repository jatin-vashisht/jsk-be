import 'reflect-metadata';
import { config } from 'dotenv';
config({ quiet: true });

import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';

/**
 * The background worker (`npm run worker` / `node dist/worker.js`): the same modules as the API but
 * no HTTP server. It delivers notifications and emails and runs the daily and file/report jobs
 * (BullMQ on REDIS_URL). In production it runs as its own container next to the API, which runs
 * with WORKER_ENABLED=false.
 */
async function main() {
  process.env.WORKER_ENABLED = 'true';
  const app = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  app.get(Logger).log('JSK worker running');
}

void main();
