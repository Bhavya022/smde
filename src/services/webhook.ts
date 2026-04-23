import axios from 'axios';
import * as crypto from 'crypto';
import { query } from '../db';

export interface WebhookPayload {
  jobId: string;
  status: string;
  extractionId?: string;
  result?: any;
  timestamp: string;
}

export class WebhookService {
  async triggerWebhook(
    webhookUrl: string,
    payload: WebhookPayload,
    jobId: string
  ): Promise<boolean> {
    try {
      const secret = process.env.WEBHOOK_SECRET || 'default-secret';
      const signature = this.generateSignature(JSON.stringify(payload), secret);

      const response = (await Promise.race([
        axios.post(webhookUrl, payload, {
          headers: {
            'X-Webhook-Signature': signature,
            'X-Job-Id': jobId,
            'Content-Type': 'application/json',
          },
          timeout: 10000,
        }),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Webhook timeout')), 10000)
        ),
      ])) as any;

      console.log(`Webhook delivered for job ${jobId}:`, response.status);
      return response.status === 200;
    } catch (error: any) {
      console.error(`Failed to deliver webhook for job ${jobId}:`, error.message);

      // Store failed webhook attempt in database for retry
      try {
        await query(
          `INSERT INTO webhook_attempts (job_id, url, status, error_message)
           VALUES ($1, $2, 'FAILED', $3)`,
          [jobId, webhookUrl, error.message]
        );
      } catch {
        // Ignore database errors
      }

      return false;
    }
  }

  private generateSignature(payload: string, secret: string): string {
    return crypto.createHmac('sha256', secret).update(payload).digest('hex');
  }

  static verifySignature(payload: string, signature: string, secret: string): boolean {
    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(payload)
      .digest('hex');
    return crypto.timingSafeEqual(
      Buffer.from(signature),
      Buffer.from(expectedSignature)
    );
  }
}

export const webhookService = new WebhookService();
