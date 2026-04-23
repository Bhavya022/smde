import express, { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import * as fs from 'fs';
import config from './config';
import { query, closePool } from './db';
import { initializeLLMProvider } from './services/llm';
import { initializeQueue } from './services/queue';

import extractRoutes from './routes/extract';
import validationRoutes from './routes/validation';
import healthRoutes from './routes/health';
import bonusRoutes from './routes/bonus';

const app = express();

// Ensure upload directory exists
if (!fs.existsSync(config.files.uploadDir)) {
  fs.mkdirSync(config.files.uploadDir, { recursive: true });
}

// Middleware
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));

// Multer configuration
const upload = multer({
  dest: config.files.uploadDir,
  limits: {
    fileSize: config.files.maxSizeMb * 1024 * 1024,
  },
});

// Routes
app.use('/api', upload.single('document'), extractRoutes);
app.use('/api', bonusRoutes);
app.use('/api', validationRoutes);
app.use('/api', healthRoutes);

// Error handling middleware
app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  console.error('Error:', err);
  res.status(500).json({
    error: 'INTERNAL_ERROR',
    message: err.message || 'Internal server error',
  });
});

// 404 handler
app.use((req: Request, res: Response) => {
  res.status(404).json({
    error: 'NOT_FOUND',
    message: `Route ${req.method} ${req.path} not found`,
  });
});

// Initialize services and start server
async function start() {
  try {
    console.log('Initializing services...');

    // Initialize LLM provider
    initializeLLMProvider();
    console.log('✓ LLM provider initialized');

    // Initialize queue
    initializeQueue();
    console.log('✓ Queue initialized');

    // Test database connection
    await query('SELECT NOW()');
    console.log('✓ Database connected');

    // Start server
    const server = app.listen(config.port, () => {
      console.log(`✓ Server running on http://localhost:${config.port}`);
      console.log(`   Environment: ${config.nodeEnv}`);
      console.log(`   LLM Provider: ${config.llm.provider}`);
    });

    // Graceful shutdown
    const shutdown = async (signal: string) => {
      console.log(`\n${signal} received. Shutting down...`);
      server.close(async () => {
        await closePool();
        process.exit(0);
      });
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

// Only start if this is the main module
if (require.main === module) {
  start();
}

export default app;
