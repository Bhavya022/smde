import { z } from 'zod';

// Document extraction types
export const DetectionSchema = z.object({
  documentType: z.string(),
  documentName: z.string(),
  category: z.enum(['IDENTITY', 'CERTIFICATION', 'STCW_ENDORSEMENT', 'MEDICAL', 'TRAINING', 'FLAG_STATE', 'OTHER']),
  applicableRole: z.enum(['DECK', 'ENGINE', 'BOTH', 'N/A']),
  isRequired: z.boolean(),
  confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']),
  detectionReason: z.string(),
});

export const HolderSchema = z.object({
  fullName: z.string().nullable(),
  dateOfBirth: z.string().nullable(),
  nationality: z.string().nullable(),
  passportNumber: z.string().nullable(),
  sirbNumber: z.string().nullable(),
  rank: z.string().nullable(),
  photo: z.enum(['PRESENT', 'ABSENT']).nullable(),
});

export const FieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  value: z.string(),
  importance: z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']),
  status: z.enum(['OK', 'EXPIRED', 'WARNING', 'MISSING', 'N/A']),
});

export const ValiditySchema = z.object({
  dateOfIssue: z.string().nullable(),
  dateOfExpiry: z.string().nullable(),
  isExpired: z.boolean(),
  daysUntilExpiry: z.number().nullable(),
  revalidationRequired: z.boolean().nullable(),
});

export const ComplianceSchema = z.object({
  issuingAuthority: z.string(),
  regulationReference: z.string().nullable(),
  imoModelCourse: z.string().nullable(),
  recognizedAuthority: z.boolean(),
  limitations: z.string().nullable(),
});

export const MedicalDataSchema = z.object({
  fitnessResult: z.enum(['FIT', 'UNFIT', 'N/A']),
  drugTestResult: z.enum(['NEGATIVE', 'POSITIVE', 'N/A']),
  restrictions: z.string().nullable(),
  specialNotes: z.string().nullable(),
  expiryDate: z.string().nullable(),
});

export const FlagSchema = z.object({
  severity: z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']),
  message: z.string(),
});

export const LLMExtractionResponseSchema = z.object({
  detection: DetectionSchema,
  holder: HolderSchema,
  fields: z.array(FieldSchema),
  validity: ValiditySchema,
  compliance: ComplianceSchema,
  medicalData: MedicalDataSchema,
  flags: z.array(FlagSchema),
  summary: z.string(),
});

export type Detection = z.infer<typeof DetectionSchema>;
export type Holder = z.infer<typeof HolderSchema>;
export type Field = z.infer<typeof FieldSchema>;
export type Validity = z.infer<typeof ValiditySchema>;
export type Compliance = z.infer<typeof ComplianceSchema>;
export type MedicalData = z.infer<typeof MedicalDataSchema>;
export type Flag = z.infer<typeof FlagSchema>;
export type LLMExtractionResponse = z.infer<typeof LLMExtractionResponseSchema>;

// API Response types
export interface ExtractionResult {
  id: string;
  sessionId: string;
  fileName: string;
  documentType: string;
  documentName: string;
  applicableRole: string;
  category: string;
  confidence: string;
  holderName: string | null;
  dateOfBirth: string | null;
  sirbNumber: string | null;
  passportNumber: string | null;
  fields: Field[];
  validity: Validity;
  compliance: Compliance;
  medicalData: MedicalData;
  flags: Flag[];
  isExpired: boolean;
  processingTimeMs: number;
  summary: string;
  promptVersion: string;
  createdAt: string;
}

export interface AsyncJobResponse {
  jobId: string;
  sessionId: string;
  status: 'QUEUED' | 'PROCESSING' | 'COMPLETE' | 'FAILED';
  pollUrl: string;
  estimatedWaitMs?: number;
}

export interface JobStatusResponse {
  jobId: string;
  status: 'QUEUED' | 'PROCESSING' | 'COMPLETE' | 'FAILED';
  queuePosition?: number;
  startedAt?: string;
  estimatedCompleteMs?: number;
  completedAt?: string;
  extractionId?: string;
  result?: ExtractionResult;
  error?: string;
  message?: string;
  failedAt?: string;
  retryable?: boolean;
}

export interface SessionResponse {
  sessionId: string;
  documentCount: number;
  detectedRole?: string;
  overallHealth: 'OK' | 'WARN' | 'CRITICAL';
  documents: Array<{
    id: string;
    fileName: string;
    documentType: string;
    applicableRole: string;
    holderName: string | null;
    confidence: string;
    isExpired: boolean;
    flagCount: number;
    criticalFlagCount: number;
    createdAt: string;
  }>;
  pendingJobs: Array<{
    jobId: string;
    status: string;
  }>;
}

export interface ErrorResponse {
  error: string;
  message: string;
  extractionId?: string;
  retryAfterMs?: number | null;
  code?: string;
}

export interface HealthResponse {
  status: 'OK' | 'DEGRADED' | 'UNHEALTHY';
  version: string;
  uptime: number;
  dependencies: {
    database: 'OK' | 'FAILED';
    llmProvider: 'OK' | 'FAILED';
    queue: 'OK' | 'FAILED';
  };
  timestamp: string;
}
