-- Pipeline sweeps stamp these keys on raw events (billing and transcription
-- deferral, extraction, embedding and suggestion status) without changing what a
-- timeline moment shows. Each stamp queued a moment refresh, and stamps that
-- piled up before a drain counted as a source edit that cleared the generated
-- headline. Moments ignore a metadata change confined to these keys.
DROP TRIGGER IF EXISTS raw_events_queue_timeline_moment_update ON raw_events;
--> statement-breakpoint
CREATE TRIGGER raw_events_queue_timeline_moment_update
  AFTER UPDATE ON raw_events
  FOR EACH ROW WHEN (
    OLD.visibility IS DISTINCT FROM NEW.visibility
    OR OLD.visibility_user_ids IS DISTINCT FROM NEW.visibility_user_ids
    OR OLD.visibility_owner_user_id IS DISTINCT FROM NEW.visibility_owner_user_id
    OR OLD.author_user_id IS DISTINCT FROM NEW.author_user_id
    OR OLD.occurred_at IS DISTINCT FROM NEW.occurred_at
    OR OLD.content_text IS DISTINCT FROM NEW.content_text
    OR OLD.content_audio_url IS DISTINCT FROM NEW.content_audio_url
    OR (OLD.source_metadata - ARRAY[
      'billing_enrichment_deferred', 'billing_enrichment_checked_at',
      'transcription_deferred', 'transcription_deferred_checked_at',
      'extracted_at', 'extraction_error', 'extraction_failed_at', 'extraction_model_version',
      'extraction_skipped_at', 'extraction_skipped_reason',
      'embedded_at', 'embedding_chunks', 'embedding_error', 'embedding_failed_at', 'embedding_model',
      'suggestions_error', 'suggestions_failed_at', 'suggestions_skipped_at',
      'suggestions_skipped_reason', 'suggestion_model_version', 'suggestion_handoff_pending_at'
    ]::text[]) IS DISTINCT FROM (NEW.source_metadata - ARRAY[
      'billing_enrichment_deferred', 'billing_enrichment_checked_at',
      'transcription_deferred', 'transcription_deferred_checked_at',
      'extracted_at', 'extraction_error', 'extraction_failed_at', 'extraction_model_version',
      'extraction_skipped_at', 'extraction_skipped_reason',
      'embedded_at', 'embedding_chunks', 'embedding_error', 'embedding_failed_at', 'embedding_model',
      'suggestions_error', 'suggestions_failed_at', 'suggestions_skipped_at',
      'suggestions_skipped_reason', 'suggestion_model_version', 'suggestion_handoff_pending_at'
    ]::text[])
  )
  EXECUTE FUNCTION queue_timeline_moment_refresh();
