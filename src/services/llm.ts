import Anthropic from '@anthropic-ai/sdk';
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
    let usedRetry = false;

    try {
      // Initial request
      const response = await this.makeRequest(base64Data, mimeType, prompt);
      rawResponse = response;

      // Try to extract JSON
      const parsed = this.extractJSON(rawResponse);
      if (parsed) {
        const validated = LLMExtractionResponseSchema.parse(parsed);
        return { response: validated, rawResponse, usedRetry: false };
      }

      // If LOW confidence, retry with more focused prompt
      if (parsed?.detection?.confidence === 'LOW') {
        usedRetry = true;
        const focusedPrompt = `${prompt}\n\nHint: This document is named "${fileName}" with MIME type "${mimeType}". Use this context to increase confidence in your analysis.`;
        const retryResponse = await this.makeRequest(base64Data, mimeType, focusedPrompt);
        rawResponse = retryResponse;

        const retryParsed = this.extractJSON(retryResponse);
        if (retryParsed) {
          const validated = LLMExtractionResponseSchema.parse(retryParsed);
          return { response: validated, rawResponse, usedRetry: true };
        }
      }

      // Try repair if initial parsing failed
      const repairedPrompt = `The following is a raw response from a document extraction. Please return ONLY valid JSON, no explanation:

${rawResponse}`;

      const repairedResponse = await this.makeRequest(base64Data, mimeType, repairedPrompt);
      const repairedParsed = this.extractJSON(repairedResponse);

      if (repairedParsed) {
        const validated = LLMExtractionResponseSchema.parse(repairedParsed);
        return { response: validated, rawResponse: repairedResponse, usedRetry };
      }

      // If all parsing attempts fail, throw error with raw response stored
      throw new Error('LLM_JSON_PARSE_FAIL');
    } catch (error: any) {
      if (error.message === 'LLM_JSON_PARSE_FAIL' || error.code === 'LLM_JSON_PARSE_FAIL') {
        throw error;
      }
      throw new Error(`LLM_ERROR: ${error.message}`);
    }
  }

  async validateDocuments(prompt: string): Promise<any> {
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

    const rawText = response.content[0].type === 'text' ? response.content[0].text : '';
    const parsed = this.extractJSON(rawText);

    if (!parsed) {
      throw new Error('LLM_JSON_PARSE_FAIL');
    }

    return parsed;
  }

  private async makeRequest(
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
      ]) as any;

      return response.content[0].type === 'text' ? response.content[0].text : '';
    } catch (error: any) {
      if (error.message === 'LLM_TIMEOUT' || error.code === 'LLM_TIMEOUT') {
        throw error;
      }

      if (retries < config.queue.maxRetries) {
        console.warn(`LLM request failed, retrying (${retries + 1}/${config.queue.maxRetries})`);
        return this.makeRequest(base64Data, mimeType, prompt, retries + 1);
      }

      throw error;
    }
  }

  private extractJSON(text: string): any {
    // Remove markdown code fences if present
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
}

let provider: LLMProvider | null = null;

export function initializeLLMProvider(): LLMProvider {
  if (!provider) {
    if (config.llm.provider === 'anthropic') {
      provider = new AnthropicProvider(config.llm.apiKey, config.llm.model);
    } else {
      throw new Error(`Unsupported LLM provider: ${config.llm.provider}`);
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
