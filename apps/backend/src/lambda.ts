import { configure } from '@codegenie/serverless-express';
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2, Context } from 'aws-lambda';
import { createApi } from './create-api.js';

type Proxy = (event: APIGatewayProxyEventV2, context: Context) => Promise<APIGatewayProxyResultV2>;

async function start(): Promise<Proxy> {
  const app = await createApi();
  await app.init();
  // Its types still describe a handler with a callback, but it takes two arguments and returns a promise.
  return configure({ app: app.getHttpAdapter().getInstance() }) as unknown as Proxy;
}

// Started once per Lambda instance, while it loads, and reused by every request it serves.
const proxy = await start();

/** API Gateway → the same API that main.ts serves locally. */
export const handler: Proxy = (event, context) => proxy(event, context);
