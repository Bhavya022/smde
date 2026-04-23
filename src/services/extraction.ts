import { v4 as uuid } from 'uuid';
import * as crypto from 'crypto';
import * as fs from 'fs';
import { query } from '../db';
import { getQueue } from './queue';
import { getLLMProvider } from './llm';
import { MARITIME_EXTRACTION_PROMPT, EXTRACTION_PROMPT_VERSION } from '../prompts';
import { ExtractionResult } from '../types';
import config from '../config';

export class ExtractionService {
  async processExtraction(
    sessionId: string,
    fileName: string,
    mimeType: string,
    filePath: string,
    mode: 'sync' | 'async'
  ): Promise<{ result: ExtractionResult | null; jobId: string | null; mode: 'sync' | 'async'; deduplicated: boolean }> {
    // Read file
    const fileBuffer = fs.readFileSync(filePath);
    const fileHash = crypto.createHash('sha256').update(fileBuffer).digest('hex');
    const fileSize = fileBuffer.length / (1024 * 1024); // MB

    // Check for deduplication
    const existing = await this.checkForDuplicate(sessionId, fileHash);
    if (existing) {
      fs.unlinkSync(filePath); // Clean up temp file
      return { result: existing, jobId: null, mode: 'sync', deduplicated: true };
    }

    // Determine mode based on file size
    let effectiveMode = mode;
    if (fileSize > config.extraction.forceAsyncSizeMb) {
      effectiveMode = 'async';
    }

    if (effectiveMode === 'async') {
      // Enqueue async job
      const jobId = await getQueue().enqueueExtraction(sessionId, fileName, filePath, mimeType);
      return { result: null, jobId, mode: 'async', deduplicated: false };
    }

    // Sync mode - process immediately
    const base64Data = fileBuffer.toString('base64');
    const startTime = Date.now();

    try {
      const llmProvider = getLLMProvider();
      const { response: llmResponse, rawResponse } = await llmProvider.extractDocument(
        base64Data,
        mimeType,
        MARITIME_EXTRACTION_PROMPT,
        fileName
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
          // Invalid date, ignore
        }
      }

      // Store in database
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
          sessionId,
          fileName,
          fileHash,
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

      // Store in cache
      await query(
        `INSERT INTO extraction_cache (file_hash, session_id, extraction_id)
         VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [fileHash, sessionId, extractionId]
      );

      fs.unlinkSync(filePath); // Clean up temp file

      const result: ExtractionResult = {
        id: extractionId,
        sessionId,
        fileName,
        documentType: llmResponse.detection.documentType,
        documentName: llmResponse.detection.documentName,
        applicableRole: llmResponse.detection.applicableRole,
        category: llmResponse.detection.category,
        confidence: llmResponse.detection.confidence,
        holderName: llmResponse.holder.fullName,
        dateOfBirth: llmResponse.holder.dateOfBirth,
        sirbNumber: llmResponse.holder.sirbNumber,
        passportNumber: llmResponse.holder.passportNumber,
        fields: llmResponse.fields,
        validity: { ...llmResponse.validity, daysUntilExpiry },
        compliance: llmResponse.compliance,
        medicalData: llmResponse.medicalData,
        flags: llmResponse.flags,
        isExpired,
        processingTimeMs: processingTime,
        summary: llmResponse.summary,
        promptVersion: EXTRACTION_PROMPT_VERSION,
        createdAt: new Date().toISOString(),
      };

      return { result, jobId: null, mode: 'sync', deduplicated: false };
    } catch (error: any) {
      fs.unlinkSync(filePath); // Clean up on error

      const errorCode = error.message.includes('LLM_TIMEOUT')
        ? 'LLM_TIMEOUT'
        : error.message.includes('LLM_JSON_PARSE_FAIL')
          ? 'LLM_JSON_PARSE_FAIL'
          : 'EXTRACTION_FAILED';

      // Store failed extraction but don't throw yet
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
            sessionId,
            fileName,
            fileHash,
            JSON.stringify({ error: errorCode, message: error.message }),
            processingTime,
          ]
        );
      } catch {
        // Ignore
      }

      throw {
        code: errorCode,
        message: error.message,
        extractionId,
      };
    }
  }

  private async checkForDuplicate(sessionId: string, fileHash: string): Promise<ExtractionResult | null> {
    const result = await query(
      `SELECT e.id, e.session_id, e.file_name, e.document_type, e.document_name,
              e.applicable_role, e.category, e.confidence, e.holder_name, e.date_of_birth,
              e.sirb_number, e.passport_number, e.fields_json, e.validity_json, e.compliance_json,
              e.medical_data_json, e.flags_json, e.is_expired, e.summary,
              e.processing_time_ms, e.prompt_version, e.created_at
       FROM extractions e
       WHERE e.session_id = $1 AND e.file_hash = $2 AND e.status = 'COMPLETE'
       LIMIT 1`,
      [sessionId, fileHash]
    );

    if (result.rows.length === 0) {
      return null;
    }

    const ext = result.rows[0];

    return {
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
      promptVersion: ext.prompt_version || '1.0',
      createdAt: ext.created_at,
    };
  }
}

export const extractionService = new ExtractionService();
