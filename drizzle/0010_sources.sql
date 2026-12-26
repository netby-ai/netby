CREATE TABLE "source_visits" (
	"source" text NOT NULL,
	"day" date NOT NULL,
	"visits" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "source_visits_source_day_pk" PRIMARY KEY("source","day")
);
--> statement-breakpoint
ALTER TABLE "auth_users" ADD COLUMN "came_from" text;