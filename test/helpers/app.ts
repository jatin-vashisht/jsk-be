import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { Clock, FixedClock } from '../../src/common/clock';
import { DB, type Db } from '../../src/db/db.module';

/** Default "now" for tests: Thursday 12 Nov 2026, 4 PM in India (the Figma frames' day). */
export const TEST_NOW = '2026-11-12T16:00:00+05:30';

export type TestApp = {
  app: INestApplication;
  db: Db;
  clock: FixedClock;
  request: () => ReturnType<typeof request>;
  close: () => Promise<void>;
};

/** Boots the real AppModule (real Postgres + Redis from docker-compose) with a controllable clock (and optional provider swaps). */
export async function createTestApp(opts: { now?: string; overrides?: { provide: unknown; useValue: unknown }[] } = {}): Promise<TestApp> {
  const clock = new FixedClock(opts.now ?? TEST_NOW, 'Asia/Kolkata');
  let builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(Clock)
    .useValue(clock);
  for (const o of opts.overrides ?? []) builder = builder.overrideProvider(o.provide).useValue(o.useValue);
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app);
  await app.init();
  return {
    app,
    db: app.get<Db>(DB),
    clock,
    request: () => request(app.getHttpServer()),
    close: () => app.close(),
  };
}
