CREATE TABLE "apps" (
	"user_id" text NOT NULL,
	"client_id" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "apps_user_id_client_id_pk" PRIMARY KEY("user_id","client_id")
);
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN "personal_of" text;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "client_id" text;--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_personal_of_unique" UNIQUE("personal_of");--> statement-breakpoint
/* The apps each person used in the last 30 days, from what they read and
   what they subscribed with, so a message in My agents waits for them
   from the first deploy on. Telegram is counted from telegram_accounts. */
INSERT INTO "apps" ("user_id", "client_id", "first_seen_at", "last_seen_at")
SELECT i."user_id", r."client_id", min(r."read_at"), max(r."read_at")
FROM "inbox_reads" r JOIN "inbox" i ON i."seq" = r."seq"
WHERE r."client_id" <> 'telegram' AND r."read_at" > now() - interval '30 days'
GROUP BY i."user_id", r."client_id"
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "apps" ("user_id", "client_id", "first_seen_at", "last_seen_at")
SELECT "user_id", "client_id", min("created_at"), now()
FROM "subscriptions"
WHERE "client_id" IS NOT NULL AND "refresh_before" > now()
GROUP BY "user_id", "client_id"
ON CONFLICT ("user_id", "client_id") DO UPDATE SET "last_seen_at" = now();
