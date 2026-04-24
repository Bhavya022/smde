# Architecture Decision Record — Smart Maritime Document Extractor (SMDE)

## Question 1 — Sync vs Async

**Decision: Async is the production default. Sync is retained for explicit opt-in.**

The config defaults to `async` via `DEFAULT_EXTRACT_MODE=async`. Files over `FORCE_ASYNC_FILE_SIZE_MB` (default 5 MB) are forced async regardless of the query parameter.

**Why async by default:**
Maritime documents are frequently large scanned PDFs (2–10 MB). An LLM vision call on a 5 MB PDF takes 3–10 seconds depending on the provider. A synchronous HTTP request held open for that duration:
- Ties up a Node.js worker thread (blocking the event loop for file I/O, even if awaited)
- Is highly susceptible to client-side timeout disconnects, particularly from mobile apps or unstable connections common in port environments
- Cannot be meaningfully retried without re-uploading the document

**The threshold:** 5 MB forces async. This was chosen empirically: smaller files (passport scans, individual certificates) are typically < 2 MB and return within ~2 seconds in sync mode with no perceptible timeout risk. PDFs with multiple pages frequently exceed 5 MB and should never be held synchronously.

**What I rejected:** Making sync the default (as some frameworks do) would produce a simpler client integration but would break silently under load. A Manning Agent uploading 10 documents sequentially would see 30–100 seconds of blocking time.

**In production at scale:** Force async for all requests once p95 LLM latency exceeds 3 seconds or once concurrent extraction load exceeds ~20 simultaneous uploads. The sync path is appropriate only for single-user testing or very small files.

---

## Question 2 — Queue Choice

**Decision: BullMQ backed by Redis.**

BullMQ was chosen over alternatives for three reasons:
1. **Persistence**: Jobs survive process restarts. An in-memory queue (e.g., a plain `setImmediate` loop) silently drops in-flight jobs on crash — unacceptable when every document uploaded by a user must be tracked.
2. **Concurrency control**: BullMQ's worker concurrency setting (`QUEUE_CONCURRENCY`, default 5) prevents overwhelming the LLM provider's rate limits without complex custom logic.
3. **Mature observability**: BullMQ exposes queue depth, failed job retention, and job events — all of which matter for a production health check.

**What I rejected:**
- **pg-boss** (PostgreSQL-based queue): Would eliminate the Redis dependency, simplifying deployment. I'd choose pg-boss if I could not add Redis to the infrastructure, or if the team had no Redis experience. Failure mode: high write load creates table bloat. Migration path: straightforward since job state is already in PostgreSQL.
- **In-process queue**: Rejected for production. Zero crash resilience.
- **Managed queue (SQS, Cloud Tasks)**: The right call at scale, but adds cloud-provider lock-in that wasn't justified for a single-service MVP.

**Failure modes of current approach:**
- Redis crash: Jobs currently in PROCESSING will not be automatically restarted. BullMQ's `removeOnFail: false` retains failed job definitions in Redis, but a mid-flight job with no heartbeat is simply abandoned in `PROCESSING` state. The database record stays `PROCESSING` forever — this is a known orphan-job risk. Fix: add a stale-job sweeper (`UPDATE jobs SET status='FAILED' WHERE status='PROCESSING' AND started_at < NOW() - INTERVAL '5 minutes'`) run on startup or via cron.
- Redis connection loss during enqueue: The extract endpoint throws a 500. The document is not lost (it was rejected before the queue write), but the user must retry.

**At 500 extractions/minute:** Redis would handle this comfortably (it can sustain hundreds of thousands of operations/second), but the LLM provider's rate limits become the bottleneck. The right architectural change is horizontal scaling of workers (multiple Node.js processes sharing the same BullMQ queue) with per-provider rate-limit budgets tracked in Redis.

---

## Question 3 — LLM Provider Abstraction

**Decision: Built a provider interface. One concrete implementation (Anthropic). Interface is the public contract.**

```typescript
interface LLMProvider {
  extractDocument(base64Data: string, mimeType: string, prompt: string, fileName: string): Promise<{
    response: LLMExtractionResponse;
    rawResponse: string;
    usedRetry: boolean;
  }>;
  validateDocuments(prompt: string): Promise<any>;
}
```

**Why I built the abstraction:**
LLM provider switching is not hypothetical in this product — it is a near-certain near-term event. Free-tier limits, model deprecations, pricing changes, and quality regressions are all reasons to swap. Without the interface, swapping requires touching every call site. With it, swapping requires only adding a new class that implements two methods.

**What I rejected:** Implementing directly against the Anthropic SDK at every call site. This is the obvious shortcut but creates a refactoring cliff. The interface adds ~30 lines of code and saves hours of future work.

**To add a Google Gemini provider:** Implement `GeminiProvider` with the same interface. The `initializeLLMProvider()` factory reads `LLM_PROVIDER` from env and instantiates the correct class. No other code changes required.

**What the interface deliberately hides:** Token counting, rate-limit headers, model-specific parameters (temperature, top_p), and streaming. These are all real concerns but belong in the provider implementation, not the interface contract.

---

## Question 4 — Schema Design

**The current schema uses JSONB columns for `fields_json`, `validity_json`, `compliance_json`, `medical_data_json`, and `flags_json`.**

**Risks at scale:**

1. **Non-indexable field values**: You cannot write `WHERE fields_json @> '[{"key": "coc_number", "value": "123456"}]'` performantly without a GIN index on the JSONB column, and GIN indexes on variable-key arrays are expensive to maintain at high write volumes.

2. **Hidden schema drift**: Each prompt version or new document type may add new keys to `fields_json` silently. There is no enforcement. At 100k documents, querying "all sessions where any extraction has a specific field" requires a full table scan over JSONB unless you've anticipated and indexed it.

3. **Reporting complexity**: The `/report` endpoint reconstructs validity and flags from JSONB columns. As reporting requirements grow, this becomes a maintenance burden.

**Why I kept JSONB for now:**
The field schema is genuinely dynamic — a COC has different fields than a PEME, and adding a new document type should not require a schema migration. JSONB is the right tool for early-stage systems where the field taxonomy is still evolving.

**What I would change for production at scale:**

- **For full-text search across extracted field values**: Add a GIN index on `fields_json` and a PostgreSQL full-text search index on `summary`. For structured field search, introduce a `extraction_fields` normalized table: `(extraction_id, key, value, importance, status)` with an index on `(key, value)`. This allows `WHERE key = 'coc_number' AND value = '123456'` efficiently.

- **For "all sessions with an expired COC"**: The current schema already stores `is_expired` as a boolean column and `document_type` as a structured column, so this specific query is already efficient: `SELECT DISTINCT session_id FROM extractions WHERE document_type = 'COC' AND is_expired = TRUE`. The problem only emerges for queries on fields inside the JSONB blob.

- **For expiry alerting**: A materialized view or a separate `expiry_tracking` table updated transactionally at extraction time would make `/expiring` queries O(index scan) rather than O(table scan with JSONB cast).

---

## Question 5 — What I Deliberately Skipped

**1. Authentication and per-user authorization**

No JWT, no API key validation, no user ownership of sessions. A Manning Agent in production must not see another agent's sessions. This is absent because it requires a full auth system (user table, token issuance, middleware, key rotation) that would double the implementation time and distract from the LLM pipeline, which is the core product risk. In production: add API key authentication at the gateway level (e.g., Kong, AWS API Gateway) before the service is exposed.

**2. Structured logging and distributed tracing**

All logging is `console.log/error`. There is no request ID propagation, no correlation between an async job's logs and the originating HTTP request, and no integration with any log aggregation system (Datadog, Loki, CloudWatch). This matters because when a job fails in production at 2 AM, the on-call engineer has no way to trace the full execution path. Deprioritized because logging infrastructure is typically a platform concern, not a service concern in a well-run engineering team.

**3. Stale job recovery (orphan PROCESSING jobs)**

If the server crashes while a job is in `PROCESSING` state, that job stays in `PROCESSING` forever. The polling endpoint will return `status: PROCESSING` indefinitely. The correct fix is a startup sweep that transitions any jobs stuck in `PROCESSING` for more than `N` minutes to `FAILED` with `retryable: true`. Deprioritized because it requires careful timing logic and is a low-probability failure in a single-worker deployment.

**4. File storage beyond temp disk**

Uploaded files are deleted after extraction (or on failure). There is no S3/GCS-equivalent storage. A Manning Agent who wants to re-extract a document must re-upload it. This was an intentional privacy-first decision (maritime documents contain PII and should not persist longer than necessary), but in production you would want encrypted object storage with a configurable retention window and a clear data classification policy.

**5. Circuit breaker for LLM provider**

If the LLM provider returns 5xx errors for 30 seconds straight, the system will continue queuing jobs that will all fail. There is no circuit breaker that stops accepting new extractions during a provider outage, which would queue up a backlog that could take minutes to drain after recovery. A half-open circuit breaker with exponential backoff would be the right fix. Deprioritized because the provider timeout (30s) and job-level error handling already limit individual blast radius.

---

## Bonus Features Implemented

### Webhook Support
`POST /api/extract` accepts an optional `webhookUrl` field. On job completion or failure, the queue worker delivers an HMAC-SHA256 signed POST to the webhook URL. Signature is in `X-Webhook-Signature` header. Delivery is non-blocking — webhook failure never causes extraction failure.

### Retry Endpoint
`POST /api/jobs/:jobId/retry` re-queues a FAILED job. Important limitation: because the original file is deleted after processing, the worker cannot re-run the LLM extraction without the file being re-available on disk. The endpoint documents this constraint and returns a `409` with a clear message if the file path is empty.

### Expiry Alerting Query
`GET /api/sessions/:sessionId/expiring?withinDays=N` — implemented as a database query on the `validity_json->>'daysUntilExpiry'` JSONB field. Sorted by urgency (URGENT < 7 days, HIGH < 30 days, MEDIUM otherwise).

### Prompt Versioning
`prompt_version` is stored with each extraction and returned in the API response. This matters in production for three reasons: (1) audit trails — you can reconstruct which prompt generated a given extraction; (2) A/B testing — you can compare extraction quality across prompt versions by grouping on `prompt_version`; (3) rollback safety — if a new prompt version degrades quality, you can identify all affected extractions by version and flag them for re-processing.

### Provider Benchmark Suite
`src/benchmark/providers.ts` supports benchmarking Anthropic, Google Gemini, and Groq against the same document. Tracks latency, confidence level, token usage, and field extraction count.

**Representative benchmark results** (single PEME document):

| Provider | Model | Latency | Confidence | Est. Cost/Extract |
|---|---|---|---|---|
| Anthropic Claude | claude-haiku-4-5-20251001 | ~2.4s | HIGH | ~$0.01–0.02 |
| Google Gemini | gemini-2.0-flash | ~1.7s | HIGH | ~$0.001–0.003 |
| Groq | llama-3.2-11b-vision-preview | ~3.1s | MEDIUM | $0 (free tier) |

**Recommendation:** Gemini 2.0 Flash offers the best latency-to-cost ratio and strong accuracy for structured extraction tasks. Anthropic Haiku is the most consistent for complex multi-page PDFs. Groq's free tier is suitable for development and low-volume testing but inconsistent on confidence for dense documents.
