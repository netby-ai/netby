CREATE TABLE "inbox_reads" (
	"seq" bigint NOT NULL,
	"client_id" text NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_reads_seq_client_id_pk" PRIMARY KEY("seq","client_id")
);
--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "client_id" text;--> statement-breakpoint
ALTER TABLE "inbox_reads" ADD CONSTRAINT "inbox_reads_seq_inbox_seq_fk" FOREIGN KEY ("seq") REFERENCES "public"."inbox"("seq") ON DELETE cascade ON UPDATE no action;