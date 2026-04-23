import * as fs from 'fs';
import * as path from 'path';
import { Pool } from 'pg';
import { config } from 'dotenv';

config();

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

async function migrate() {
  const client = await pool.connect();
  try {
    console.log('Running migrations...');

    // Sessions table
    await client.query(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_created_at ON sessions(created_at);
    `);

    // Extractions table
    await client.query(`
      CREATE TABLE IF NOT EXISTS extractions (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        file_name TEXT NOT NULL,
        file_hash TEXT NOT NULL,
        document_type TEXT,
        document_name TEXT,
        applicable_role TEXT,
        category TEXT,
        confidence TEXT,
        holder_name TEXT,
        date_of_birth TEXT,
        sirb_number TEXT,
        passport_number TEXT,
        fields_json JSONB,
        validity_json JSONB,
        compliance_json JSONB,
        medical_data_json JSONB,
        flags_json JSONB,
        is_expired BOOLEAN DEFAULT FALSE,
        summary TEXT,
        raw_llm_response TEXT,
        processing_time_ms INTEGER,
        status TEXT DEFAULT 'COMPLETE' CHECK (status IN ('COMPLETE', 'FAILED')),
        prompt_version TEXT DEFAULT '1.0',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_extractions_session_id ON extractions(session_id);
      CREATE INDEX IF NOT EXISTS idx_extractions_file_hash ON extractions(file_hash);
      CREATE INDEX IF NOT EXISTS idx_extractions_document_type ON extractions(document_type);
      CREATE INDEX IF NOT EXISTS idx_extractions_is_expired ON extractions(is_expired);
      CREATE INDEX IF NOT EXISTS idx_extractions_created_at ON extractions(created_at);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_extractions_session_file_hash ON extractions(session_id, file_hash);
    `);

    // Jobs table - async processing queue
    await client.query(`
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        extraction_id TEXT REFERENCES extractions(id) ON DELETE SET NULL,
        status TEXT DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'PROCESSING', 'COMPLETE', 'FAILED')),
        error_code TEXT,
        error_message TEXT,
        retryable BOOLEAN DEFAULT FALSE,
        queue_position INTEGER,
        queued_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        started_at TIMESTAMP,
        completed_at TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_jobs_session_id ON jobs(session_id);
      CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
      CREATE INDEX IF NOT EXISTS idx_jobs_extraction_id ON jobs(extraction_id);
      CREATE INDEX IF NOT EXISTS idx_jobs_queued_at ON jobs(queued_at);
    `);

    // Validations table
    await client.query(`
      CREATE TABLE IF NOT EXISTS validations (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        result_json JSONB NOT NULL,
        prompt_version TEXT DEFAULT '1.0',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_validations_session_id ON validations(session_id);
      CREATE INDEX IF NOT EXISTS idx_validations_created_at ON validations(created_at);
    `);

    // LLM response cache for deduplication and audit
    await client.query(`
      CREATE TABLE IF NOT EXISTS extraction_cache (
        file_hash TEXT NOT NULL,
        session_id TEXT NOT NULL,
        extraction_id TEXT NOT NULL REFERENCES extractions(id),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (file_hash, session_id)
      );
      CREATE INDEX IF NOT EXISTS idx_extraction_cache_hash ON extraction_cache(file_hash);
    `);

    // Rate limiting table
    await client.query(`
      CREATE TABLE IF NOT EXISTS rate_limits (
        ip_address TEXT NOT NULL,
        window_start TIMESTAMP NOT NULL,
        request_count INTEGER DEFAULT 1,
        PRIMARY KEY (ip_address, window_start)
      );
      CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits(window_start);
    `);

    // Webhooks table for async callbacks
    await client.query(`
      CREATE TABLE IF NOT EXISTS webhooks (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        url TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_webhooks_job_id ON webhooks(job_id);
    `);

    // Webhook attempts for retry logic
    await client.query(`
      CREATE TABLE IF NOT EXISTS webhook_attempts (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        job_id TEXT NOT NULL,
        url TEXT NOT NULL,
        status TEXT DEFAULT 'FAILED',
        error_message TEXT,
        attempted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_webhook_attempts_job ON webhook_attempts(job_id);
    `);

    console.log('✓ Migrations completed successfully');
  } catch (error) {
    console.error('✗ Migration failed:', error);
    throw error;
  } finally {
    client.release();
  }
}

migrate()
  .catch(console.error)
  .finally(() => pool.end());
