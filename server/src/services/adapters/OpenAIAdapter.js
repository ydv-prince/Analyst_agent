import { BaseAdapter } from './BaseAdapter.js';
import { InferenceError } from './InferenceError.js';

const OPENAI_API_URL = 'https://api.openai.com/v1/chat/completions';

/**
 * Adapter for OpenAI chat completions.
 * Uses native fetch with Bearer token authentication and guarded request lifecycle.
 */
export class OpenAIAdapter extends BaseAdapter {
  constructor(config = {}) {
    super('openai', config);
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

    // Format messages: prepend system instruction if present
    const formattedMessages = [];
    if (combinedSystemInstruction) {
      formattedMessages.push({
        role: 'system',
        content: combinedSystemInstruction
      });
    }
    formattedMessages.push(...chatMessages);

    const payload = {
      model: resolvedModel,
      messages: formattedMessages
    };

    if (temperature !== undefined) {
      payload.temperature = temperature;
    }
    if (maxTokens !== undefined) {
      payload.max_tokens = maxTokens;
    }
    if (providerOptions.user !== undefined) {
      payload.user = providerOptions.user;
    }
    if (providerOptions.seed !== undefined) {
      payload.seed = providerOptions.seed;
    }

    const data = await this.executeHttpRequest(
      OPENAI_API_URL,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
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
    if (!Array.isArray(data.choices) || data.choices.length === 0) {
      throw InferenceError.malformedResponse(this.provider, apiKey);
    }

    const choice = data.choices[0];
    if (!choice || typeof choice !== 'object') {
      throw InferenceError.malformedResponse(this.provider, apiKey);
    }

    const rawText = choice.message?.content;
    const validatedText = this.validateGeneratedText(rawText, apiKey);

    return this.buildNormalizedResponse({
      model: data.model || resolvedModel,
      text: validatedText,
      finishReason: choice.finish_reason,
      usage: {
        promptTokens: data.usage?.prompt_tokens,
        completionTokens: data.usage?.completion_tokens,
        totalTokens: data.usage?.total_tokens
      },
      safeMetadata: {
        id: data.id || undefined
      }
    });
  }
}

export default OpenAIAdapter;
