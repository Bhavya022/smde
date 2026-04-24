import { Queue, Worker, QueueEvents } from 'bullmq';
import { v4 as uuid } from 'uuid';
import config from '../config';
import { query } from '../db';
import { getLLMProvider } from './llm';
import { webhookService } from './webhook';
import { MARITIME_EXTRACTION_PROMPT, EXTRACTION_PROMPT_VERSION } from '../prompts';
import * as crypto from 'crypto';
import * as fs from 'fs';

export interface ExtractionJob {
  jobId: string;
  sessionId: string;
  fileName: string;
  filePath: string;
  mimeType: string;
  fileHash: string;
}

class ExtractionQueueManager {
  private queue: Queue<ExtractionJob>;
  private worker: Worker<ExtractionJob>;
  private queueEvents: QueueEvents;

  constructor() {
    this.queue = new Queue<ExtractionJob>('document-extraction', {
      connection: {
        host: new URL(config.queue.redisUrl).hostname || 'localhost',
        port: parseInt(new URL(config.queue.redisUrl).port || '6379'),
      },
      defaultJobOptions: {
        removeOnComplete: true,
        removeOnFail: false,
        attempts: 1,
      },
    });

    this.queueEvents = new QueueEvents('document-extraction', {
      connection: {
        host: new URL(config.queue.redisUrl).hostname || 'localhost',
        port: parseInt(new URL(config.queue.redisUrl).port || '6379'),
      },
    });

    this.worker = new Worker<ExtractionJob>(
      'document-extraction',
      async (job) => this.processExtractionJob(job),
      {
        connection: {
          host: new URL(config.queue.redisUrl).hostname || 'localhost',
          port: parseInt(new URL(config.queue.redisUrl).port || '6379'),
        },
        concurrency: config.queue.concurrency,
      }
    );

    this.setupWorkerEvents();
  }

  private setupWorkerEvents() {
    this.worker.on('completed', (job) => {
      console.log(`Job ${job.id} completed`);
    });

    this.worker.on('failed', (job, err) => {
      console.error(`Job ${job?.id} failed:`, err.message);
    });
  }

  async enqueueExtraction(sessionId: string, fileName: string, filePath: string, mimeType: string): Promise<string> {
    const fileBuffer = fs.readFileSync(filePath);
    const fileHash = crypto.createHash('sha256').update(fileBuffer).digest('hex');

    const jobId = uuid();

    // Store job in database as QUEUED
    await query(
      `INSERT INTO jobs (id, session_id, status, queued_at)
       VALUES ($1, $2, 'QUEUED', CURRENT_TIMESTAMP)`,
      [jobId, sessionId]
    );

    const job: ExtractionJob = {
      jobId,
      sessionId,
      fileName,
      filePath,
      mimeType,
      fileHash,
    };

    await this.queue.add(jobId, job, {
      jobId,
      priority: 100, // Higher priority for smaller files
    });

    return jobId;
  }

  private async processExtractionJob(job: any): Promise<any> {
    const data: ExtractionJob = job.data;
    const startTime = Date.now();

    try {
      // Update job to PROCESSING
      await query(
        `UPDATE jobs SET status = 'PROCESSING', started_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [data.jobId]
      );

      // Check for existing extraction with same file hash in this session
      const existing = await query(
        `SELECT e.id, e.fields_json, e.validity_json, e.compliance_json, e.medical_data_json,
                e.flags_json, e.summary, e.processing_time_ms, e.is_expired, e.created_at
         FROM extractions e
         WHERE e.session_id = $1 AND e.file_hash = $2
         LIMIT 1`,
        [data.sessionId, data.fileHash]
      );

      if (existing.rows.length > 0) {
        // Deduplication hit - use existing result
        const ext = existing.rows[0];
        
        await query(
          `UPDATE jobs SET status = 'COMPLETE', extraction_id = $1, completed_at = CURRENT_TIMESTAMP
           WHERE id = $2`,
          [ext.id, data.jobId]
        );

        return {
          extractionId: ext.id,
          deduplicated: true,
        };
      }

      // Read file and convert to base64
      if (!data.filePath) {
        throw Object.assign(
          new Error('Original file is no longer available. Re-upload the document to retry.'),
          { message: 'EXTRACTION_FAILED' }
        );
      }

      const fileBuffer = fs.readFileSync(data.filePath);
      const base64Data = fileBuffer.toString('base64');

      // Call LLM
      const llmProvider = getLLMProvider();
      const { response: llmResponse, rawResponse } = await llmProvider.extractDocument(
        base64Data,
        data.mimeType,
        MARITIME_EXTRACTION_PROMPT,
        data.fileName
      );

      const processingTime = Date.now() - startTime;

      // Calculate expiry info
      const dateOfExpiry = llmResponse.validity.dateOfExpiry;
      let isExpired = false;
      let daysUntilExpiry: number | null = null;

      if (dateOfExpiry && dateOfExpiry !== 'No Expiry' && dateOfExpiry !== 'Lifetime') {
        try {
          const expiryDate = new Date(dateOfExpiry);
          const today = new Date();
          isExpired = expiryDate < today;
          daysUntilExpiry = Math.ceil((expiryDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
        } catch {
          // Invalid date format, ignore
        }
      }

      // Store extraction result
      const extractionId = uuid();
      await query(
        `INSERT INTO extractions (
          id, session_id, file_name, file_hash, document_type, document_name,
          applicable_role, category, confidence, holder_name, date_of_birth,
          sirb_number, passport_number, fields_json, validity_json, compliance_json,
          medical_data_json, flags_json, is_expired, summary, raw_llm_response,
          processing_time_ms, prompt_version, status
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
          $17, $18, $19, $20, $21, $22, $23, 'COMPLETE'
        )`,
        [
          extractionId,
          data.sessionId,
          data.fileName,
          data.fileHash,
          llmResponse.detection.documentType,
          llmResponse.detection.documentName,
          llmResponse.detection.applicableRole,
          llmResponse.detection.category,
          llmResponse.detection.confidence,
          llmResponse.holder.fullName,
          llmResponse.holder.dateOfBirth,
          llmResponse.holder.sirbNumber,
          llmResponse.holder.passportNumber,
          JSON.stringify(llmResponse.fields),
          JSON.stringify({ ...llmResponse.validity, daysUntilExpiry }),
          JSON.stringify(llmResponse.compliance),
          JSON.stringify(llmResponse.medicalData),
          JSON.stringify(llmResponse.flags),
          isExpired,
          llmResponse.summary,
          rawResponse,
          processingTime,
          EXTRACTION_PROMPT_VERSION,
        ]
      );

      // Store in cache for deduplication
      await query(
        `INSERT INTO extraction_cache (file_hash, session_id, extraction_id)
         VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [data.fileHash, data.sessionId, extractionId]
      );

      // Update job to COMPLETE
      await query(
        `UPDATE jobs SET status = 'COMPLETE', extraction_id = $1, completed_at = CURRENT_TIMESTAMP
         WHERE id = $2`,
        [extractionId, data.jobId]
      );

      // Deliver webhook callback if one was registered for this job (non-blocking)
      this.deliverWebhookIfRegistered(data.jobId, extractionId, 'COMPLETE').catch(() => {});

      // Clean up uploaded file
      try {
        fs.unlinkSync(data.filePath);
      } catch {
        // File may have already been deleted
      }

      return {
        extractionId,
        success: true,
      };
    } catch (error: any) {
      console.error(`Error processing extraction job ${data.jobId}:`, error);

      const errorCode = error.message.includes('LLM_TIMEOUT')
        ? 'LLM_TIMEOUT'
        : error.message.includes('LLM_JSON_PARSE_FAIL')
          ? 'LLM_JSON_PARSE_FAIL'
          : 'EXTRACTION_FAILED';

      // Store failed extraction record
      const extractionId = uuid();
      const processingTime = Date.now() - startTime;

      try {
        await query(
          `INSERT INTO extractions (
            id, session_id, file_name, file_hash, raw_llm_response,
            processing_time_ms, status
          ) VALUES ($1, $2, $3, $4, $5, $6, 'FAILED')`,
          [
            extractionId,
            data.sessionId,
            data.fileName,
            data.fileHash,
            JSON.stringify({ error: errorCode, message: error.message }),
            processingTime,
          ]
        );
      } catch {
        // Ignore errors in error handling
      }

      // Update job to FAILED
      const retryable = errorCode === 'LLM_TIMEOUT';
      await query(
        `UPDATE jobs SET status = 'FAILED', extraction_id = $1, error_code = $2,
                error_message = $3, retryable = $4, completed_at = CURRENT_TIMESTAMP
         WHERE id = $5`,
        [extractionId, errorCode, error.message, retryable, data.jobId]
      );

      // Deliver webhook for failure (non-blocking)
      this.deliverWebhookIfRegistered(data.jobId, extractionId, 'FAILED').catch(() => {});

      // Clean up uploaded file
      try {
        fs.unlinkSync(data.filePath);
      } catch {
        // Ignore
      }

      throw error;
    }
  }

  /**
   * Checks if a webhook is registered for a job, and if so, delivers it.
   * Failures are logged but never surface as extraction errors.
   */
  private async deliverWebhookIfRegistered(
    jobId: string,
    extractionId: string,
    status: 'COMPLETE' | 'FAILED'
  ): Promise<void> {
    try {
      const webhooks = await query(
        `SELECT url FROM webhooks WHERE job_id = $1 LIMIT 1`,
        [jobId]
      );
      if (webhooks.rows.length === 0) return;

      const webhookUrl = webhooks.rows[0].url;
      await webhookService.triggerWebhook(
        webhookUrl,
        {
          jobId,
          status,
          extractionId,
          timestamp: new Date().toISOString(),
        },
        jobId
      );
    } catch {
      // Webhook delivery failure must never break the extraction pipeline
    }
  }

  /**
   * Re-queues an existing job (by its known jobId) so BullMQ picks it up again.
   * Called by the retry endpoint. The extraction record is NOT reset here — the
   * worker will check for a duplicate file hash and handle accordingly.
   */
  async enqueueRetry(
    jobId: string,
    sessionId: string,
    fileName: string,
    fileHash: string
  ): Promise<void> {
    const job: ExtractionJob = {
      jobId,
      sessionId,
      fileName,
      // filePath is unknown after deletion; the worker must handle a missing file gracefully
      filePath: '',
      mimeType: '',
      fileHash,
    };

    await this.queue.add(jobId, job, { jobId });
  }

  async getJobStatus(jobId: string) {
    const result = await query(
      `SELECT id, session_id, status, extraction_id, error_code, error_message, retryable,
              queued_at, started_at, completed_at
       FROM jobs WHERE id = $1`,
      [jobId]
    );

    return result.rows[0] || null;
  }

  async close() {
    await this.queue.close();
    await this.worker.close();
    await this.queueEvents.close();
  }
}

let queueManager: ExtractionQueueManager | null = null;

export function initializeQueue(): ExtractionQueueManager {
  if (!queueManager) {
    queueManager = new ExtractionQueueManager();
  }
  return queueManager;
}

export function getQueue(): ExtractionQueueManager {
  if (!queueManager) {
    throw new Error('Queue not initialized');
  }
  return queueManager;
}
