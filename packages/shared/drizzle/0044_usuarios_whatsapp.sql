CREATE TABLE "wa_user_ids" (
	"user_id" text PRIMARY KEY NOT NULL,
	"phone" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
