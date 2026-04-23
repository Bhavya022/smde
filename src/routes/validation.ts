import { Router, Request, Response } from 'express';
import { v4 as uuid } from 'uuid';
import { query } from '../db';
import { getLLMProvider } from '../services/llm';
import { MARITIME_VALIDATION_PROMPT } from '../prompts';

const router = Router();

// POST /api/sessions/:sessionId/validate - Cross-document compliance validation
router.post('/sessions/:sessionId/validate', async (req: Request, res: Response) => {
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

    // Get all complete extractions from this session
    const extractions = await query(
      `SELECT id, file_name, document_type, document_name, applicable_role,
              confidence, holder_name, date_of_birth, sirb_number, passport_number,
              fields_json, validity_json, compliance_json, medical_data_json, flags_json, summary
       FROM extractions
       WHERE session_id = $1 AND status = 'COMPLETE'
       ORDER BY created_at ASC`,
      [sessionId]
    );

    if (extractions.rows.length < 2) {
      return res.status(400).json({
        error: 'INSUFFICIENT_DOCUMENTS',
        message: 'At least 2 documents required for validation',
      });
    }

    // Build context for LLM
    const documentContext = extractions.rows
      .map((doc: any, idx: number) => {
        return `Document ${idx + 1}: ${doc.document_name} (${doc.document_type})
Holder: ${doc.holder_name}
DOB: ${doc.date_of_birth}
Passport: ${doc.passport_number}
SIRB: ${doc.sirb_number}
Role: ${doc.applicable_role}
Confidence: ${doc.confidence}
Summary: ${doc.summary}
Fields: ${JSON.stringify(doc.fields_json)}
Flags: ${JSON.stringify(doc.flags_json)}
`;
      })
      .join('\n---\n');

    const validationPrompt = `${MARITIME_VALIDATION_PROMPT}

DOCUMENTS TO ANALYZE:
${documentContext}`;

    // Call LLM for validation
    const llmProvider = getLLMProvider();
    const validationResult = await llmProvider.validateDocuments(validationPrompt);

    // Store validation result
    const validationId = uuid();
    await query(
      `INSERT INTO validations (id, session_id, result_json, prompt_version, created_at)
       VALUES ($1, $2, $3, '1.0', CURRENT_TIMESTAMP)`,
      [validationId, sessionId, JSON.stringify(validationResult)]
    );

    return res.status(200).json({
      ...validationResult,
      sessionId,
      validatedAt: new Date().toISOString(),
    });
  } catch (error: any) {
    console.error('Validation endpoint error:', error);
    return res.status(500).json({
      error: 'INTERNAL_ERROR',
      message: error.message || 'Validation failed',
    });
  }
});

// GET /api/sessions/:sessionId/report - Compliance report
router.get('/sessions/:sessionId/report', async (req: Request, res: Response) => {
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

    // Get all extractions
    const extractions = await query(
      `SELECT id, file_name, document_type, document_name, applicable_role,
              holder_name, date_of_birth, confidence, is_expired, flags_json,
              validity_json, medical_data_json, created_at
       FROM extractions
       WHERE session_id = $1 AND status = 'COMPLETE'
       ORDER BY created_at ASC`,
      [sessionId]
    );

    // Get latest validation if exists
    const validation = await query(
      `SELECT result_json FROM validations WHERE session_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [sessionId]
    );

    const documents = extractions.rows.map((ext: any) => ({
      id: ext.id,
      fileName: ext.file_name,
      documentType: ext.document_type,
      documentName: ext.document_name,
      applicableRole: ext.applicable_role,
      holderName: ext.holder_name,
      confidence: ext.confidence,
      isExpired: ext.is_expired,
      expiryDate: ext.validity_json?.dateOfExpiry,
      daysUntilExpiry: ext.validity_json?.daysUntilExpiry,
      flagCount: (ext.flags_json || []).length,
      criticalFlags: (ext.flags_json || []).filter((f: any) => f.severity === 'CRITICAL'),
      medicalData: ext.medical_data_json,
      uploadedAt: ext.created_at,
    }));

    // Build comprehensive report
    const report = {
      sessionId,
      timestamp: new Date().toISOString(),
      summary: {
        totalDocuments: documents.length,
        criticalIssues: documents.reduce((sum: number, d: any) => sum + d.criticalFlags.length, 0),
        expiredDocuments: documents.filter((d: any) => d.isExpired).length,
        expiringWithin90Days: documents.filter((d: any) => {
          const days = d.daysUntilExpiry;
          return days !== null && days >= 0 && days <= 90;
        }).length,
      },
      documents,
      validationResult: validation.rows.length > 0 ? JSON.parse(validation.rows[0].result_json) : null,
      recommendations: generateRecommendations(documents, validation.rows.length > 0 ? JSON.parse(validation.rows[0].result_json) : null),
    };

    return res.status(200).json(report);
  } catch (error: any) {
    console.error('Report endpoint error:', error);
    return res.status(500).json({
      error: 'INTERNAL_ERROR',
      message: 'Failed to generate report',
    });
  }
});

function generateRecommendations(documents: any[], validationResult: any): string[] {
  const recommendations: string[] = [];

  // Check for critical flags
  const criticalFlags = documents.reduce((sum: number, d: any) => sum + d.criticalFlags.length, 0);
  if (criticalFlags > 0) {
    recommendations.push(`URGENT: ${criticalFlags} critical issue(s) found. Review immediately.`);
  }

  // Check for expired documents
  const expired = documents.filter((d: any) => d.isExpired);
  if (expired.length > 0) {
    recommendations.push(`${expired.length} document(s) expired: ${expired.map((d: any) => d.documentType).join(', ')}`);
  }

  // Check for expiring documents
  const expiring = documents.filter((d: any) => {
    const days = d.daysUntilExpiry;
    return days !== null && days >= 0 && days <= 30;
  });
  if (expiring.length > 0) {
    recommendations.push(`${expiring.length} document(s) expiring within 30 days.`);
  }

  // Add validation recommendations
  if (validationResult?.recommendations) {
    recommendations.push(...validationResult.recommendations);
  }

  return recommendations.length > 0 ? recommendations : ['All documents valid. Candidate ready for onboarding.'];
}

export default router;
