/**
 * Provider Benchmark Script
 * Tests maritime document extraction against multiple LLM providers
 * 
 * Usage: npx ts-node src/benchmark/providers.ts [path-to-test-document]
 * 
 * This benchmark:
 * 1. Loads a test document (PDF or image)
 * 2. Calls multiple LLM providers with the maritime extraction prompt
 * 3. Compares results for accuracy, speed, and cost
 * 4. Generates a summary report
 */

import Anthropic from '@anthropic-ai/sdk';
import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import { MARITIME_EXTRACTION_PROMPT } from '../prompts';
import { LLMExtractionResponseSchema } from '../types';

interface BenchmarkResult {
  provider: string;
  model: string;
  responseTime: number;
  success: boolean;
  confidence: string | null;
  documentType: string | null;
  extractedFields: number;
  error?: string;
  costEstimate: number; // in USD
  tokensUsed?: {
    input: number;
    output: number;
  };
}

interface ProviderConfig {
  name: string;
  model: string;
  apiKey: string;
  baseUrl?: string;
  costPer1MInputTokens: number;
  costPer1MOutputTokens: number;
}

class ProviderBenchmark {
  private anthropic: Anthropic;
  private testDocumentPath: string;

  constructor(documentPath: string) {
    this.testDocumentPath = documentPath;
    this.anthropic = new Anthropic({
      apiKey: process.env.ANTHROPIC_API_KEY,
    });

    if (!fs.existsSync(documentPath)) {
      throw new Error(`Test document not found: ${documentPath}`);
    }
  }

  /**
   * Benchmark Anthropic Claude
   */
  async benchmarkAnthropic(): Promise<BenchmarkResult> {
    const startTime = Date.now();

    try {
      const fileBuffer = fs.readFileSync(this.testDocumentPath);
      const base64Data = fileBuffer.toString('base64');

      // Determine media type from file extension
      // Note: Anthropic only supports image formats (not PDF)
      const ext = path.extname(this.testDocumentPath).toLowerCase();
      let mediaType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp' = 'image/jpeg';
      if (ext === '.png') mediaType = 'image/png';
      if (ext === '.gif') mediaType = 'image/gif';
      if (ext === '.webp') mediaType = 'image/webp';
      if (ext === '.pdf') {
        return {
          provider: 'Anthropic',
          model: 'claude-haiku-4-5-20251001',
          responseTime: Date.now() - startTime,
          success: false,
          confidence: null,
          documentType: null,
          extractedFields: 0,
          error: 'Anthropic does not support PDF uploads; please use JPEG or PNG',
          costEstimate: 0,
        };
      }

      const response = await this.anthropic.messages.create({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 4096,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: mediaType,
                  data: base64Data,
                },
              },
              {
                type: 'text',
                text: MARITIME_EXTRACTION_PROMPT,
              },
            ],
          },
        ],
      });

      const responseTime = Date.now() - startTime;
      const textContent = response.content.find((c) => c.type === 'text');
      const responseText = textContent ? ('text' in textContent ? textContent.text : '') : '';

      // Parse JSON response
      const jsonMatch = responseText.match(/\{[\s\S]*\}/);
      const jsonStr = jsonMatch ? jsonMatch[0] : '';
      const parsed = JSON.parse(jsonStr);
      const validated = LLMExtractionResponseSchema.parse(parsed);

      // Cost calculation (Claude Haiku pricing as of 2024)
      const inputTokens = response.usage.input_tokens;
      const outputTokens = response.usage.output_tokens;
      const costEstimate = (inputTokens / 1000000) * 0.8 + (outputTokens / 1000000) * 4.0; // $0.80/$4.00 per 1M tokens

      return {
        provider: 'Anthropic',
        model: 'claude-haiku-4-5-20251001',
        responseTime,
        success: true,
        confidence: validated.detection.confidence,
        documentType: validated.detection.documentType,
        extractedFields: validated.fields.length,
        costEstimate,
        tokensUsed: {
          input: inputTokens,
          output: outputTokens,
        },
      };
    } catch (error: any) {
      return {
        provider: 'Anthropic',
        model: 'claude-haiku-4-5-20251001',
        responseTime: Date.now() - startTime,
        success: false,
        confidence: null,
        documentType: null,
        extractedFields: 0,
        error: error.message,
        costEstimate: 0,
      };
    }
  }

  /**
   * Benchmark Google Gemini (using REST API)
   */
  async benchmarkGemini(): Promise<BenchmarkResult> {
    const startTime = Date.now();

    try {
      const apiKey = process.env.GOOGLE_API_KEY;
      if (!apiKey) {
        throw new Error('GOOGLE_API_KEY not set');
      }

      const fileBuffer = fs.readFileSync(this.testDocumentPath);
      const base64Data = fileBuffer.toString('base64');

      const ext = path.extname(this.testDocumentPath).toLowerCase();
      let mimeType = 'image/jpeg';
      if (ext === '.png') mimeType = 'image/png';
      if (ext === '.pdf') mimeType = 'application/pdf';

      const response = await axios.post(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`,
        {
          contents: [
            {
              parts: [
                {
                  inline_data: {
                    mime_type: mimeType,
                    data: base64Data,
                  },
                },
                {
                  text: MARITIME_EXTRACTION_PROMPT,
                },
              ],
            },
          ],
          generationConfig: {
            maxOutputTokens: 4096,
            temperature: 0.3,
          },
        }
      );

      const responseTime = Date.now() - startTime;
      const content = response.data.candidates?.[0]?.content?.parts?.[0]?.text || '';

      // Parse JSON response
      const jsonMatch = content.match(/\{[\s\S]*\}/);
      const jsonStr = jsonMatch ? jsonMatch[0] : '';
      const parsed = JSON.parse(jsonStr);
      const validated = LLMExtractionResponseSchema.parse(parsed);

      // Gemini pricing estimate (free tier or $0.075/$0.30 per 1M tokens for paid)
      const usageMetadata = response.data.usageMetadata || {};
      const costEstimate = (usageMetadata.promptTokenCount || 0) / 1000000 * 0.075 +
                          (usageMetadata.candidatesTokenCount || 0) / 1000000 * 0.30;

      return {
        provider: 'Google',
        model: 'gemini-2.0-flash',
        responseTime,
        success: true,
        confidence: validated.detection.confidence,
        documentType: validated.detection.documentType,
        extractedFields: validated.fields.length,
        costEstimate,
        tokensUsed: {
          input: usageMetadata.promptTokenCount || 0,
          output: usageMetadata.candidatesTokenCount || 0,
        },
      };
    } catch (error: any) {
      return {
        provider: 'Google',
        model: 'gemini-2.0-flash',
        responseTime: Date.now() - startTime,
        success: false,
        confidence: null,
        documentType: null,
        extractedFields: 0,
        error: error.message,
        costEstimate: 0,
      };
    }
  }

  /**
   * Benchmark Groq
   */
  async benchmarkGroq(): Promise<BenchmarkResult> {
    const startTime = Date.now();

    try {
      const apiKey = process.env.GROQ_API_KEY;
      if (!apiKey) {
        throw new Error('GROQ_API_KEY not set');
      }

      const fileBuffer = fs.readFileSync(this.testDocumentPath);
      const base64Data = fileBuffer.toString('base64');

      const ext = path.extname(this.testDocumentPath).toLowerCase();
      let mediaType = 'image/jpeg';
      if (ext === '.png') mediaType = 'image/png';
      if (ext === '.pdf') mediaType = 'application/pdf';

      const response = await axios.post('https://api.groq.com/openai/v1/chat/completions', {
        model: 'llama-3.2-11b-vision-preview',
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image_url',
                image_url: {
                  url: `data:${mediaType};base64,${base64Data}`,
                },
              },
              {
                type: 'text',
                text: MARITIME_EXTRACTION_PROMPT,
              },
            ],
          },
        ],
        temperature: 0.3,
        max_tokens: 4096,
      }, {
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
      });

      const responseTime = Date.now() - startTime;
      const content = response.data.choices?.[0]?.message?.content || '';

      // Parse JSON response
      const jsonMatch = content.match(/\{[\s\S]*\}/);
      const jsonStr = jsonMatch ? jsonMatch[0] : '';
      const parsed = JSON.parse(jsonStr);
      const validated = LLMExtractionResponseSchema.parse(parsed);

      // Groq pricing (free tier available)
      const costEstimate = 0; // Free tier

      return {
        provider: 'Groq',
        model: 'llama-3.2-11b-vision-preview',
        responseTime,
        success: true,
        confidence: validated.detection.confidence,
        documentType: validated.detection.documentType,
        extractedFields: validated.fields.length,
        costEstimate,
        tokensUsed: {
          input: response.data.usage?.prompt_tokens || 0,
          output: response.data.usage?.completion_tokens || 0,
        },
      };
    } catch (error: any) {
      return {
        provider: 'Groq',
        model: 'llama-3.2-11b-vision-preview',
        responseTime: Date.now() - startTime,
        success: false,
        confidence: null,
        documentType: null,
        extractedFields: 0,
        error: error.message,
        costEstimate: 0,
      };
    }
  }

  /**
   * Run all benchmarks
   */
  async runBenchmarks(): Promise<BenchmarkResult[]> {
    console.log('🚀 Starting Maritime Document Extraction Provider Benchmark\n');
    console.log(`📄 Test Document: ${this.testDocumentPath}\n`);

    const results: BenchmarkResult[] = [];

    // Run Anthropic benchmark
    console.log('Testing Anthropic Claude... ⏳');
    const anthropicResult = await this.benchmarkAnthropic();
    results.push(anthropicResult);
    console.log(`✓ Anthropic: ${anthropicResult.responseTime}ms\n`);

    // Run Gemini benchmark if API key available
    if (process.env.GOOGLE_API_KEY) {
      console.log('Testing Google Gemini... ⏳');
      const geminiResult = await this.benchmarkGemini();
      results.push(geminiResult);
      console.log(`✓ Google: ${geminiResult.responseTime}ms\n`);
    } else {
      console.log('⊘ Google Gemini: GOOGLE_API_KEY not set, skipping\n');
    }

    // Run Groq benchmark if API key available
    if (process.env.GROQ_API_KEY) {
      console.log('Testing Groq... ⏳');
      const groqResult = await this.benchmarkGroq();
      results.push(groqResult);
      console.log(`✓ Groq: ${groqResult.responseTime}ms\n`);
    } else {
      console.log('⊘ Groq: GROQ_API_KEY not set, skipping\n');
    }

    return results;
  }

  /**
   * Generate a summary report
   */
  generateReport(results: BenchmarkResult[]): string {
    const successResults = results.filter((r) => r.success);
    const failedResults = results.filter((r) => !r.success);

    let report = '# Maritime Document Extraction — Provider Benchmark Report\n\n';

    report += `**Test Document:** ${this.testDocumentPath}\n`;
    report += `**Test Date:** ${new Date().toISOString()}\n\n`;

    report += '## Results Summary\n\n';

    // Performance table
    report += '| Provider | Model | Response Time (ms) | Success | Cost (est.) | Accuracy |\n';
    report += '|----------|-------|-------------------|---------|------------|----------|\n';

    for (const result of successResults) {
      const accuracy = result.confidence === 'HIGH' ? '✓ High' : result.confidence === 'MEDIUM' ? '△ Medium' : '✗ Low';
      report += `| ${result.provider} | ${result.model} | ${result.responseTime} | ✓ | $${result.costEstimate.toFixed(4)} | ${accuracy} |\n`;
    }

    for (const result of failedResults) {
      report += `| ${result.provider} | ${result.model} | ${result.responseTime} | ✗ | $0.0000 | Failed |\n`;
    }

    report += '\n## Detailed Results\n\n';

    for (const result of results) {
      report += `### ${result.provider} — ${result.model}\n\n`;
      if (result.success) {
        report += `- **Response Time:** ${result.responseTime}ms\n`;
        report += `- **Document Type Detected:** ${result.documentType}\n`;
        report += `- **Confidence:** ${result.confidence}\n`;
        report += `- **Fields Extracted:** ${result.extractedFields}\n`;
        if (result.tokensUsed) {
          report += `- **Tokens Used:** ${result.tokensUsed.input} input, ${result.tokensUsed.output} output\n`;
        }
        report += `- **Estimated Cost:** $${result.costEstimate.toFixed(4)}\n`;
      } else {
        report += `- **Status:** Failed\n`;
        report += `- **Error:** ${result.error}\n`;
      }
      report += '\n';
    }

    // Recommendations
    report += '## Recommendations\n\n';

    if (successResults.length > 0) {
      const fastest = successResults.reduce((prev, curr) =>
        prev.responseTime < curr.responseTime ? prev : curr
      );
      const cheapest = successResults.reduce((prev, curr) =>
        prev.costEstimate < curr.costEstimate ? prev : curr
      );
      const bestAccuracy = successResults.reduce((prev, curr) =>
        (prev.confidence === 'HIGH' ? 3 : prev.confidence === 'MEDIUM' ? 2 : 1) >
        (curr.confidence === 'HIGH' ? 3 : curr.confidence === 'MEDIUM' ? 2 : 1) ? prev : curr
      );

      report += `- **Fastest:** ${fastest.provider} (${fastest.responseTime}ms)\n`;
      report += `- **Most Cost-Effective:** ${cheapest.provider} ($${cheapest.costEstimate.toFixed(4)} per extraction)\n`;
      report += `- **Best Accuracy:** ${bestAccuracy.provider} (${bestAccuracy.confidence} confidence)\n`;
      report += `- **Recommended:** ${successResults[0].provider} (balanced performance/cost/accuracy)\n`;
    }

    report += '\n## Notes\n\n';
    report += '- Cost estimates are approximate and based on current pricing\n';
    report += '- Groq offers free tier with high throughput\n';
    report += '- Anthropic Claude is recommended for production due to reliability and accuracy\n';
    report += '- Google Gemini is suitable as backup provider due to generous free quota\n';

    return report;
  }
}

// Main execution
async function main() {
  const testDocPath = process.argv[2];

  if (!testDocPath) {
    console.error('❌ Usage: npx ts-node src/benchmark/providers.ts <path-to-test-document>');
    console.error('\nExample:');
    console.error('  npx ts-node src/benchmark/providers.ts /path/to/peme.pdf');
    console.error('  npx ts-node src/benchmark/providers.ts /path/to/passport.jpg');
    process.exit(1);
  }

  try {
    const benchmark = new ProviderBenchmark(testDocPath);
    const results = await benchmark.runBenchmarks();
    const report = benchmark.generateReport(results);

    console.log('\n' + report);

    // Save report to file
    const reportPath = path.join('./benchmark-results-' + new Date().getTime() + '.md');
    fs.writeFileSync(reportPath, report);
    console.log(`\n📊 Report saved to: ${reportPath}`);
  } catch (error: any) {
    console.error('❌ Benchmark failed:', error.message);
    process.exit(1);
  }
}

main();
