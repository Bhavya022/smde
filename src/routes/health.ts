import { Router, Request, Response } from 'express';
import { query, pool } from '../db';

const router = Router();

// GET /api/health - Health check
router.get('/health', async (req: Request, res: Response) => {
  const startTime = process.uptime();

  try {
    // Check database
    let dbStatus = 'FAILED';
    try {
      await pool.query('SELECT NOW()');
      dbStatus = 'OK';
    } catch {
      dbStatus = 'FAILED';
    }

    // Check LLM provider (simple check - can be extended)
    let llmStatus = 'OK';
    try {
      // Just verify we can instantiate the client without errors
      // In production, you'd want to make a lightweight API call
      if (!process.env.LLM_API_KEY) {
        llmStatus = 'FAILED';
      }
    } catch {
      llmStatus = 'FAILED';
    }

    // Check queue (BullMQ status)
    let queueStatus = 'OK';
    try {
      // Queue health check would go here
      // For now, assume OK if Redis connection is available
      // This is a simplified check
    } catch {
      queueStatus = 'FAILED';
    }

    const overallStatus =
      dbStatus === 'OK' && llmStatus === 'OK' && queueStatus === 'OK' ? 'OK' : 'DEGRADED';

    return res.status(overallStatus === 'OK' ? 200 : 503).json({
      status: overallStatus,
      version: '1.0.0',
      uptime: Math.floor(startTime),
      dependencies: {
        database: dbStatus,
        llmProvider: llmStatus,
        queue: queueStatus,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    return res.status(503).json({
      status: 'UNHEALTHY',
      version: '1.0.0',
      uptime: Math.floor(startTime),
      dependencies: {
        database: 'FAILED',
        llmProvider: 'FAILED',
        queue: 'FAILED',
      },
      timestamp: new Date().toISOString(),
    });
  }
});

export default router;
