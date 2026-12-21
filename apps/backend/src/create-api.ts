import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ApiModule } from './app.modules.js';

export async function createApi() {
  const app = await NestFactory.create<NestExpressApplication>(ApiModule, {
    logger: ['log', 'warn', 'error'],
  });
  app.useBodyParser('json', { limit: '10mb' }); // the default 100kb doesn't fit 10k messages
  app.enableShutdownHooks();
  return app;
}
