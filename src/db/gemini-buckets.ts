// Reports can overlap when one device moves between pools. Use one whole row
// per device/model/time, preferring the most complete report, then the newest.
export function geminiBuckets(scope: "user" | "team") {
  return `
    SELECT *, date(bucket_start_ms / 1000, 'unixepoch', '+8 hours') AS day_str,
           input_tokens + cache_read_tokens + output_tokens AS total_tokens
    FROM (
      SELECT b.user_id, b.bucket_start_ms, b.model, b.requests, b.input_tokens,
             b.cache_read_tokens, b.output_tokens, b.cost_usd, b.updated_at,
             ROW_NUMBER() OVER (
               PARTITION BY b.user_id, b.device_id, b.bucket_start_ms, b.model
               ORDER BY b.requests DESC, (b.input_tokens + b.cache_read_tokens + b.output_tokens) DESC,
                        b.updated_at DESC, b.pool_id DESC
             ) AS priority
      FROM shared_quota_buckets b
      JOIN shared_quota_pools p ON p.id = b.pool_id
      JOIN users u ON u.id = b.user_id
      WHERE p.archived_at IS NULL AND u.disabled_at IS NULL AND b.model_pool = 'gemini'
        ${scope === "user" ? "AND b.user_id = ?" : ""}
        AND b.bucket_start_ms >= ? AND b.bucket_start_ms < ?
    ) WHERE priority = 1`;
}
