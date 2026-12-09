ALTER TABLE work_items
  ADD COLUMN IF NOT EXISTS extraction_result JSONB;

COMMENT ON COLUMN work_items.extraction_result IS
  'Denormalized copy of the latest ExtractionResult from the estimator pipeline. '
  'Written on each re-estimate. Used by material-pricer agent and future ML training data.';
