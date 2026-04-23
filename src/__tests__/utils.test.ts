import { extractJSONFromText, calculateDaysUntilExpiry, isExpired } from '../utils';

describe('Utils', () => {
  describe('extractJSONFromText', () => {
    it('should extract JSON from plain text', () => {
      const text = '{"key": "value"}';
      const result = extractJSONFromText(text);
      expect(result).toEqual({ key: 'value' });
    });

    it('should extract JSON with markdown code fences', () => {
      const text = '```json\n{"key": "value"}\n```';
      const result = extractJSONFromText(text);
      expect(result).toEqual({ key: 'value' });
    });

    it('should extract JSON with surrounding text', () => {
      const text = 'Here is the response: {"key": "value"} done';
      const result = extractJSONFromText(text);
      expect(result).toEqual({ key: 'value' });
    });

    it('should handle nested objects', () => {
      const text = '{"outer": {"inner": "value"}}';
      const result = extractJSONFromText(text);
      expect(result).toEqual({ outer: { inner: 'value' } });
    });

    it('should return null for invalid JSON', () => {
      const text = '{invalid json}';
      const result = extractJSONFromText(text);
      expect(result).toBeNull();
    });

    it('should return null if no JSON found', () => {
      const text = 'No JSON here';
      const result = extractJSONFromText(text);
      expect(result).toBeNull();
    });
  });

  describe('calculateDaysUntilExpiry', () => {
    it('should calculate positive days for future dates', () => {
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 30);
      const days = calculateDaysUntilExpiry(futureDate.toISOString());
      expect(days).toBe(30);
    });

    it('should calculate negative days for past dates', () => {
      const pastDate = new Date();
      pastDate.setDate(pastDate.getDate() - 30);
      const days = calculateDaysUntilExpiry(pastDate.toISOString());
      expect(days).toBeLessThan(0);
    });

    it('should return null for invalid dates', () => {
      const days = calculateDaysUntilExpiry('invalid date');
      expect(days).toBeNull();
    });
  });

  describe('isExpired', () => {
    it('should return false for future dates', () => {
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 30);
      expect(isExpired(futureDate.toISOString())).toBe(false);
    });

    it('should return true for past dates', () => {
      const pastDate = new Date();
      pastDate.setDate(pastDate.getDate() - 30);
      expect(isExpired(pastDate.toISOString())).toBe(true);
    });

    it('should return false for No Expiry', () => {
      expect(isExpired('No Expiry')).toBe(false);
    });

    it('should return false for Lifetime', () => {
      expect(isExpired('Lifetime')).toBe(false);
    });

    it('should return false for null', () => {
      expect(isExpired(null)).toBe(false);
    });
  });
});
