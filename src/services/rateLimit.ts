import { Request, Response } from 'express';
import { query } from '../db';
import { v4 as uuid } from 'uuid';

export class RateLimiter {
  async checkLimit(ip: string): Promise<boolean> {
    const now = new Date();
    const windowStart = new Date(now.getTime() - 60000);

    // Clean old entries
    await query(`DELETE FROM rate_limits WHERE window_start < $1`, [windowStart]);

    // Count requests in current window
    const result = await query(
      `SELECT SUM(request_count) as total FROM rate_limits 
       WHERE ip_address = $1 AND window_start >= $2`,
      [ip, windowStart]
    );

    const totalRequests = parseInt(result.rows[0]?.total || '0');

    if (totalRequests >= 10) {
      return false;
    }

    // Increment counter
    await query(
      `INSERT INTO rate_limits (ip_address, window_start, request_count)
       VALUES ($1, $2, 1)
       ON CONFLICT (ip_address, window_start) DO UPDATE
       SET request_count = request_count + 1`,
      [ip, new Date()]
    );

    return true;
  }
}

export function getClientIp(req: Request): string {
  return (
    (req.headers['x-forwarded-for'] as string)?.split(',')[0] ||
    req.socket.remoteAddress ||
    'unknown'
  );
}
