import * as crypto from 'crypto';

export function extractJSONFromText(text: string): any {
  // Remove markdown code fences
  let cleaned = text.replace(/```json\s*/g, '').replace(/```\s*/g, '');

  // Find outermost { and }
  const startIdx = cleaned.indexOf('{');
  const endIdx = cleaned.lastIndexOf('}');

  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    return null;
  }

  const jsonStr = cleaned.substring(startIdx, endIdx + 1);

  try {
    return JSON.parse(jsonStr);
  } catch {
    return null;
  }
}

export function calculateSHA256(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function formatDate(date: Date): string {
  return date.toISOString();
}

export function calculateDaysUntilExpiry(expiryDate: string): number | null {
  try {
    const expiry = new Date(expiryDate);
    if (isNaN(expiry.getTime())) {
      return null;
    }
    const today = new Date();
    return Math.ceil((expiry.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  } catch {
    return null;
  }
}

export function isExpired(expiryDate: string | null): boolean {
  if (!expiryDate || expiryDate === 'No Expiry' || expiryDate === 'Lifetime') {
    return false;
  }

  try {
    const expiry = new Date(expiryDate);
    return expiry < new Date();
  } catch {
    return false;
  }
}
