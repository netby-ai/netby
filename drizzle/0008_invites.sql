CREATE TABLE "invite_opens" (
	"group_id" uuid NOT NULL,
	"day" date NOT NULL,
	"opens" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "invite_opens_group_id_day_pk" PRIMARY KEY("group_id","day")
);
--> statement-breakpoint
CREATE TABLE "web_notices" (
	"user_id" text NOT NULL,
	"group_id" uuid NOT NULL,
	"notified_at" timestamp with time zone,
	"seen_at" timestamp with time zone,
	CONSTRAINT "web_notices_user_id_group_id_pk" PRIMARY KEY("user_id","group_id")
);
--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "invited_by" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "joined_via" text;--> statement-breakpoint
ALTER TABLE "invite_opens" ADD CONSTRAINT "invite_opens_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "web_notices" ADD CONSTRAINT "web_notices_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;