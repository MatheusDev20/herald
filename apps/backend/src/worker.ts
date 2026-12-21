import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './app.modules.js';

const app = await NestFactory.createApplicationContext(WorkerModule);
app.enableShutdownHooks();
