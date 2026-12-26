import { z } from 'zod';

const ms = z.coerce.number().int().positive();

const schema = z
  .object({
    DATABASE_URL: z.string().min(1),
    ADMIN_KEY: z.string().min(1),
    COOKIE_SECURE: z.stringbool().default(true),
    QUEUE: z.enum(['postgres', 'redis']).default('postgres'),
    REDIS_URL: z.string().default('redis://localhost:6380'),
    /** Mailpit by default, which catches every email and sends none. */
    SMTP_URL: z.string().default('smtp://localhost:1026'),
    EMAIL_FROM: z.email().default('herald@herald.test'),
    PORT: z.coerce.number().int().default(3000),
    RETRY_DELAYS_MS: z
      .string()
      .default('10000,30000,120000,600000')
      .transform((value) => value.split(',').map(Number))
      .pipe(z.array(z.number().int().positive())),
    SEND_TIMEOUT_MS: ms.default(10_000),
    STUCK_TIMEOUT_MS: ms.default(60_000),
    REQUEUE_AFTER_MS: ms.default(300_000),
    WORKER_CONCURRENCY: z.coerce.number().int().positive().default(50),
    POLL_INTERVAL_MS: ms.default(500),
  })
  .refine((c) => c.STUCK_TIMEOUT_MS > c.SEND_TIMEOUT_MS, {
    message: 'STUCK_TIMEOUT_MS must be longer than SEND_TIMEOUT_MS',
  });

export type Config = z.infer<typeof schema>;
export const CONFIG = Symbol('CONFIG');

export function loadConfig(): Config {
  return schema.parse(process.env);
}
