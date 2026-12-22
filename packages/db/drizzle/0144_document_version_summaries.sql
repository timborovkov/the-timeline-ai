-- Model-written description of a document version's extracted text, shown in
-- the Documents library and detail page. Nullable: versions keep working without one.
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "summary" text;
--> statement-breakpoint
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "summary_model" text;
--> statement-breakpoint
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "summary_generated_at" timestamp with time zone;
