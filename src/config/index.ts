import { config } from 'dotenv';

config();

export interface LLMConfig {
  provider: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
}

export interface AppConfig {
  nodeEnv: 'development' | 'production' | 'test';
  port: number;
  llm: LLMConfig;
  database: {
    url: string;
    poolMin: number;
    poolMax: number;
  };
  queue: {
    redisUrl: string;
    concurrency: number;
    maxRetries: number;
  };
  files: {
    maxSizeMb: number;
    uploadDir: string;
  };
  rateLimit: {
    windowMs: number;
    maxRequests: number;
  };
  extraction: {
    defaultMode: 'sync' | 'async';
    forceAsyncSizeMb: number;
  };
}

function getConfig(): AppConfig {
  const config: AppConfig = {
    nodeEnv: (process.env.NODE_ENV as any) || 'development',
    port: parseInt(process.env.PORT || '3000'),
    llm: {
      provider: process.env.LLM_PROVIDER || 'anthropic',
      model: process.env.LLM_MODEL || 'claude-haiku-4-5-20251001',
      apiKey: process.env.LLM_API_KEY || '',
      timeoutMs: parseInt(process.env.LLM_TIMEOUT_MS || '30000'),
    },
    database: {
      url: process.env.DATABASE_URL || 'postgresql://localhost:5432/smde',
      poolMin: parseInt(process.env.DATABASE_POOL_MIN || '2'),
      poolMax: parseInt(process.env.DATABASE_POOL_MAX || '10'),
    },
    queue: {
      redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',
      concurrency: parseInt(process.env.QUEUE_CONCURRENCY || '5'),
      maxRetries: parseInt(process.env.QUEUE_MAX_RETRIES || '2'),
    },
    files: {
      maxSizeMb: parseInt(process.env.MAX_FILE_SIZE_MB || '10'),
      uploadDir: process.env.UPLOAD_DIR || './uploads',
    },
    rateLimit: {
      windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '60000'),
      maxRequests: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || '10'),
    },
    extraction: {
      defaultMode: (process.env.DEFAULT_EXTRACT_MODE as any) || 'async',
      forceAsyncSizeMb: parseInt(process.env.FORCE_ASYNC_FILE_SIZE_MB || '5'),
    },
  };

  // Validate critical config
  if (!config.llm.apiKey) {
    throw new Error('LLM_API_KEY environment variable is required');
  }

  return config;
}

export default getConfig();
