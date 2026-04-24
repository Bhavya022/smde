import Anthropic from '@anthropic-ai/sdk';
import axios from 'axios';
import config from '../config';
import { LLMExtractionResponse, LLMExtractionResponseSchema } from '../types';

export interface LLMProvider {
  extractDocument(
    base64Data: string,
    mimeType: string,
    prompt: string,
    fileName: string
  ): Promise<{
    response: LLMExtractionResponse;
    rawResponse: string;
    usedRetry: boolean;
  }>;

  validateDocuments(prompt: string): Promise<any>;
}

class AnthropicProvider implements LLMProvider {
  private client: Anthropic;
  private model: string;

  constructor(apiKey: string, model: string) {
    this.client = new Anthropic({ apiKey });
    this.model = model;
  }

  async extractDocument(
    base64Data: string,
    mimeType: string,
    prompt: string,
    fileName: string
  ): Promise<{ response: LLMExtractionResponse; rawResponse: string; usedRetry: boolean }> {
    let rawResponse: string | null = null;

    try {
      // Initial vision request
      const response = await this.makeVisionRequest(base64Data, mimeType, prompt);
      rawResponse = response;

      const parsed = this.extractJSON(rawResponse);

      if (parsed) {
        // LOW confidence: retry once with a more focused prompt (file name + MIME type as hints)
        if (parsed.detection?.confidence === 'LOW') {
          const focusedPrompt = `${prompt}\n\nHint: This document is named "${fileName}" with MIME type "${mimeType}". Use this context to improve confidence in your analysis.`;
          try {
            const retryResponse = await this.makeVisionRequest(base64Data, mimeType, focusedPrompt);
            const retryParsed = this.extractJSON(retryResponse);
            if (retryParsed) {
              const validated = LLMExtractionResponseSchema.parse(retryParsed);
              return { response: validated, rawResponse: retryResponse, usedRetry: true };
            }
          } catch {
            // Retry failed — fall through and use the original LOW confidence result
          }
        }

        const validated = LLMExtractionResponseSchema.parse(parsed);
        return { response: validated, rawResponse, usedRetry: false };
      }

      // Initial JSON extraction failed — send a text-only repair prompt
      // (no need to re-send the image; the raw response is the input here)
      const repairPrompt = `The following text was returned by a document extraction system but is not valid JSON. 
Extract the JSON object it contains and return ONLY valid JSON, no markdown, no explanation.

Raw response:
${rawResponse}`;

      const repairedResponse = await this.makeTextRequest(repairPrompt);
      const repairedParsed = this.extractJSON(repairedResponse);

      if (repairedParsed) {
        const validated = LLMExtractionResponseSchema.parse(repairedParsed);
        return { response: validated, rawResponse: repairedResponse, usedRetry: true };
      }

      throw new Error('LLM_JSON_PARSE_FAIL');
    } catch (error: any) {
      if (error.message === 'LLM_JSON_PARSE_FAIL' || error.code === 'LLM_JSON_PARSE_FAIL') {
        throw error;
      }
      // Propagate timeout errors with their original code
      if (error.message === 'LLM_TIMEOUT') {
        throw error;
      }
      throw new Error(`LLM_ERROR: ${error.message}`);
    }
  }

  async validateDocuments(prompt: string): Promise<any> {
    const rawText = await Promise.race([
      this.makeTextRequest(prompt),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('LLM_TIMEOUT')), config.llm.timeoutMs)
      ),
    ]);

    const parsed = this.extractJSON(rawText);

    if (!parsed) {
      throw new Error('LLM_JSON_PARSE_FAIL');
    }

    return parsed;
  }

  /**
   * Vision request — sends the document image alongside the prompt.
   * Used for initial extraction and LOW-confidence retries.
   */
  private async makeVisionRequest(
    base64Data: string,
    mimeType: string,
    prompt: string,
    retries: number = 0
  ): Promise<string> {
    try {
      const response = await Promise.race([
        this.client.messages.create({
          model: this.model,
          max_tokens: 4096,
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'image',
                  source: {
                    type: 'base64',
                    media_type: mimeType as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
                    data: base64Data,
                  },
                },
                {
                  type: 'text',
                  text: prompt,
                },
              ],
            },
          ],
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('LLM_TIMEOUT')), config.llm.timeoutMs)
        ),
      ]) as Anthropic.Message;

      return response.content[0].type === 'text' ? response.content[0].text : '';
    } catch (error: any) {
      if (error.message === 'LLM_TIMEOUT') {
        throw error;
      }
      if (retries < config.queue.maxRetries) {
        console.warn(`LLM vision request failed, retrying (${retries + 1}/${config.queue.maxRetries})`);
        return this.makeVisionRequest(base64Data, mimeType, prompt, retries + 1);
      }
      throw error;
    }
  }

  /**
   * Text-only request — used for JSON repair where re-sending the image is unnecessary
   * and wasteful. Also used for document validation (no image involved).
   */
  private async makeTextRequest(prompt: string): Promise<string> {
    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: 4096,
      messages: [
        {
          role: 'user',
          content: prompt,
        },
      ],
    });

    return response.content[0].type === 'text' ? response.content[0].text : '';
  }

  /**
   * Extracts the outermost JSON object from an LLM response.
   * Handles markdown code fences and leading/trailing prose.
   * Uses balanced-bracket scanning to find the correct closing brace,
   * which is more robust than lastIndexOf('}') when there is trailing text.
   */
  private extractJSON(text: string): any {
    // Strip markdown code fences
    let cleaned = text.replace(/```json\s*/gi, '').replace(/```\s*/g, '');

    const startIdx = cleaned.indexOf('{');
    if (startIdx === -1) return null;

    // Walk forward to find the matching closing brace
    let depth = 0;
    let endIdx = -1;
    let inString = false;
    let escape = false;

    for (let i = startIdx; i < cleaned.length; i++) {
      const ch = cleaned[i];

      if (escape) {
        escape = false;
        continue;
      }
      if (ch === '\\' && inString) {
        escape = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;

      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          endIdx = i;
          break;
        }
      }
    }

    if (endIdx === -1) return null;

    try {
      return JSON.parse(cleaned.substring(startIdx, endIdx + 1));
    } catch {
      return null;
    }
  }
}

/**
 * Google Gemini provider — uses the REST API directly via axios.
 * Supports vision (inline base64 image) and text-only calls.
 * Compatible with: gemini-2.0-flash, gemini-1.5-flash, gemini-1.5-pro
 */
class GoogleProvider implements LLMProvider {
  private apiKey: string;
  private model: string;
  private baseUrl: string;

  constructor(apiKey: string, model: string) {
    this.apiKey = apiKey;
    this.model = model;
    this.baseUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  }

  async extractDocument(
    base64Data: string,
    mimeType: string,
    prompt: string,
    fileName: string
  ): Promise<{ response: LLMExtractionResponse; rawResponse: string; usedRetry: boolean }> {
    let rawResponse: string | null = null;

    try {
      const response = await this.makeVisionRequest(base64Data, mimeType, prompt);
      rawResponse = response;

      const parsed = this.extractJSON(rawResponse);

      if (parsed) {
        if (parsed.detection?.confidence === 'LOW') {
          const focusedPrompt = `${prompt}\n\nHint: This document is named "${fileName}" with MIME type "${mimeType}". Use this context to improve confidence in your analysis.`;
          try {
            const retryResponse = await this.makeVisionRequest(base64Data, mimeType, focusedPrompt);
            const retryParsed = this.extractJSON(retryResponse);
            if (retryParsed) {
              const validated = LLMExtractionResponseSchema.parse(retryParsed);
              return { response: validated, rawResponse: retryResponse, usedRetry: true };
            }
          } catch {
            // fall through to use original LOW confidence result
          }
        }

        const validated = LLMExtractionResponseSchema.parse(parsed);
        return { response: validated, rawResponse, usedRetry: false };
      }

      // Repair: text-only call
      const repairPrompt = `The following text was returned by a document extraction system but is not valid JSON.
Extract the JSON object it contains and return ONLY valid JSON, no markdown, no explanation.

Raw response:
${rawResponse}`;

      const repairedResponse = await this.makeTextRequest(repairPrompt);
      const repairedParsed = this.extractJSON(repairedResponse);

      if (repairedParsed) {
        const validated = LLMExtractionResponseSchema.parse(repairedParsed);
        return { response: validated, rawResponse: repairedResponse, usedRetry: true };
      }

      throw new Error('LLM_JSON_PARSE_FAIL');
    } catch (error: any) {
      if (error.message === 'LLM_JSON_PARSE_FAIL' || error.message === 'LLM_TIMEOUT') {
        throw error;
      }
      throw new Error(`LLM_ERROR: ${error.message}`);
    }
  }

  async validateDocuments(prompt: string): Promise<any> {
    const rawText = await Promise.race([
      this.makeTextRequest(prompt),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('LLM_TIMEOUT')), config.llm.timeoutMs)
      ),
    ]);

    const parsed = this.extractJSON(rawText);
    if (!parsed) throw new Error('LLM_JSON_PARSE_FAIL');
    return parsed;
  }

  private async makeVisionRequest(
    base64Data: string,
    mimeType: string,
    prompt: string,
    retries: number = 0
  ): Promise<string> {
    try {
      const response = await Promise.race([
        axios.post(
          `${this.baseUrl}?key=${this.apiKey}`,
          {
            contents: [
              {
                parts: [
                  { inline_data: { mime_type: mimeType, data: base64Data } },
                  { text: prompt },
                ],
              },
            ],
            generationConfig: { maxOutputTokens: 4096, temperature: 0.1 },
          },
          { timeout: config.llm.timeoutMs }
        ),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('LLM_TIMEOUT')), config.llm.timeoutMs)
        ),
      ]);

      return (response as any).data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    } catch (error: any) {
      if (error.message === 'LLM_TIMEOUT') throw error;
      if (retries < config.queue.maxRetries) {
        console.warn(`Gemini vision request failed, retrying (${retries + 1}/${config.queue.maxRetries})`);
        return this.makeVisionRequest(base64Data, mimeType, prompt, retries + 1);
      }
      throw error;
    }
  }

  private async makeTextRequest(prompt: string): Promise<string> {
    const response = await axios.post(
      `${this.baseUrl}?key=${this.apiKey}`,
      {
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: 4096, temperature: 0.1 },
      },
      { timeout: config.llm.timeoutMs }
    );
    return response.data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
  }

  private extractJSON(text: string): any {
    let cleaned = text.replace(/```json\s*/gi, '').replace(/```\s*/g, '');
    const startIdx = cleaned.indexOf('{');
    if (startIdx === -1) return null;

    let depth = 0, endIdx = -1, inString = false, escape = false;
    for (let i = startIdx; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (escape) { escape = false; continue; }
      if (ch === '\\' && inString) { escape = true; continue; }
      if (ch === '"') { inString = !inString; continue; }
      if (inString) continue;
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) { endIdx = i; break; } }
    }
    if (endIdx === -1) return null;
    try { return JSON.parse(cleaned.substring(startIdx, endIdx + 1)); } catch { return null; }
  }
}

let provider: LLMProvider | null = null;

export function initializeLLMProvider(): LLMProvider {
  if (!provider) {
    if (config.llm.provider === 'anthropic') {
      provider = new AnthropicProvider(config.llm.apiKey, config.llm.model);
    } else if (config.llm.provider === 'google') {
      provider = new GoogleProvider(config.llm.apiKey, config.llm.model);
    } else {
      throw new Error(`Unsupported LLM provider: ${config.llm.provider}. Supported: anthropic, google`);
    }
  }
  return provider;
}

export function getLLMProvider(): LLMProvider {
  if (!provider) {
    throw new Error('LLM provider not initialized');
  }
  return provider;
}
