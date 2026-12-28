import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { extname, join } from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module';
import { ApiExceptionFilter } from './common/errors';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'] });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ApiExceptionFilter());
  app.enableCors();
  app.enableShutdownHooks();

  // Static web apps (TRD 13 / 14). The API routes live under /api/v1, so the
  // root path is free for the frontend folder.
  // dist/main.js -> backend/api/dist, so ../../../frontend is <repo>/frontend.
  const frontendDir = join(__dirname, '..', '..', '..', 'frontend');
  app.useStaticAssets(frontendDir);

  // Friendly routing: unknown page links go back to the landing page.
  // API routes and missing files still return their own errors.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/') || extname(req.path)) return next();
    if (res.headersSent) return next();
    return res.redirect(302, '/');
  });

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  /* eslint-disable no-console */
  console.log(`Cargo API listening on http://localhost:${port}/api/v1`);
  console.log(`Apps: http://localhost:${port}/  (customer: /customer/, driver: /driver/, admin: /admin/)`);
  /* eslint-enable no-console */
}

bootstrap().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
