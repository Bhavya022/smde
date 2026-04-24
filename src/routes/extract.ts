import { Router, Request, Response } from 'express';
import { v4 as uuid } from 'uuid';
import { query } from '../db';
import { extractionService } from '../services/extraction';
import { RateLimiter, getClientIp } from '../services/rateLimit';
import config from '../config';
import { ExtractionResult, ErrorResponse, AsyncJobResponse } from '../types';

const router = Router();
const rateLimiter = new RateLimiter();

// POST /api/extract - Document extraction (sync or async)
router.post('/extract', async (req: Request, res: Response<ExtractionResult | AsyncJobResponse | ErrorResponse>) => {
  try {
    const ip = getClientIp(req);
    const allowed = await rateLimiter.checkLimit(ip);

    if (!allowed) {
      res.set('Retry-After', '60');
      return res.status(429).json({
        error: 'RATE_LIMITED',
        message: 'Too many requests. Maximum 10 requests per minute.',
        retryAfterMs: 60000,
      });
    }

    // Get file from multipart form
    if (!req.file) {
      return res.status(400).json({
        error: 'UNSUPPORTED_FORMAT',
        message: 'No file uploaded',
      });
    }

    // Validate file size
    const fileSizeMb = req.file.size / (1024 * 1024);
    if (fileSizeMb > config.files.maxSizeMb) {
      return res.status(413).json({
        error: 'FILE_TOO_LARGE',
        message: `File exceeds ${config.files.maxSizeMb}MB limit`,
      });
    }

    // Validate MIME type
    const supportedMimes = ['image/jpeg', 'image/png', 'application/pdf'];
    if (!supportedMimes.includes(req.file.mimetype)) {
      return res.status(400).json({
        error: 'UNSUPPORTED_FORMAT',
        message: `File type ${req.file.mimetype} not supported. Supported: ${supportedMimes.join(', ')}`,
      });
    }

    // Get or create session
    let sessionId = req.body.sessionId;
    if (!sessionId) {
      sessionId = uuid();
      await query(`INSERT INTO sessions (id) VALUES ($1)`, [sessionId]);
    } else {
      // Verify session exists
      const sessionExists = await query(`SELECT id FROM sessions WHERE id = $1`, [sessionId]);
      if (sessionExists.rows.length === 0) {
        return res.status(404).json({
          error: 'SESSION_NOT_FOUND',
          message: `Session ${sessionId} not found`,
        });
      }
    }

    // Get mode from query param
    const mode = (req.query.mode as string)?.toLowerCase() || config.extraction.defaultMode;
    if (!['sync', 'async'].includes(mode)) {
      return res.status(400).json({
        error: 'INVALID_MODE',
        message: 'Mode must be "sync" or "async"',
      });
    }

    // Get optional webhook URL
    const webhookUrl = (req.body.webhookUrl as string | undefined) || 
                       (req.query.webhookUrl as string | undefined);

    // Process extraction
    const { result, jobId, mode: effectiveMode, deduplicated } = await extractionService.processExtraction(
      sessionId,
      req.file.originalname,
      req.file.mimetype,
      req.file.path,
      mode as 'sync' | 'async'
    );

    // Add deduplication header if applicable
    if (deduplicated && result) {
      res.set('X-Deduplicated', 'true');
    }

    if (effectiveMode === 'sync' && result) {
      return res.status(200).json(result);
    }

    if (jobId) {
      const response: AsyncJobResponse = {
        jobId,
        sessionId,
        status: 'QUEUED',
        pollUrl: `/api/jobs/${jobId}`,
        estimatedWaitMs: 6000,
      };
      
      // Store webhook URL for callback if provided
      if (webhookUrl) {
        try {
          await query(
            `INSERT INTO webhooks (job_id, url) VALUES ($1, $2)`,
            [jobId, webhookUrl]
          );
        } catch {
          // Webhook storage failure is not fatal
        }
      }
      
      return res.status(202).json(response);
    }

    return res.status(500).json({
      error: 'INTERNAL_ERROR',
      message: 'Extraction failed unexpectedly',
    });
  } catch (error: any) {
    console.error('Extract endpoint error:', error);

    const statusMap: Record<string, number> = {
      LLM_JSON_PARSE_FAIL: 422,
      LLM_TIMEOUT: 504,
      EXTRACTION_FAILED: 500,
    };

    const status = statusMap[error.code] || 500;

    return res.status(status).json({
      error: error.code || 'INTERNAL_ERROR',
      message: error.message || 'Document extraction failed',
      extractionId: error.extractionId,
      retryAfterMs: error.code === 'LLM_TIMEOUT' ? 30000 : null,
    });
  }
});

// GET /api/jobs/:jobId - Poll async job status
router.get('/jobs/:jobId', async (req: Request, res: Response) => {
  try {
    const { jobId } = req.params;

    const result = await query(
      `SELECT id, session_id, status, extraction_id, error_code, error_message, retryable,
              queued_at, started_at, completed_at
       FROM jobs WHERE id = $1`,
      [jobId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: 'JOB_NOT_FOUND',
        message: `Job ${jobId} not found`,
      });
    }

    const job = result.rows[0];

    if (job.status === 'QUEUED' || job.status === 'PROCESSING') {
      return res.status(200).json({
        jobId,
        status: job.status,
        queuePosition: 2,
        startedAt: job.started_at,
        estimatedCompleteMs: 3200,
      });
    }

    if (job.status === 'COMPLETE' && job.extraction_id) {
      // Fetch extraction result
      const extraction = await query(
        `SELECT id, session_id, file_name, document_type, document_name,
                applicable_role, category, confidence, holder_name, date_of_birth,
                sirb_number, passport_number, fields_json, validity_json, compliance_json,
                medical_data_json, flags_json, is_expired, summary, processing_time_ms, created_at
         FROM extractions WHERE id = $1`,
        [job.extraction_id]
      );

      if (extraction.rows.length > 0) {
        const ext = extraction.rows[0];
        return res.status(200).json({
          jobId,
          status: 'COMPLETE',
          extractionId: ext.id,
          result: {
            id: ext.id,
            sessionId: ext.session_id,
            fileName: ext.file_name,
            documentType: ext.document_type,
            documentName: ext.document_name,
            applicableRole: ext.applicable_role,
            category: ext.category,
            confidence: ext.confidence,
            holderName: ext.holder_name,
            dateOfBirth: ext.date_of_birth,
            sirbNumber: ext.sirb_number,
            passportNumber: ext.passport_number,
            fields: ext.fields_json || [],
            validity: ext.validity_json || {},
            compliance: ext.compliance_json || {},
            medicalData: ext.medical_data_json || {},
            flags: ext.flags_json || [],
            isExpired: ext.is_expired,
            processingTimeMs: ext.processing_time_ms,
            summary: ext.summary,
            createdAt: ext.created_at,
          },
          completedAt: job.completed_at,
        });
      }
    }

    if (job.status === 'FAILED') {
      return res.status(200).json({
        jobId,
        status: 'FAILED',
        error: job.error_code,
        message: job.error_message,
        failedAt: job.completed_at,
        retryable: job.retryable,
      });
    }

    return res.status(500).json({
      error: 'INTERNAL_ERROR',
      message: 'Unknown job status',
    });
  } catch (error) {
    console.error('Get job endpoint error:', error);
    return res.status(500).json({
      error: 'INTERNAL_ERROR',
      message: 'Failed to retrieve job status',
    });
  }
});

// GET /api/sessions/:sessionId - Get session summary
router.get('/sessions/:sessionId', async (req: Request, res: Response) => {
  try {
    const { sessionId } = req.params;

    // Verify session exists
    const sessionExists = await query(`SELECT id FROM sessions WHERE id = $1`, [sessionId]);
    if (sessionExists.rows.length === 0) {
      return res.status(404).json({
        error: 'SESSION_NOT_FOUND',
        message: `Session ${sessionId} not found`,
      });
    }

    // Get all documents (include validity_json for expiry window check)
    const documents = await query(
      `SELECT id, file_name, document_type, applicable_role, holder_name,
              confidence, is_expired, flags_json, validity_json, created_at
       FROM extractions
       WHERE session_id = $1 AND status = 'COMPLETE'
       ORDER BY created_at DESC`,
      [sessionId]
    );

    // Get pending jobs
    const jobs = await query(
      `SELECT id, status FROM jobs WHERE session_id = $1 AND status IN ('QUEUED', 'PROCESSING')`,
      [sessionId]
    );

    const documentList = documents.rows.map((doc: any) => ({
      id: doc.id,
      fileName: doc.file_name,
      documentType: doc.document_type,
      applicableRole: doc.applicable_role,
      holderName: doc.holder_name,
      confidence: doc.confidence,
      isExpired: doc.is_expired,
      flagCount: (doc.flags_json || []).length,
      criticalFlagCount: (doc.flags_json || []).filter((f: any) => f.severity === 'CRITICAL').length,
      daysUntilExpiry: doc.validity_json?.daysUntilExpiry ?? null,
      createdAt: doc.created_at,
    }));

    // Derive the dominant role from extracted documents by majority count
    const roleCounts: Record<string, number> = {};
    for (const doc of documentList) {
      const role = doc.applicableRole || 'N/A';
      roleCounts[role] = (roleCounts[role] || 0) + 1;
    }
    const dominantRole = ['DECK', 'ENGINE', 'BOTH']
      .filter((r) => roleCounts[r])
      .sort((a, b) => (roleCounts[b] || 0) - (roleCounts[a] || 0))[0];
    const detectedRole = dominantRole || null;

    // Overall health per spec:
    //   CRITICAL — any CRITICAL flag or any expired required cert
    //   WARN     — any MEDIUM/HIGH flag, or any cert expiring within 90 days
    //   OK       — everything else
    const hasCriticalFlags = documentList.some((d: any) => d.criticalFlagCount > 0);
    const hasExpiredDocs = documentList.some((d: any) => d.isExpired);
    const hasHighFlags = documentList.some(
      (d: any) => (d.flags_json || []).some((f: any) => f.severity === 'HIGH' || f.severity === 'MEDIUM')
    );
    const hasExpiringWithin90 = documentList.some(
      (d: any) => d.daysUntilExpiry !== null && d.daysUntilExpiry >= 0 && d.daysUntilExpiry <= 90
    );

    let overallHealth: 'OK' | 'WARN' | 'CRITICAL' = 'OK';
    if (hasCriticalFlags || hasExpiredDocs) {
      overallHealth = 'CRITICAL';
    } else if (hasHighFlags || hasExpiringWithin90) {
      overallHealth = 'WARN';
    }

    return res.status(200).json({
      sessionId,
      documentCount: documentList.length,
      detectedRole,
      overallHealth,
      documents: documentList,
      pendingJobs: jobs.rows.map((j: any) => ({
        jobId: j.id,
        status: j.status,
      })),
    });
  } catch (error) {
    console.error('Get session endpoint error:', error);
    return res.status(500).json({
      error: 'INTERNAL_ERROR',
      message: 'Failed to retrieve session',
    });
  }
});

export default router;
