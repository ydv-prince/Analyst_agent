import { BaseAdapter } from './BaseAdapter.js';
import { InferenceError } from './InferenceError.js';

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

export const GEMINI_BLOCKED_FINISH_REASONS = [
  'SAFETY',
  'RECITATION',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII'
];

/**
 * Adapter for Google Gemini generateContent API.
 * Header-only authentication (never URL params).
 * Supports safety filter classification (P32-04, P32-R03) and multi-part text preservation (P32-05).
 */
export class GeminiAdapter extends BaseAdapter {
  constructor(config = {}) {
    const defaultModel = typeof config.defaultModel === 'string' && config.defaultModel.trim()
      ? config.defaultModel.trim()
      : 'gemini-4-carbon';
    super('gemini', { ...config, defaultModel });
  }

  async generateCompletion(request, options) {
    const {
      apiKey,
      resolvedModel,
      combinedSystemInstruction,
      chatMessages,
      temperature,
      maxTokens,
      timeoutMs,
      providerOptions
    } = this.normalizeRequest(request, options);

    // Map chat messages to Gemini's { role: 'user'|'model', parts: [{ text }] } format
    const contents = chatMessages.map((msg) => ({
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: msg.content }]
    }));

    const payload = {
      contents
    };

    if (combinedSystemInstruction) {
      payload.systemInstruction = {
        parts: [{ text: combinedSystemInstruction }]
      };
    }

    const generationConfig = {};
    if (temperature !== undefined) {
      generationConfig.temperature = temperature;
    }
    if (maxTokens !== undefined) {
      generationConfig.maxOutputTokens = maxTokens;
    }
    if (providerOptions.topK !== undefined) {
      generationConfig.topK = providerOptions.topK;
    }
    if (Object.keys(generationConfig).length > 0) {
      payload.generationConfig = generationConfig;
    }

    // Header-only authentication: URL NEVER contains ?key=
    const endpointUrl = `${GEMINI_BASE_URL}/${encodeURIComponent(resolvedModel)}:generateContent`;

    const data = await this.executeHttpRequest(
      endpointUrl,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify(payload)
      },
      timeoutMs,
      apiKey
    );

    // Structural validation of provider response
    if (!data || typeof data !== 'object') {
      throw InferenceError.malformedResponse(this.provider, apiKey);
    }

    // P32-04 & P32-R03: Distinguish valid prompt safety filter block
    if (data.promptFeedback?.blockReason) {
      throw InferenceError.contentFilter(this.provider, data.promptFeedback.blockReason, apiKey);
    }

    // Empty candidates array without block reason -> malformed response
    if (!Array.isArray(data.candidates) || data.candidates.length === 0) {
      throw InferenceError.malformedResponse(this.provider, apiKey);
    }

    const candidate = data.candidates[0];
    if (!candidate || typeof candidate !== 'object') {
      throw InferenceError.malformedResponse(this.provider, apiKey);
    }

    // P32-04 & P32-R03 & Hardening: Candidate finishReason validation & safety filter classification
    if (candidate.finishReason !== undefined && candidate.finishReason !== null) {
      if (typeof candidate.finishReason !== 'string') {
        throw InferenceError.malformedResponse(this.provider, apiKey);
      }
      const normalizedCandidateReason = candidate.finishReason.toUpperCase();
      if (GEMINI_BLOCKED_FINISH_REASONS.includes(normalizedCandidateReason)) {
        throw InferenceError.contentFilter(this.provider, normalizedCandidateReason, apiKey);
      }
    }

    const parts = candidate.content?.parts;
    if (!Array.isArray(parts) || parts.length === 0) {
      throw InferenceError.malformedResponse(this.provider, apiKey);
    }

    // P32-05: Collect all valid text parts in their original chronological order
    const textParts = parts
      .filter((p) => p && typeof p.text === 'string')
      .map((p) => p.text);

    if (textParts.length === 0) {
      throw InferenceError.malformedResponse(this.provider, apiKey);
    }

    const combinedText = textParts.join('');
    const validatedText = this.validateGeneratedText(combinedText, apiKey);

    return this.buildNormalizedResponse({
      model: resolvedModel,
      text: validatedText,
      finishReason: typeof candidate.finishReason === 'string' ? candidate.finishReason : undefined,
      usage: {
        promptTokens: data.usageMetadata?.promptTokenCount,
        completionTokens: data.usageMetadata?.candidatesTokenCount,
        totalTokens: data.usageMetadata?.totalTokenCount
      },
      safeMetadata: {
        model: resolvedModel
      }
    });
  }
}

export default GeminiAdapter;
