DROP INDEX "messages_due";--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "tenant_id" uuid;--> statement-breakpoint
-- Edited by hand: fill the column for existing messages before requiring it.
UPDATE "messages" SET "tenant_id" = "batches"."tenant_id" FROM "batches" WHERE "batches"."id" = "messages"."batch_id";--> statement-breakpoint
ALTER TABLE "messages" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "max_processing" integer DEFAULT 25 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "max_unfinished" integer DEFAULT 50000 NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "messages_queued" ON "messages" USING btree ("tenant_id") WHERE status = 'pending' and enqueued_at is not null;--> statement-breakpoint
CREATE INDEX "messages_due" ON "messages" USING btree ("tenant_id","next_attempt_at") WHERE status = 'pending';