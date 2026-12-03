import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import type { Express } from 'express';
import helmet from 'helmet';
import { cleanupOpenApiDoc } from 'nestjs-zod';
import { HttpExceptionFilter } from './common/http-exception.filter';
import { ENV, type Env } from './config/env';

/** Everything applied to the HTTP app, shared by main.ts and the e2e tests. */
export function configureApp(app: INestApplication): void {
  const env = app.get<Env>(ENV);
  const express = app.getHttpAdapter().getInstance() as Express;
  express.disable('x-powered-by');
  // Behind Caddy, take the client IP from X-Forwarded-For (only from the trusted hops, so it can't be spoofed).
  if (env.TRUST_PROXY_HOPS > 0) express.set('trust proxy', env.TRUST_PROXY_HOPS);
  app.setGlobalPrefix('api/v1');
  app.use(helmet());
  app.use(cookieParser());
  app.useGlobalFilters(new HttpExceptionFilter());
  app.enableCors({ origin: env.CORS_ORIGINS, credentials: true });
  app.enableShutdownHooks();

  if (env.SWAGGER_ENABLED) {
    const config = new DocumentBuilder()
      .setTitle('JSK Society CRM API')
      .setDescription(
        'Staff console API. Money is always in **paise** (integer) in fields ending `Paise`; dates are `YYYY-MM-DD` in Asia/Kolkata. ' +
          'Sign in with `POST /auth/staff/login` then `POST /auth/staff/otp/verify`; the session cookie is sent automatically after that.',
      )
      .setVersion('0.1.0')
      .addCookieAuth(env.SESSION_COOKIE_NAME)
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, cleanupOpenApiDoc(document));
  }
}
