CREATE TABLE "telegram_alert_chats" (
	"chat_id" bigint PRIMARY KEY NOT NULL,
	"added_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
