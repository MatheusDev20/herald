import { sql } from 'drizzle-orm';
import {
  bigserial,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

const time = (name: string) => timestamp(name, { withTimezone: true });

export const messageStatus = pgEnum('message_status', [
  'pending',
  'processing',
  'delivered',
  'failed',
]);

export const failureCode = pgEnum('failure_code', [
  'invalid_message',
  'permanent_failure',
  'retries_exhausted',
]);

export const attemptOutcome = pgEnum('attempt_outcome', [
  'delivered',
  'invalid_message',
  'transient_failure',
  'permanent_failure',
  'lost', // the worker never reported back, so we don't know if it was sent
]);

export const tenants = pgTable('tenants', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  /** Most messages being sent at once, across all workers. Enforced when a worker claims. */
  maxProcessing: integer('max_processing').notNull().default(25),
  /** Most messages accepted but not yet delivered or failed. Enforced when a batch is submitted. */
  maxUnfinished: integer('max_unfinished').notNull().default(50_000),
  /** Most messages accepted per calendar week (Monday 00:00 UTC). Enforced when a batch is submitted. */
  maxWeekly: integer('max_weekly').notNull().default(10_000),
  createdAt: time('created_at').notNull().defaultNow(),
});

export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    keyHash: text('key_hash').notNull().unique(),
    /** The few characters shown to people, e.g. herald_x7Kd…9fQ2. Null for keys older than this column. */
    hint: text(),
    createdAt: time('created_at').notNull().defaultNow(),
  },
  (t) => [index('api_keys_tenant').on(t.tenantId)],
);

/** People who sign in to the web app. Each belongs to one tenant. */
export const users = pgTable('users', {
  id: uuid().primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  email: text().notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  createdAt: time('created_at').notNull().defaultNow(),
});

export const sessions = pgTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  expiresAt: time('expires_at').notNull(),
});

export const batches = pgTable(
  'batches',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    channel: text().notNull(),
    createdAt: time('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('batches_tenant_key').on(t.tenantId, t.idempotencyKey),
    index('batches_tenant_recent').on(t.tenantId, t.createdAt, t.id),
  ],
);

/** The source of truth for message state, and the outbox: due `pending` rows get published. */
export const messages = pgTable(
  'messages',
  {
    id: uuid().primaryKey().defaultRandom(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => batches.id),
    /** Copied from the batch, so workers can find each tenant's due messages with an index. */
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    /** Index in the submitted list, so tenants can match results to input. */
    position: integer().notNull(),
    recipient: text().notNull(),
    payload: jsonb().$type<unknown>().notNull(),
    status: messageStatus().notNull().default('pending'),
    attempts: integer().notNull().default(0),
    nextAttemptAt: time('next_attempt_at').notNull().defaultNow(),
    /** When the ID was last handed to the queue. Null means it still has to be published. */
    enqueuedAt: time('enqueued_at'),
    claimedAt: time('claimed_at'),
    failureCode: failureCode('failure_code'),
    failureReason: text('failure_reason'),
  },
  (t) => [
    unique('messages_batch_position').on(t.batchId, t.position),
    index('messages_due').on(t.tenantId, t.nextAttemptAt).where(sql`status = 'pending'`),
    index('messages_queued')
      .on(t.tenantId)
      .where(sql`status = 'pending' and enqueued_at is not null`),
    index('messages_claimed').on(t.claimedAt).where(sql`status = 'processing'`),
  ],
);

export const deliveryAttempts = pgTable(
  'delivery_attempts',
  {
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id),
    number: integer().notNull(),
    startedAt: time('started_at').notNull().defaultNow(),
    finishedAt: time('finished_at'),
    outcome: attemptOutcome(),
    reason: text(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.number] })],
);

/** Used only by PostgresQueue. Deliberately knows nothing about the other tables. */
export const queueJobs = pgTable(
  'queue_jobs',
  {
    id: bigserial({ mode: 'bigint' }).primaryKey(),
    messageId: uuid('message_id').notNull(),
    visibleAt: time('visible_at').notNull().defaultNow(),
  },
  (t) => [index('queue_jobs_visible').on(t.visibleAt)],
);
