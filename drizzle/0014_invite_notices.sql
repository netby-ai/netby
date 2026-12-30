CREATE TABLE "invite_notices" (
	"group_id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"sent_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invite_notices" ADD CONSTRAINT "invite_notices_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invite_notices_user_idx" ON "invite_notices" USING btree ("user_id","sent_at");