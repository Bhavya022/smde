import { Router, Request, Response } from 'express';
import { query } from '../db';

const router = Router();

// POST /api/jobs/:jobId/retry - Retry a failed extraction job
router.post('/jobs/:jobId/retry', async (req: Request, res: Response) => {
  try {
    const { jobId } = req.params;

    // Get current job status
    const jobResult = await query(
      `SELECT id, status, extraction_id FROM jobs WHERE id = $1`,
      [jobId]
    );

    if (jobResult.rows.length === 0) {
      return res.status(404).json({
        error: 'JOB_NOT_FOUND',
        message: `Job ${jobId} not found`,
      });
    }

    const job = jobResult.rows[0];

    // Only failed jobs can be retried
    if (job.status !== 'FAILED') {
      return res.status(400).json({
        error: 'INVALID_JOB_STATE',
        message: `Cannot retry job in "${job.status}" state. Only FAILED jobs can be retried.`,
      });
    }

    // Get extraction to re-queue
    if (!job.extraction_id) {
      return res.status(400).json({
        error: 'NO_EXTRACTION_RECORD',
        message: 'Cannot retry job without associated extraction record',
      });
    }

    const extraction = await query(
      `SELECT id, session_id, file_name, raw_llm_response FROM extractions WHERE id = $1`,
      [job.extraction_id]
    );

    if (extraction.rows.length === 0) {
      return res.status(404).json({
        error: 'EXTRACTION_NOT_FOUND',
        message: 'Associated extraction record not found',
      });
    }

    // Reset job status to QUEUED for retry
    await query(
      `UPDATE jobs 
       SET status = 'QUEUED', error_code = NULL, error_message = NULL,
           started_at = NULL, completed_at = NULL
       WHERE id = $1`,
      [jobId]
    );

    // Reset extraction status to allow reprocessing
    await query(
      `UPDATE extractions SET status = 'FAILED' WHERE id = $1`,
      [job.extraction_id]
    );

    return res.status(200).json({
      jobId,
      status: 'QUEUED',
      message: 'Job re-queued for retry',
      pollUrl: `/api/jobs/${jobId}`,
    });
  } catch (error: any) {
    console.error('Retry endpoint error:', error);
    return res.status(500).json({
      error: 'INTERNAL_ERROR',
      message: 'Failed to retry job',
    });
  }
});

// GET /api/sessions/:sessionId/expiring?withinDays=90 - Get expiring documents
router.get('/sessions/:sessionId/expiring', async (req: Request, res: Response) => {
  try {
    const { sessionId } = req.params;
    const withinDays = parseInt(req.query.withinDays as string) || 90;

    // Verify session exists
    const sessionExists = await query(`SELECT id FROM sessions WHERE id = $1`, [sessionId]);
    if (sessionExists.rows.length === 0) {
      return res.status(404).json({
        error: 'SESSION_NOT_FOUND',
        message: `Session ${sessionId} not found`,
      });
    }

    // Get documents expiring within the specified window
    const extractions = await query(
      `SELECT id, file_name, document_type, document_name, applicable_role,
              confidence, validity_json, flags_json, created_at
       FROM extractions
       WHERE session_id = $1 AND status = 'COMPLETE'
       ORDER BY (validity_json->>'daysUntilExpiry')::int ASC`,
      [sessionId]
    );

    // Filter and structure expiring documents
    const expiringDocs = extractions.rows
      .map((ext: any) => {
        const validity = ext.validity_json || {};
        const daysUntilExpiry = validity.daysUntilExpiry;

        // Skip documents with no expiry or past expiry
        if (daysUntilExpiry === null || daysUntilExpiry < 0) {
          return null;
        }

        return {
          id: ext.id,
          fileName: ext.file_name,
          documentType: ext.document_type,
          documentName: ext.document_name,
          applicableRole: ext.applicable_role,
          confidence: ext.confidence,
          expiryDate: validity.dateOfExpiry,
          daysUntilExpiry: daysUntilExpiry,
          urgency:
            daysUntilExpiry <= 7 ? 'URGENT' : daysUntilExpiry <= 30 ? 'HIGH' : 'MEDIUM',
          flags: ext.flags_json || [],
        };
      })
      .filter(
        (doc: any) =>
          doc !== null && doc.daysUntilExpiry >= 0 && doc.daysUntilExpiry <= withinDays
      )
      .sort(
        (a: any, b: any) =>
          (a.urgency === 'URGENT' ? -1 : 1) - (b.urgency === 'URGENT' ? -1 : 1) ||
          a.daysUntilExpiry - b.daysUntilExpiry
      );

    return res.status(200).json({
      sessionId,
      withinDays,
      expiringCount: expiringDocs.length,
      documents: expiringDocs,
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    console.error('Expiring documents endpoint error:', error);
    return res.status(500).json({
      error: 'INTERNAL_ERROR',
      message: 'Failed to retrieve expiring documents',
    });
  }
});

export default router;
