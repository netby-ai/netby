CREATE TABLE "file_downloads" (
	"file_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"downloaded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_downloads_file_id_user_id_pk" PRIMARY KEY("file_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "sealed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "size" integer;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "delivered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "content_deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "file_downloads" ADD CONSTRAINT "file_downloads_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "posts_content_kept_idx" ON "posts" USING btree ("created_at") WHERE content_deleted_at is null;--> statement-breakpoint
-- A message's size stays after its text is deleted.
UPDATE "posts" SET "size" = octet_length("body"->>'text') WHERE "kind" = 'message' AND "body" ? 'text';--> statement-breakpoint
-- Downloads were not recorded before this migration: a file sent earlier
-- counts as delivered to each member who has read its message.
INSERT INTO "file_downloads" ("file_id", "user_id", "downloaded_at")
SELECT f."id", i."user_id", coalesce(i."read_at", r."first_read")
FROM "files" f
JOIN "inbox" i ON i."post_id" = f."post_id"
LEFT JOIN (SELECT "seq", min("read_at") AS "first_read" FROM "inbox_reads" GROUP BY "seq") r ON r."seq" = i."seq"
WHERE coalesce(i."read_at", r."first_read") IS NOT NULL
ON CONFLICT DO NOTHING;
