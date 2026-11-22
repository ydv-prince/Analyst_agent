import { BaseAdapter } from './BaseAdapter.js';
import { InferenceError } from './InferenceError.js';

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_ANTHROPIC_MAX_TOKENS = 4096;

/**
 * Adapter for Anthropic Claude messages API.
 * Translates system instructions to top-level system parameter.
 * Preserves and deterministically joins all multi-block text parts (P32-05).
 */
export class AnthropicAdapter extends BaseAdapter {
  constructor(config = {}) {
    const defaultModel = typeof config.defaultModel === 'string' && config.defaultModel.trim()
      ? config.defaultModel.trim()
      : 'claude-sonnet-5-5';
    super('anthropic', { ...config, defaultModel });
    this.defaultMaxTokens = config.defaultMaxTokens || DEFAULT_ANTHROPIC_MAX_TOKENS;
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

    // Anthropic requires max_tokens on every messages request
    const effectiveMaxTokens = maxTokens !== undefined ? maxTokens : this.defaultMaxTokens;

    const payload = {
      model: resolvedModel,
      messages: chatMessages,
      max_tokens: effectiveMaxTokens
    };

    if (combinedSystemInstruction) {
      payload.system = combinedSystemInstruction;
    }

    if (temperature !== undefined) {
      payload.temperature = temperature;
    }

    if (providerOptions.top_k !== undefined) {
      payload.top_k = providerOptions.top_k;
    }

    const data = await this.executeHttpRequest(
      ANTHROPIC_API_URL,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': ANTHROPIC_VERSION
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
    if (!Array.isArray(data.content) || data.content.length === 0) {
      throw InferenceError.malformedResponse(this.provider, apiKey);
    }

    // P32-05: Collect all valid text blocks in their original chronological order
    const textBlocks = data.content
      .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text);

    if (textBlocks.length === 0) {
      throw InferenceError.malformedResponse(this.provider, apiKey);
    }

    const combinedText = textBlocks.join('');
    const validatedText = this.validateGeneratedText(combinedText, apiKey);

    const inputTokens = data.usage?.input_tokens;
    const outputTokens = data.usage?.output_tokens;
    const totalTokens = typeof inputTokens === 'number' && typeof outputTokens === 'number'
      ? inputTokens + outputTokens
      : undefined;

    return this.buildNormalizedResponse({
      model: data.model || resolvedModel,
      text: validatedText,
      finishReason: data.stop_reason,
      usage: {
        promptTokens: inputTokens,
        completionTokens: outputTokens,
        totalTokens
      },
      safeMetadata: {
        id: data.id || undefined
      }
    });
  }
}

export default AnthropicAdapter;
